'use strict'

/* ════════════════════════════════════════════════════════════════
 * 报表聚合（云对象 report-manage）
 *   pages/report/report.vue 唯一数据源
 *
 * 口径与列表页/首页统计完全一致（保证报表数字与单据对得上）：
 *   入库：inbound_order 状态 in ['已入库','已完成']（兼容历史两态），
 *         按登记日期 date（yyyy-MM-dd）归期
 *   出库：order 终态单（打样=已完成 / 大货·返厂=已发货），
 *         按完成时间 update_date（东八区时间戳）归期
 *
 * 权限：
 *   面向所有登录角色（admin / warehouse / salesperson）开放，数据口径一致；
 *   报表为经营看板，统一按整仓数据展示，无角色差异
 * ════════════════════════════════════════════════════════════════ */

/* ── 集合引用（惰性获取） ── */
let _inbound = null
let _outbound = null
let _item = null

function inboundCol() {
	if (!_inbound) _inbound = uniCloud.database().collection('inbound_order')
	return _inbound
}
function outboundCol() {
	if (!_outbound) _outbound = uniCloud.database().collection('order')
	return _outbound
}
function itemCol() {
	if (!_item) _item = uniCloud.database().collection('order_item')
	return _item
}

/* ── 统一返回结构 / 鉴权：抽到 common/auth-common 公共模块 ── */
const { ok, getActor } = require('auth-common')
const { east8Date, east8DayStart } = require('datetime-common')

/* ════════════════════════════════════════════════════════════════
 * 近 N 天销量排行辅助（产品销售 Top / 客户销量 Top 共用）
 * 口径与 dailyFlow / salesTrend 完全一致：
 *   区间内出库终态单（打样=已完成 / 大货·返厂=已发货），排除返厂，
 *   按 update_date 东八区归期；米数取 item.total_meters || sum(rolls)，
 *   条数打样不计（剪样段数无业务含义）
 * ════════════════════════════════════════════════════════════════ */
async function fetchTerminalOrders(days) {
	const cmd = uniCloud.database().command
	const startTs = east8DayStart() - (days - 1) * 24 * 3600 * 1000
	const endTs = startTs + days * 24 * 3600 * 1000 // 区间上限 = 明日 0 点（东八区无夏令时，24h 推算安全）
	const orders = []
	for (let offset = 0; ; offset += PAGE) {
		const res = await outboundCol()
			.where({
				kind: cmd.neq('return'),
				status: cmd.in(['已发货', '已完成']),
				update_date: cmd.gte(startTs).and(cmd.lt(endTs)),
			})
			.field({ customer: true, source: true })
			.skip(offset)
			.limit(PAGE)
			.get()
		orders.push(...res.data)
		if (res.data.length < PAGE) break
	}
	return orders
}

async function fetchWindowItems(orders) {
	const cmd = uniCloud.database().command
	const sampleOf = {}
	orders.forEach((o) => {
		if (o.source === 'sample') sampleOf[o._id] = true
	})
	const ids = orders.map((o) => o._id)
	const items = []
	for (let c0 = 0; c0 < ids.length; c0 += 400) {
		const part = ids.slice(c0, c0 + 400)
		for (let offset = 0; ; offset += PAGE) {
			const res = await itemCol()
				.where({ order_id: cmd.in(part) })
				.field({ order_id: true, name: true, count: true, total_meters: true, rolls: true })
				.skip(offset)
				.limit(PAGE)
				.get()
			items.push(...res.data)
			if (res.data.length < PAGE) break
		}
	}
	return { items, sampleOf }
}

const metersOf = (it) => it.total_meters || (it.rolls || []).reduce((s, v) => s + (Number(v) || 0), 0)

/* 分页拉取页大小：云函数单次 get 上限 500（旧值 100 让区间报表往返次数放大 5 倍） */
const PAGE = 500

/* 榜单内存缓存：云函数实例常驻期间复用聚合结果（60s TTL）。
 * 榜单窗口固定近30天、秒级精度不敏感，60s 内重复进入直接命中——
 * 免去每次「拉 1453+ 单 + 明细分页数十次 DB 往返」的开销 */
const _topCache = {}
const TOP_CACHE_TTL = 60 * 1000
async function cachedTop(key, fn) {
	const hit = _topCache[key]
	if (hit && Date.now() - hit.ts < TOP_CACHE_TTL) return hit.data
	const data = await fn()
	_topCache[key] = { ts: Date.now(), data }
	return data
}

