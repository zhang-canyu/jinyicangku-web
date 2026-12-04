'use strict'

/* ════════════════════════════════════════════════════════════════
 * 色卡仓库管理（card-manage 云对象）
 *
 * 模型：色卡按「本」计数、单一存放点（色卡仓库），台账维度 = 品名
 *   color_card      台账（品名 → 结余本数）
 *   color_card_log  流水（入库/出库，只增不改，结余可由流水回放核对）
 * 口径：
 *   入库 = 做好的色卡放多少本进仓库；出库 = 从仓库领走多少本
 *   领卡不记客户（无客户维度，用途写备注）；低卡预警阈值为常量 LOW_QTY
 * 权限：查询需登录；入/出库需仓管级（admin/warehouse）
 * ════════════════════════════════════════════════════════════════ */

const { ok, fail, getActor, checkLogin, isStaff, actorName } = require('auth-common')
const { fetchAll } = require('db-common')

const db = uniCloud.database()
const colStock = () => db.collection('color_card')
const colLog = () => db.collection('color_card_log')
const colFabric = () => db.collection('fabric')

/* 低卡预警阈值（本）：结余 ≤ 该值计入「低卡预警」统计 */
const LOW_QTY = 5

/* 品名字典缓存（60s）：台账/流水拼名称用，避免每次全量拉 fabric */
let _fabricCache = null
let _fabricCacheAt = 0
async function fabricMap() {
	if (_fabricCache && Date.now() - _fabricCacheAt < 60 * 1000) return _fabricCache
	const rows = await fetchAll(colFabric(), null, ['_id', 'name'])
	_fabricCache = {}
	rows.forEach((f) => {
		_fabricCache[f._id] = f.name || '未命名'
	})
	_fabricCacheAt = Date.now()
	return _fabricCache
}

/* 台账结果缓存（120s）：list() 每次都要全量扫近 30 天出库流水并聚合，
 * 而台账是统计型数据、非秒级敏感——多用户/多设备同时打开本可只算一次。
 * 写后失效：batchAdjust 提交成功即清空，保证自己刚登记的单立刻可见 */
let _ledgerCache = null
let _ledgerCacheAt = 0
const LEDGER_TTL = 120 * 1000

