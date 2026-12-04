'use strict'

/* ════════════════════════════════════════════════════════════════
 * 快速开单管理（云对象）— 单表内嵌明细
 *   quick_order：一张快速开单一条记录，明细 items 内嵌（不拆子表）。
 *   定位：开单记录 + 订单操作（收款登记 / 作废），不走出库单流转
 *   （无库存联动），与 order 表完全隔离。
 *
 * 前端调用方（common/api/quickOrder.js）：
 *   submit    → { id, no, duplicated? }
 *   list      → { list, total, page, pageSize, hasMore, today }
 *   detail    → { bill }
 *   receive   → { received, payStatus }
 *   voidBill  → {}
 *   getCustomerCredit → { credit }
 *
 * 权限口径：
 *   列表/详情：登录即可（营业员强制按 operator_id 隔离只看自己的单）；
 *   收款登记：admin / salesperson；作废：仅 admin（软删除留痕）。
 * ════════════════════════════════════════════════════════════════ */

let _col = null
let _cmd = null
function col() {
	if (!_col) _col = uniCloud.database().collection('quick_order')
	return _col
}
function cmd() {
	if (!_cmd) _cmd = uniCloud.database().command
	return _cmd
}
/* 聚合操作符（$sum/$ifNull/$cond 等）：统计类查询下推到数据库侧计算 */
let _agg = null
function agg() {
	if (!_agg) _agg = uniCloud.database().command.aggregate
	return _agg
}

/* ── 统一返回结构 / 鉴权：复用 auth-common 公共模块 ── */
const { ok, fail, getActor, actorName, isSalesRole } = require('auth-common')
const { east8Now, genSerialNo } = require('datetime-common')

const round2 = (n) => Math.round(Number(n) * 100) / 100

/* ── 收款状态派生：paid 已收清 / partial 部分收款 / unpaid 未收 ──
 * 由 received 与 total_amount 比较得出并落库（list 按状态筛选需要可查字段），
 * 收款登记与提交时统一走这里维护 */
function payStatusOf(totalAmount, received) {
	if (received >= totalAmount) return 'paid'
	return received > 0 ? 'partial' : 'unpaid'
}

/* ── 单号 QK261112001：东八区日期 + 当日序号（genSerialNo 统一实现），号段独立不混用 ── */
const genNo = () => genSerialNo(col(), 'no', 'QK', 3)

/* ── 客户累计欠款（账本口径）：Σ单据货款 − Σ单据已收 ──
 * 流水即真值：欠款随时可由单据聚合重算，后续加还款流水表后在此减去 Σ还款 */
async function calcCustomerCredit(customerId) {
	const $ = agg()
	const amtOf = $.ifNull(['$total_amount', 0])
	const recOf = $.ifNull(['$received', 0])
	/* 聚合下推：欠款在数据库侧累加，不再把该客户全部单据拉回内存。
	 * 旧实现 limit(1000)：老客户单据破千后欠款会被静默截断少算（正是本改动要修的 bug） */
	const res = await col()
		.aggregate()
		.match({ customer_id: String(customerId || '').trim(), voided: cmd().neq(true) })
		.group({ _id: null, credit: $.sum($.subtract([amtOf, recOf])) })
		.end()
	const row = (res.data || [])[0]
	return Math.max(0, round2(row ? row.credit : 0))
}