module.exports = {
	/* ── 接口：出库报表 dailyFlow({ date, startDate })
	 * 日期参数（二选一，缺省=今天）：date 精确日（YYYY-MM-DD） / startDate 起始日（含，至今天）
	 * 区间内两类出库终态单：
	 *   打样：source=sample 且 status=已完成（配货完成即终态）
	 *   大货/返厂：status=已发货（确认发货），source≠sample（$ne 含历史缺省）
	 * 均按 update_date（终态达成时间，东八区）归期，返回 客户×品名 聚合表 ── */
	async dailyFlow(params = {}) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const cmd = uniCloud.database().command
		const { date = '', startDate = '' } = params || {}
		/* 日期窗口（东八区当日 0 点 ≤ t < 次日 0 点）：date 精确日 / startDate 开放区间 / 缺省今天 */
		const dayStart = (d) => Date.parse(`${d}T00:00:00+08:00`)
		let win
		if (date) {
			win = { gte: dayStart(date), lt: dayStart(date) + 24 * 3600 * 1000 }
		} else if (startDate) {
			win = { gte: dayStart(startDate) }
		} else {
			const t0 = east8DayStart()
			win = { gte: t0, lt: t0 + 24 * 3600 * 1000 }
		}
		const winCond = win.lt !== undefined ? cmd.gte(win.gte).and(cmd.lt(win.lt)) : cmd.gte(win.gte)

		/* 分页拉全：云函数单次 get 上限 100 条，区间单量可能超限
		 * 仅取聚合所需字段（_id / customer）；orderBy 保证 skip 翻页稳定 */
		const fetchRows = async (where) => {
			const out = []
			for (let offset = 0; ; offset += PAGE) {
				const res = await outboundCol()
					.where(where)
					.field({ customer: true, no: true, batchNo: true, source: true })
					.orderBy('update_date', 'desc')
					.skip(offset)
					.limit(PAGE)
					.get()
				out.push(...res.data)
				if (res.data.length < PAGE) break
			}
			return out
		}

		const [samples, ships] = await Promise.all([
			fetchRows({ source: 'sample', status: '已完成', update_date: winCond }),
			fetchRows({ source: cmd.neq('sample'), status: '已发货', update_date: winCond }),
		])

		/* ── 报表表格：区间单明细按 客户 × 品名 聚合（条数、米数） ── */
		/* order_id → 客户 映射（取自区间终态单本身）；samples 本身即打样单集合
		 * 打样单为开剪取样：明细 count=剪样段数，非真实条数 → 条数列不累计，仅计米数 */
		const custOf = {}
		const orderOf = {}
		const sampleOf = {}
		;[...samples, ...ships].forEach((o) => {
			custOf[o._id] = o.customer || ''
			/* 行点击跳订单详情所需：订单引用（单号兜底 batchNo，与列表页 openDetail 口径一致） */
			orderOf[o._id] = { id: o._id, no: o.no || o.batchNo || '', source: o.source || '' }
		})
		samples.forEach((o) => {
			sampleOf[o._id] = true
		})
		/* 分页拉全区间单的明细行（云函数单次 get 上限 100，in 条件分批防超限） */
		const itemRows = []
		const todayIds = Object.keys(custOf)
		for (let c0 = 0; c0 < todayIds.length; c0 += 400) {
			const ids = todayIds.slice(c0, c0 + 400)
			for (let offset = 0; ; offset += PAGE) {
				const res = await itemCol()
					.where({ order_id: cmd.in(ids) })
					.skip(offset)
					.limit(PAGE)
					.get()
				itemRows.push(...res.data)
				if (res.data.length < PAGE) break
			}
		}
		/* 历史行缺 total_meters 时用模块级 metersOf（rolls 细码求和）兜底 */
		const cell = {}
		itemRows.forEach((it) => {
			const cust = custOf[it.order_id] || ''
			const name = it.name || ''
			const key = `${cust}\u0001${name}`
			const c = (cell[key] = cell[key] || { customer: cust, name, count: 0, meters: 0, orders: {} })
			/* 行内订单去重收集（供前端点击行跳订单详情） */
			c.orders[it.order_id] = orderOf[it.order_id] || { id: it.order_id, no: '', source: '' }
			/* 打样开剪行不计条数（count=剪样段数无业务含义），仅大货/仓管单累计真实出库条数 */
			if (!sampleOf[it.order_id]) c.count += it.count || 0
			c.meters += metersOf(it)
		})
		const table = Object.values(cell)
			.map((c) => ({
				customer: c.customer,
				name: c.name,
				count: c.count,
				meters: Math.round(c.meters * 10) / 10,
				orders: Object.values(c.orders),
			}))
			.sort((a, b) => b.meters - a.meters)

		return ok({ table })
	},

	/* ── 接口：入库报表 dailyInbound({ date, startDate })
	 * 日期参数（二选一，缺省=今天）：date 精确日（YYYY-MM-DD） / startDate 起始日（含，至今天）
	 * 已入库单（状态两态兼容：已入库/已完成），按登记日期 date 归期，
	 * 按 品名 × 颜色 聚合：条数（入账卷数）与米数 ── */
	async dailyInbound(params = {}) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const cmd = uniCloud.database().command
		const { date = '', startDate = '' } = params || {}
		let dateCond
		if (date) {
			dateCond = { date }
		} else if (startDate) {
			dateCond = { date: cmd.gte(startDate) }
		} else {
			const now = new Date(Date.now() + 8 * 3600 * 1000)
			const p = (x) => String(x).padStart(2, '0')
			dateCond = { date: `${now.getUTCFullYear()}-${p(now.getUTCMonth() + 1)}-${p(now.getUTCDate())}` }
		}

		/* 分页拉全区间内已入库单 */
		const rows = []
		for (let offset = 0; ; offset += PAGE) {
			const res = await inboundCol()
				.where({ status: cmd.in(['已入库', '已完成']), ...dateCond })
				.field({ name: true, color: true, count: true, total_meters: true, rolls: true, no: true, batchNo: true })
				.skip(offset)
				.limit(PAGE)
				.get()
			rows.push(...res.data)
			if (res.data.length < PAGE) break
		}

		/* 品名 × 颜色 聚合；米数缺 total_meters 时用细码 rolls 求和兜底（历史数据） */
		const cell = {}
		rows.forEach((o) => {
			const name = o.name || ''
			const color = o.color || ''
			const key = `${name}\u0001${color}`
			const c = (cell[key] = cell[key] || { name, color, count: 0, meters: 0, orders: {} })
			c.orders[o._id] = { id: o._id, no: o.no || o.batchNo || '' }
			c.count += o.count || 0
			c.meters += o.total_meters || (o.rolls || []).reduce((s, v) => s + (Number(v) || 0), 0)
		})
		const table = Object.values(cell)
			.map((c) => ({ name: c.name, color: c.color, count: c.count, meters: Math.round(c.meters * 10) / 10, orders: Object.values(c.orders) }))
			.sort((a, b) => b.meters - a.meters)

		return ok({ table })
	},

	/* ── 接口：近 N 天销售曲线 salesTrend({ days })
	 * 口径与 dailyFlow 一致并排除返厂（销售 ≠ 返厂）：
	 *   打样单（source=sample 且 status=已完成）：计米数不计条数
	 *   大货单（source≠sample 且 status=已发货）：计米数计条数
	 * 按终态时间 update_date（东八区）归日；米数/条数取自明细 order_item（total_meters || rolls 求和），
	 * 与 dailyFlow 完全同源——主表冗余字段历史数据缺失不可靠，不读主表
	 * 缺数日补零保证曲线连续。返回：{ matched, days:[{date,meters,count}], total, avg, peak } ── */
	async salesTrend(params = {}) {
		const actor = await getActor(this)
		if (actor.fail) return actor.fail
		const cmd = uniCloud.database().command
		const days = Math.min(Math.max(Number(params && params.days) || 30, 7), 90)
		/* 东八区今天 0 点（统一工具），往前推 days-1 天 */
		const startTs = east8DayStart() - (days - 1) * 24 * 3600 * 1000
		const endTs = startTs + days * 24 * 3600 * 1000 // 区间上限 = 明日 0 点

		/* 分页拉全区间终态单；$ne 兼容历史缺 kind 的单 */
		const orders = []
		for (let offset = 0; ; offset += PAGE) {
			const res = await outboundCol()
				.where({
					kind: cmd.neq('return'),
					status: cmd.in(['已发货', '已完成']),
					update_date: cmd.gte(startTs).and(cmd.lt(endTs)),
				})
				.field({ source: true, update_date: true })
				.skip(offset)
				.limit(PAGE)
				.get()
			orders.push(...res.data)
			if (res.data.length < PAGE) break
		}

		/* order_id → { 归日期, 是否打样 } 映射 */
		const meta = {}
		orders.forEach((o) => {
			meta[o._id] = { day: east8Date(o.update_date || 0), sample: o.source === 'sample' }
		})

		/* 分批拉区间单明细，按单的日期归桶累加米数/条数（与 dailyFlow 完全同源：
		 * 米数取 item.total_meters，历史行缺失用 rolls 细码求和兜底；打样不计条数） */
		const bucket = {}
		const ids = Object.keys(meta)
		for (let c0 = 0; c0 < ids.length; c0 += 400) {
			const part = ids.slice(c0, c0 + 400)
			for (let offset = 0; ; offset += PAGE) {
				const res = await itemCol()
					.where({ order_id: cmd.in(part) })
					.field({ order_id: true, count: true, total_meters: true, rolls: true })
					.skip(offset)
					.limit(PAGE)
					.get()
				res.data.forEach((it) => {
					const m = meta[it.order_id]
					if (!m) return
					const meters = it.total_meters || (it.rolls || []).reduce((s, v) => s + (Number(v) || 0), 0)
					const b = (bucket[m.day] = bucket[m.day] || { meters: 0, count: 0 })
					b.meters += Number(meters) || 0
					if (!m.sample) b.count += Number(it.count) || 0
				})
				if (res.data.length < PAGE) break
			}
		}

		/* 逐日输出（缺数日补零），附区间汇总/日均/峰值 */
		const out = []
		for (let i = 0; i < days; i++) {
			const d = east8Date(startTs + i * 24 * 3600 * 1000)
			const b = bucket[d] || { meters: 0, count: 0 }
			out.push({ date: d, meters: Math.round(b.meters * 10) / 10, count: b.count })
		}
		const totalMeters = Math.round(out.reduce((s, x) => s + x.meters, 0) * 10) / 10
		return ok({
			matched: orders.length, // 诊断用：区间内命中的终态单数（0=查询口径没匹配到单，>0=前端渲染问题）
			days: out,
			total: { meters: totalMeters, count: out.reduce((s, x) => s + x.count, 0) },
			avg: Math.round((totalMeters / days) * 10) / 10,
			peak: out.reduce((m, x) => (x.meters > m.meters ? x : m), out[0] || { date: '', meters: 0, count: 0 }),
			})
			},

			/* ── 接口：近 N 天产品销售 Top（topProducts({ days, limit })）
			 * 按品名（order_item.name）聚合米数/条数，条数降序取前 limit（缺省 10）。
			 * 口径与 dailyFlow 一致：排除返厂、打样不计条数 ── */
			async topProducts(params = {}) {
			const actor = await getActor(this)
			if (actor.fail) return actor.fail
			const days = Math.min(Math.max(Number(params && params.days) || 30, 7), 90)
			const limit = Math.min(Math.max(Number(params && params.limit) || 10, 3), 50)
			/* 60s 实例缓存：榜单口径全局一致，免去每次「拉区间单 + 明细分页数十次往返」 */
			const list = await cachedTop(`products|${days}|${limit}`, async () => {
				const orders = await fetchTerminalOrders(days)
				if (!orders.length) return []
				const { items, sampleOf } = await fetchWindowItems(orders)
				const cell = {}
				items.forEach((it) => {
					const name = it.name || ''
					const c = (cell[name] = cell[name] || { name, meters: 0, count: 0 })
					c.meters += Number(metersOf(it)) || 0
					if (!sampleOf[it.order_id]) c.count += Number(it.count) || 0
				})
				return Object.values(cell)
					.map((c) => ({ name: c.name, meters: Math.round(c.meters * 10) / 10, count: c.count }))
					.sort((a, b) => b.count - a.count)
					.slice(0, limit)
			})
			return ok({ list })
			},

			/* ── 接口：近 N 天客户销量 Top（topCustomers({ days, limit })）
			* 按客户（order.customer）聚合米数/条数，条数降序取前 limit（缺省 10）。
			* 口径与 dailyFlow 一致：排除返厂、打样不计条数 ── */
			async topCustomers(params = {}) {
			const actor = await getActor(this)
			if (actor.fail) return actor.fail
			const days = Math.min(Math.max(Number(params && params.days) || 30, 7), 90)
			const limit = Math.min(Math.max(Number(params && params.limit) || 10, 3), 50)
			const list = await cachedTop(`customers|${days}|${limit}`, async () => {
				const orders = await fetchTerminalOrders(days)
				if (!orders.length) return []
				const custOf = {}
				orders.forEach((o) => {
					custOf[o._id] = o.customer || '未命名'
				})
				const { items, sampleOf } = await fetchWindowItems(orders)
				const cell = {}
				items.forEach((it) => {
					const customer = custOf[it.order_id] || '未命名'
					const c = (cell[customer] = cell[customer] || { customer, meters: 0, count: 0 })
					c.meters += Number(metersOf(it)) || 0
					if (!sampleOf[it.order_id]) c.count += Number(it.count) || 0
				})
				return Object.values(cell)
					.map((c) => ({ customer: c.customer, meters: Math.round(c.meters * 10) / 10, count: c.count }))
					.sort((a, b) => b.count - a.count)
					.slice(0, limit)
			})
			return ok({ list })
			},

		/* ── 接口：近 N 天产品滞销 Top（slowMoving({ days, limit })）
		 * 分母：当前有在库库存的品名（stock_roll.status='在库' 按 fabric_id 聚合卷数/米数）
		 * 分子：区间内该品名的销售条数/米数——口径与 topProducts 完全一致（排除返厂、打样不计条数）
		 * 排序：条数升序（0 条最前）→ 条数相同按在库米数降序（压货最多的先暴露）
		 * 返回：{ list:[{ name, count, meters, stockMeters, stockRolls }] } ── */
		async slowMoving(params = {}) {
			const actor = await getActor(this)
			if (actor.fail) return actor.fail
			const days = Math.min(Math.max(Number(params && params.days) || 30, 7), 90)
			const limit = Math.min(Math.max(Number(params && params.limit) || 10, 3), 50)
			const list = await cachedTop(`slow|${days}|${limit}`, async () => {
				const db = uniCloud.database()
				const cmd = db.command
				const $ = db.command.aggregate
				/* 在库库存：聚合到「品名粒度」（卷数/米数），不把上万卷明细拉回云函数 */
				const stockRes = await db
					.collection('stock_roll')
					.aggregate()
					.match({ status: '在库' })
					.group({ _id: '$fabric_id', rolls: $.sum(1), meters: $.sum($.ifNull(['$length', 0])) })
					.end()
				const stockRows = (stockRes.data || []).filter((r) => r._id)
				if (!stockRows.length) return []
				/* fabric_id → 品名（分批 in，避免单次条件超限） */
				const nameOf = {}
				const ids = stockRows.map((r) => r._id)
				for (let i = 0; i < ids.length; i += 200) {
					const part = ids.slice(i, i + 200)
					const res = await db.collection('fabric').where({ _id: cmd.in(part) }).field({ name: true }).limit(200).get()
					res.data.forEach((f) => {
						nameOf[f._id] = f.name || ''
					})
				}
				/* 按「品名」归并库存：历史可能同品名重复建档（多条 fabric_id），
				 * 而销售侧按 name 聚合，两边必须同粒度，否则列表会出现同名重复行 */
				const stockByName = {}
				stockRows.forEach((r) => {
					const name = nameOf[r._id] || '未知品名'
					const s = (stockByName[name] = stockByName[name] || { stockMeters: 0, stockRolls: 0 })
					s.stockMeters += Number(r.meters) || 0
					s.stockRolls += Number(r.rolls) || 0
				})
				/* 区间销售：与 topProducts 同源同口径，只按品名汇总 */
				const orders = await fetchTerminalOrders(days)
				const sales = {}
				if (orders.length) {
					const { items, sampleOf } = await fetchWindowItems(orders)
					items.forEach((it) => {
						const name = it.name || ''
						const c = (sales[name] = sales[name] || { count: 0, meters: 0 })
						c.meters += Number(metersOf(it)) || 0
						if (!sampleOf[it.order_id]) c.count += Number(it.count) || 0
					})
				}
				return Object.keys(stockByName)
					.map((name) => {
						const s = sales[name] || { count: 0, meters: 0 }
						return {
							name,
							count: s.count,
							meters: Math.round(s.meters * 10) / 10,
							stockMeters: Math.round(stockByName[name].stockMeters * 10) / 10,
							stockRolls: stockByName[name].stockRolls,
						}
					})
					.sort((a, b) => (a.count !== b.count ? a.count - b.count : b.stockMeters - a.stockMeters))
					.slice(0, limit)
			})
			return ok({ list })
		},

		/* ── 接口：首页 KPI 汇总（dashboardSummary）——一次请求返回 5 张统计卡数据
		 *   inboundToday / outboundToday 当天入库/出库条数
		 *   stockRolls 在库卷数（stock_roll status='在库' 总条数）
		 *   newCustomers 今日新增客户数（customer.create_date ≥ 东八区今天 0 点）
		 *   replenishCount 缺货/需补货数：当前口径=建档品名中在库卷数为 0 的品名数
		 *     （补货点/安全库存字段就绪后升级为 缺货+需补货 品名数）
		 *   *Prev 为昨日值，供前端算环比 delta；在库/缺货为即时值无 prev
		 * 60s 实例缓存：KPI 秒级不敏感，高频进首页免重复聚合 */
		async dashboardSummary() {
			const actor = await getActor(this)
			if (actor.fail) return actor.fail
			const data = await cachedTop('dashboard', async () => {
				const db = uniCloud.database()
				const cmd = db.command
				const $ = db.command.aggregate
				const todayStart = east8DayStart()
				const todayStr = east8Date(Date.now())
				const yesterdayStr = east8Date(todayStart - 24 * 3600 * 1000)

				/* 今日/昨日入库条数（入库报表同口径：已入库/已完成 两态兼容，按登记日期 date 归期） */
				const inSum = async (dateStr) => {
					const res = await db.collection('inbound_order')
						.aggregate()
						.match({ status: cmd.in(['已入库', '已完成']), date: dateStr })
						.group({ _id: null, count: $.sum($.ifNull(['$count', 0])) })
						.end()
					return (res.data && res.data[0] && res.data[0].count) || 0
				}

				/* 今日/昨日出库条数（salesTrend 同口径：排除返厂的终态单按 update_date 归期，
				 * 打样单计米不计条——明细 count 仅在非打样单累计） */
				const outCount = async (startTs, endTs) => {
					const orders = []
					for (let offset = 0; ; offset += PAGE) {
						const res = await outboundCol()
							.where({
								kind: cmd.neq('return'),
								status: cmd.in(['已发货', '已完成']),
								update_date: cmd.gte(startTs).and(cmd.lt(endTs)),
							})
							.field({ _id: true, source: true })
							.skip(offset)
							.limit(PAGE)
							.get()
						orders.push(...res.data)
						if (res.data.length < PAGE) break
					}
					if (!orders.length) return 0
					const sampleIds = new Set(orders.filter((o) => o.source === 'sample').map((o) => o._id))
					let count = 0
					const ids = orders.map((o) => o._id)
					for (let c0 = 0; c0 < ids.length; c0 += 400) {
						const part = ids.slice(c0, c0 + 400)
						for (let offset = 0; ; offset += PAGE) {
							const res = await itemCol()
								.where({ order_id: cmd.in(part) })
								.field({ order_id: true, count: true })
								.skip(offset)
								.limit(PAGE)
								.get()
							res.data.forEach((it) => {
								if (!sampleIds.has(it.order_id)) count += Number(it.count) || 0
							})
							if (res.data.length < PAGE) break
						}
					}
					return count
				}

				const [inboundToday, inboundPrev, outboundToday, outboundPrev, custToday, custPrev, stockRes, fabricTotalRes, stockedRes] = await Promise.all([
					inSum(todayStr),
					inSum(yesterdayStr),
					outCount(todayStart, todayStart + 24 * 3600 * 1000),
					outCount(todayStart - 24 * 3600 * 1000, todayStart),
					db.collection('customer').where({ create_date: cmd.gte(todayStart) }).count(),
					db.collection('customer').where({ create_date: cmd.gte(todayStart - 24 * 3600 * 1000).and(cmd.lt(todayStart)) }).count(),
					db.collection('stock_roll').where({ status: '在库' }).count(),
					db.collection('fabric').count(),
					/* 有在库卷的品名数（distinct fabric_id）：缺货品名 = 建档总数 − 有货品名 */
					db.collection('stock_roll').aggregate()
						.match({ status: '在库' })
						.group({ _id: '$fabric_id' })
						.count('total')
						.end(),
				])
				const stockedCount = (stockedRes.data && stockedRes.data[0] && stockedRes.data[0].total) || 0
				return {
					inboundToday,
					inboundPrev,
					outboundToday,
					outboundPrev,
					stockRolls: stockRes.total || 0,
					newCustomers: custToday.total || 0,
					customersPrev: custPrev.total || 0,
					replenishCount: Math.max((fabricTotalRes.total || 0) - stockedCount, 0),
				}
			})
			return ok(data)
		},
			}