module.exports = {
	/* ── 接口：台账 list() → { stats:{total,fabrics,low}, lowQty, list }
	 * list 元素：{ fabric_id, name, qty, last_date, out30 }；qty=null 表示未建账（从未入库）。
	 * out30 = 近 30 日出库合计本数（聚合流水，供前端计算「库存可用天数」判断消耗速率）。
	 * 排序：已建账在前按本数升序（低卡显眼），未建账在后按名称 ── */
	async list() {
		const denied = await checkLogin(this)
		if (denied) return denied
		/* 实例缓存命中：120s 内多用户并发只算一次（鉴权仍逐次执行，不影响权限） */
		if (_ledgerCache && Date.now() - _ledgerCacheAt < LEDGER_TTL) return ok(_ledgerCache)
		/* 近 30 日出库流水（type='out'）：交给数据库 $group 汇总（fabric_id → 本数合计）。
		 * 旧实现把整月流水（可达上万行）分页拉回内存累加，传输/解析成本高 */
		const $ = db.command.aggregate
		const since = Date.now() - 30 * 24 * 3600 * 1000
		const [stocks, names, outAgg] = await Promise.all([
			fetchAll(colStock(), null, ['fabric_id', 'qty', 'update_date']),
			fabricMap(),
			colLog()
				.aggregate()
				.match({ type: 'out', create_date: db.command.gte(since) })
				.group({ _id: '$fabric_id', qty: $.sum($.ifNull(['$qty', 0])) })
				.end(),
		])
		const qtyOf = {}
		const lastOf = {}
		stocks.forEach((s) => {
			qtyOf[s.fabric_id] = Number(s.qty) || 0
			lastOf[s.fabric_id] = s.update_date || 0
		})
		const out30Of = {}
		;(outAgg.data || []).forEach((r) => {
			out30Of[r._id] = (out30Of[r._id] || 0) + (Number(r.qty) || 0)
		})
		const list = Object.keys(names).map((fid) => ({
			fabric_id: fid,
			name: names[fid],
			qty: qtyOf[fid] != null ? qtyOf[fid] : null,
			last_date: lastOf[fid] || 0,
			out30: out30Of[fid] || 0,
		}))
		const booked = list.filter((x) => x.qty != null)
		const stats = {
			total: booked.reduce((s, x) => s + x.qty, 0),
			fabrics: booked.length,
			low: booked.filter((x) => x.qty <= LOW_QTY).length,
		}
		list.sort((a, b) => {
			if ((a.qty == null) !== (b.qty == null)) return a.qty == null ? 1 : -1
			if (a.qty != null && a.qty !== b.qty) return a.qty - b.qty
			return (a.name || '').localeCompare(b.name || '')
		})
		const payload = { stats, lowQty: LOW_QTY, list }
		_ledgerCache = payload
		_ledgerCacheAt = Date.now()
		return ok(payload)
	},

	/* ── 接口：批量入/出库单 batchAdjust({ type:'in'|'out', items:[{fabric_id,qty}], remark })
	 * 订单式提交：一单多行（不同品名 × 本数），单事务内逐行写流水 + 增减台账，
	 * 任一行失败整单回滚。同品名多行自动合并；出库逐行校验结余充足 ── */
	async batchAdjust(params = {}) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		if (!isStaff(actor.roles)) return fail('仅管理员和仓管可操作色卡出入库')
		const type = params.type === 'in' ? 'in' : params.type === 'out' ? 'out' : ''
		if (!type) return fail('操作类型错误')
		const remark = String(params.remark || '').trim().slice(0, 100)
		const raw = Array.isArray(params.items) ? params.items : []

		/* 规整行：同品名合并求和，逐行校验本数；行数上限 50（事务规模可控） */
		if (raw.length > 50) return fail('单次最多 50 行明细')
		const qtyOf = {}
		const order = []
		for (const it of raw) {
			const fid = String((it && it.fabric_id) || '')
			const qty = Math.floor(Number(it && it.qty) || 0)
			if (!fid) return fail('存在未选择品名的明细行')
			if (qty <= 0 || qty > 9999) return fail('本数需在 1-9999 之间')
			if (qtyOf[fid] == null) {
				order.push(fid)
				qtyOf[fid] = 0
			}
			qtyOf[fid] += qty
			if (qtyOf[fid] > 9999) return fail(`单行本数超限（≤9999）`)
		}
		if (!order.length) return fail('请至少添加一行明细')

		/* 品名有效性 + 台账批量读出（事务内不支持 where 查询） */
		const cmd = uniCloud.database().command
		const [frs, lrs] = await Promise.all([
			colFabric().where({ _id: cmd.in(order) }).limit(1000).get(),
			colStock().where({ fabric_id: cmd.in(order) }).limit(1000).get(),
		])
		const nameOf = {}
		frs.data.forEach((f) => {
			nameOf[f._id] = f.name || '未命名'
		})
		if (order.some((fid) => !nameOf[fid])) return fail('存在无效品名，请刷新后重试')
		const ledgerOf = {}
		lrs.data.forEach((l) => {
			ledgerOf[l.fabric_id] = l
		})

		/* 出库逐行校验结余（合并后口径），不足直接拒绝整单 */
		if (type === 'out') {
			for (const fid of order) {
				const cur = ledgerOf[fid] ? Number(ledgerOf[fid].qty) || 0 : 0
				if (qtyOf[fid] > cur) return fail(`「${nameOf[fid]}」结余不足（当前 ${cur} 本）`)
			}
		}

		const now = Date.now()
		const operator = actorName(actor.user)
		const transaction = await db.startTransaction()
		try {
			for (const fid of order) {
				await transaction.collection('color_card_log').add({
					fabric_id: fid,
					type,
					qty: qtyOf[fid],
					remark,
					operator,
					create_date: now,
				})
				const ledger = ledgerOf[fid]
				if (ledger) {
					const cur = Number(ledger.qty) || 0
					const next = type === 'in' ? cur + qtyOf[fid] : cur - qtyOf[fid]
					await transaction.collection('color_card').doc(ledger._id).update({ qty: next, update_date: now })
				} else {
					await transaction
						.collection('color_card')
						.add({ fabric_id: fid, qty: qtyOf[fid], create_date: now, update_date: now })
				}
			}
			await transaction.commit()
			_ledgerCache = null // 台账已变：清缓存，下次 list 重算（写后失效）
			return ok({ count: order.length })
		} catch (e) {
			await transaction.rollback().catch(() => {})
			return fail((e && e.message) || '提交失败，请重试')
		}
	},

	/* ── 接口：流水 logs({ fabric_id?, type?, offset?, limit? })
	 * 按时间倒序分页；品名走字典缓存 ── */
	async logs(params = {}) {
		const denied = await checkLogin(this)
		if (denied) return denied
		const cond = {}
		if (params.fabric_id) cond.fabric_id = String(params.fabric_id)
		const type = params.type === 'in' || params.type === 'out' ? params.type : ''
		if (type) cond.type = type
		const offset = Math.max(Number(params.offset) || 0, 0)
		const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 50)
		const [rows, names] = await Promise.all([
			colLog().where(cond).orderBy('create_date', 'desc').skip(offset).limit(limit).get(),
			fabricMap(),
		])
		const list = rows.data.map((l) => ({
			_id: l._id,
			fabric_id: l.fabric_id,
			name: names[l.fabric_id] || '未知品名',
			type: l.type,
			qty: Number(l.qty) || 0,
			remark: l.remark || '',
			operator: l.operator || '',
			create_date: l.create_date || 0,
		}))
		return ok({ list, hasMore: rows.data.length >= limit })
	},
}