module.exports = {
	/* ── 提交快速开单（只做记录，不涉库存与流转） ──
	 * params:
	 *   customer / customerId：客户名称与 ID
	 *   items: [{ name, color, tags: number[], price, discount? }]（细码为手动录入米数数组；
	 *          discount = 行优惠数量（米），金额按 (meters − discount) × price 重算）
	 *   date：单据日期 yyyy-MM-dd（选填，信息卡可指定；非法/缺省回退系统日期）
	 *   received：本次收款金额（选填，默认 0；欠款 = 合计 − 收款）
	 *   remark：备注（选填）
	 *   requestId：幂等键（重复提交回填同单而非新建）
	 * 云端统一重算：meters=Σ细码、行金额、count/total_meters/total_amount，
	 * 不信任前端数值——前端只做展示联动，落库口径以云端为准 */
	async submit(params) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const { customer = '', customerId = '', items = [], remark = '', requestId = '', date: billDate = '', received = 0 } = params || {}
		if (!customer && !customerId) return fail('缺少客户信息')
		if (!Array.isArray(items) || !items.length) return fail('开单清单为空')

		/* 幂等：同一 requestId 直接回填已有单（网络重试/重复点击不产生脏数据） */
		if (requestId) {
			const dup = await col().where({ request_id: requestId }).limit(1).get()
			if (dup.data[0]) return ok({ id: dup.data[0]._id, no: dup.data[0].no, duplicated: true })
		}

		/* 逐行校验并重算金额（优惠数量按行折扣：amount = (meters − discount) × price） */
		let count = 0
		let totalMeters = 0
		let discountSum = 0
		let totalAmount = 0
		const rows = []
		for (const it of items) {
			const tags = Array.isArray(it.tags) ? it.tags.map(Number).filter((v) => v > 0) : []
			const meters = round2(tags.reduce((s, v) => s + v, 0))
			const price = round2(Number(it.price) || 0)
			const discount = Math.min(meters, Math.max(0, round2(Number(it.discount) || 0)))
			if (!String(it.name || '').trim()) return fail('明细缺少品名')
			if (meters <= 0) return fail(`明细「${it.name}」缺少细码`)
			if (price <= 0) return fail(`明细「${it.name}」未定价`)
			const amount = round2((meters - discount) * price)
			count += tags.length
			totalMeters = round2(totalMeters + meters)
			discountSum = round2(discountSum + discount)
			totalAmount = round2(totalAmount + amount)
			rows.push({
				name: String(it.name).trim(),
				color: String(it.color || '').trim(),
				count: tags.length,
				meters,
				discount,
				tags,
				price,
				amount,
			})
		}

		/* 东八区单据日期时间（与 out-register / order 口径一致） */
		const { date, time } = east8Now()
		/* 单据日期：信息卡可指定（yyyy-MM-dd），非法/缺省回退系统日期 */
		const docDate = /^\d{4}-\d{2}-\d{2}$/.test(String(billDate)) ? String(billDate) : date
		const rec = Math.max(0, round2(Number(received) || 0))
		const no = await genNo()

		/* 本单开单前的客户累计欠款快照：码单「累计欠款」以快照为准，
		 * 历史单据不受后续开单/还款影响，打印时刻与存档永远一致 */
		const creditBefore = await calcCustomerCredit(customerId)

		const operatorName = actorName(actor.user)
		const doc = {
			no,
			customer: String(customer).trim(),
			customer_id: String(customerId || '').trim(),
			operator: operatorName,
			/* 制单人 ID：营业员看单隔离的过滤字段（历史单据无此字段，仅管理员可见） */
			operator_id: actor.uid || '',
			items: rows,
			count,
			total_meters: totalMeters,
			discount_sum: discountSum,
			total_amount: totalAmount,
			received: rec,
			/* 收款状态落库：list 按状态筛选需要可查字段（云端派生维护，不信任前端） */
			pay_status: payStatusOf(totalAmount, rec),
			pay_logs: rec > 0 ? [{ amount: rec, operator: operatorName, date: docDate, time, request_id: '' }] : [],
			credit_before: creditBefore,
			remark: String(remark || '').trim(),
			request_id: String(requestId || '').trim(),
			date: docDate,
			time,
			create_date: Date.now(),
			update_date: Date.now(),
		}
		const res = await col().add(doc)
		/* 返回落库口径的关键字段：前端电子码单直接使用，保证码单=存档单据 */
		return ok({
			id: res.id,
			no,
			date: docDate,
			time,
			operator: doc.operator,
			received: rec,
			discountSum,
			creditBefore,
			creditAfter: round2(creditBefore + Math.max(0, totalAmount - rec)),
		})
	},

	/* ── 客户累计欠款：开单页选客户后实时查询 ──
	 * params.customerId → { credit }（Σ货款 − Σ已收，后续接入还款流水再减还款） */
	async getCustomerCredit(params) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const { customerId = '' } = params || {}
		if (!customerId) return fail('缺少客户 ID')
		const credit = await calcCustomerCredit(customerId)
		return ok({ credit })
	},

	/* ── 记录列表（分页，按创建时间倒序） ──
	 * params: page / pageSize / customerId / date / keyword（单号或客户名模糊）/
	 *         status（'' 全部 | 'unpaid' 待收款 | 'voided' 已作废）/ mineOnly（管理员只看自己）
	 * 看单隔离：营业员（非仓管级角色）强制 operator_id = 本人；管理员默认看全部。
	 * 首页附带今日统计 { count, amount, unpaid }（今日未作废单据聚合） */
	async list(params) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const { page = 1, pageSize = 20, customerId = '', date = '', keyword = '', status = '', mineOnly = false, skipStats = false } = params || {}
		const _ = cmd()

		const where = { voided: _.neq(true) }
		if (status === 'voided') where.voided = true
		else if (status === 'unpaid') where.pay_status = _.in(['unpaid', 'partial'])
		if (customerId) where.customer_id = customerId
		if (date) where.date = date
		/* 按人隔离：营业员只看自己开的单（历史单据无 operator_id，仅管理员可见） */
		if (isSalesRole(actor.roles) || mineOnly) where.operator_id = actor.uid

		/* 关键词：单号/客户名子串包含，任一命中；i 标志英文大小写不敏感。
		 * 注意：阿里云版 where 对象里直接传 $or 键不可靠（会被忽略），
		 * 必须用 dbCmd.or 指令与基础条件 AND 组合 */
		const kw = String(keyword || '').trim()
		const query = kw
			? _.and([
					where,
					_.or([
						{ no: new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') },
						{ customer: new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') },
					]),
				])
			: where

		const pageN = Math.max(1, page)
		const sizeN = Math.min(50, Math.max(1, pageSize))
		/* 翻页只取数据不回传 total：count 只首页算一次（前端已有总数），省一次全条件计数查询 */
		const [totalRes, listRes] = await Promise.all([
			pageN === 1 ? col().where(query).count() : Promise.resolve(null),
			col()
				.where(query)
				.field({
					no: true, customer: true, customer_id: true, operator: true, operator_id: true,
					count: true, total_meters: true, discount_sum: true, total_amount: true,
					received: true, pay_status: true, voided: true, void_reason: true,
					date: true, time: true, create_date: true,
				})
				.orderBy('create_date', 'desc')
				.skip((pageN - 1) * sizeN)
				.limit(sizeN)
				.get(),
		])

		/* 首页附带统计：今日单数/货款/待收 + 合计待收（全部未作废单据），列表头「一眼总账」用。
		 * 金额由数据库 $group 下推累加，不再把上千张单的金额字段拉回内存：
		 *   ① 传输量从「最多 2000 文档」降到 2 行结果；
		 *   ② 顺带修掉旧 limit(1000) 截断问题（单据破千后统计会偏小）。
		 * 待收按「逐单 clamp：max(0, 货款 − 已收)」累加，与前端展示口径一致。
		 * 按客户过滤（customerId）模式前端隐藏统计头 → 跳过；skipStats 表示前端统计仍新鲜 */
		const scoped = isSalesRole(actor.roles) || mineOnly
		let today = { count: 0, amount: 0, unpaid: 0 }
		let totalUnpaid = 0
		const withStats = pageN === 1 && !customerId && !skipStats
		if (withStats) {
			const $ = agg()
			const amtOf = $.ifNull(['$total_amount', 0])
			const recOf = $.ifNull(['$received', 0])
			const unpaidOf = $.cond({ if: $.gt([amtOf, recOf]), then: $.subtract([amtOf, recOf]), else: 0 })
			const scope = scoped ? { operator_id: actor.uid } : {}
			const [tRes, aRes] = await Promise.all([
				col()
					.aggregate()
					.match({ date: east8Now().date, voided: _.neq(true), ...scope })
					.group({ _id: null, count: $.sum(1), amount: $.sum(amtOf), unpaid: $.sum(unpaidOf) })
					.end(),
				col()
					.aggregate()
					.match({ voided: _.neq(true), ...scope })
					.group({ _id: null, unpaid: $.sum(unpaidOf) })
					.end(),
			])
			const t = (tRes.data || [])[0]
			if (t) {
				today = {
					count: Number(t.count) || 0,
					amount: round2(Number(t.amount) || 0),
					unpaid: round2(Number(t.unpaid) || 0),
				}
			}
			const a = (aRes.data || [])[0]
			totalUnpaid = round2(Number(a && a.unpaid) || 0)
		}

		return ok({
			list: listRes.data,
			/* 翻页不带 total（undefined 会被序列化丢弃，前端保留已有总数） */
			total: totalRes ? totalRes.total : undefined,
			page: pageN,
			pageSize: sizeN,
			hasMore: listRes.data.length >= sizeN,
			/* 未算统计时返回 null：前端据此保留本地统计值，不会被 0 覆盖 */
			today: withStats ? today : null,
			totalUnpaid: withStats ? totalUnpaid : null,
		})
	},

	/* ── 单据详情：params.id → { bill }（全字段含 items / pay_logs） ──
	 * 营业员只能看自己的单（operator_id 不匹配按无权限处理） */
	async detail(params) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const { id = '' } = params || {}
		if (!id) return fail('缺少单据 ID')
		const res = await col().where({ _id: id }).limit(1).get()
		const bill = res.data[0]
		if (!bill) return fail('单据不存在')
		if (isSalesRole(actor.roles) && bill.operator_id && bill.operator_id !== actor.uid) {
			return fail('无权查看该单据')
		}
		return ok({ bill })
	},

	/* ── 收款登记：对已有单据追加收款 → received 累加 + pay_logs 留痕 + pay_status 重算 ──
	 * params: { id, amount, requestId? }（requestId 幂等：重复提交不重复入账）
	 * 欠款联动：客户累计欠款由 calcCustomerCredit 聚合派生，received 更新后自动生效 */
	async receive(params) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const { id = '', amount = 0, requestId = '' } = params || {}
		if (!id) return fail('缺少单据 ID')
		const amt = round2(Number(amount) || 0)
		if (amt <= 0) return fail('收款金额必须大于 0')

		const res = await col().where({ _id: id }).limit(1).get()
		const bill = res.data[0]
		if (!bill) return fail('单据不存在')
		if (bill.voided) return fail('单据已作废，不能收款')
		if (isSalesRole(actor.roles) && bill.operator_id && bill.operator_id !== actor.uid) {
			return fail('无权操作该单据')
		}

		/* 幂等：同 requestId 已入过账直接返回当前状态 */
		const logs = Array.isArray(bill.pay_logs) ? bill.pay_logs : []
		if (requestId && logs.some((l) => l.request_id === requestId)) {
			return ok({ received: bill.received, payStatus: bill.pay_status, duplicated: true })
		}

		const { date, time } = east8Now()
		const operatorName = actorName(actor.user)
		const newReceived = round2((Number(bill.received) || 0) + amt)
		const newStatus = payStatusOf(Number(bill.total_amount) || 0, newReceived)
		await col().where({ _id: id }).update({
			received: newReceived,
			pay_status: newStatus,
			pay_logs: [...logs, { amount: amt, operator: operatorName, date, time, request_id: String(requestId || '') }],
			update_date: Date.now(),
		})
		return ok({ received: newReceived, payStatus: newStatus })
	},

	/* ── 作废（软删除）：仅管理员。单据保留留痕（void_operator/void_reason/void_time），
	 * 不参与列表默认筛选与客户欠款账本，绝不物理删除（审计/对账底线） ── */
	async voidBill(params) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		if (!actor.roles.includes('admin')) return fail('仅管理员可执行该操作')
		const { id = '', reason = '' } = params || {}
		if (!id) return fail('缺少单据 ID')
		const res = await col().where({ _id: id }).limit(1).get()
		const bill = res.data[0]
		if (!bill) return fail('单据不存在')
		if (bill.voided) return fail('单据已作废')

		const { date, time } = east8Now()
		await col().where({ _id: id }).update({
			voided: true,
			void_reason: String(reason || '').trim(),
			void_operator: actorName(actor.user),
			void_date: date,
			void_time: time,
			update_date: Date.now(),
		})
		return ok({})
	},
}
