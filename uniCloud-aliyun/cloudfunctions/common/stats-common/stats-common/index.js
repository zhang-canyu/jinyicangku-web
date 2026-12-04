'use strict'

/* ════════════════════════════════════════════════════════════════
 * 首页统计公共实现（出入库两侧口径集中一处，避免多对象各写一份）
 *
 *   inboundTodayStats()       今日到货/退货条数 + 待入库单数
 *   outboundTodayStats(actor) 今日出货/返厂条数 + 待确认/待配货/待发货/今日新增待配货
 *
 * 口径与各自列表页筛选严格一致，调用方只做鉴权与缓存：
 *   inbound-manage.stats / outbound-manage.stats / home-manage.stats
 * ════════════════════════════════════════════════════════════════ */

/* 东八区今天：云函数默认 UTC+0，必须显式 +8h 后再取日期 */
function east8Today() {
	const now = new Date(Date.now() + 8 * 3600 * 1000)
	const p = (x) => String(x).padStart(2, '0')
	return `${now.getUTCFullYear()}-${p(now.getUTCMonth() + 1)}-${p(now.getUTCDate())}`
}

/* ── 入库侧 ──
 * 今日口径：已入库（兼容历史「已完成」）+ 登记日期（date）= 今天，按 kind 分组求和 count
 * 待入库：状态（待入库/待确认）计数，与列表页筛选一致 */
async function inboundTodayStats() {
	const db = uniCloud.database()
	const cmd = db.command
	const $ = db.command.aggregate
	const col = db.collection('inbound_order')
	const today = east8Today()

	const [todayRes, pendingRes] = await Promise.all([
		col
			.aggregate()
			.match({ status: cmd.in(['已入库', '已完成']), date: today })
			.group({ _id: '$kind', count: $.sum('$count') })
			.end(),
		col.where({ status: cmd.in(['待入库', '待确认']) }).count(),
	])

	let todayArrival = 0
	let todayReturn = 0
	;(todayRes.data || []).forEach((r) => {
		if (r._id === 'return') todayReturn = r.count || 0
		else todayArrival = r.count || 0
	})
	return {
		todayArrival,
		todayReturn,
		todayBills: todayArrival + todayReturn,
		todayCount: todayArrival + todayReturn,
		pendingBills: pendingRes.total || 0,
	}
}

/* ── 出库侧 ──
 * 今日出货/返厂全员共享（按 status=已发货 + 当天 update_date 聚合 kind，不按 created_by 限制）；
 * 待确认/待配货/待发货/今日新增待配货按营业员隔离（营业员只看自己创建的单） */
async function outboundTodayStats(actor) {
	const db = uniCloud.database()
	const cmd = db.command
	const $ = db.command.aggregate
	const col = db.collection('order')
	const today = east8Today()
	const start = Date.parse(`${today}T00:00:00+08:00`)
	const end = start + 24 * 3600 * 1000
	const roles = (actor && actor.roles) || []
	const scoped = !(roles.includes('admin') || roles.includes('warehouse'))
	const scope = scoped ? { created_by: actor.uid } : null

	const shippedMatch = { status: '已发货', update_date: cmd.gte(start).and(cmd.lt(end)) }
	const allocateWhere = scope ? { status: '待配货', ...scope } : { status: '待配货' }

	const [todayRes, pendingRes, allocateRes, shippingRes, todayAllocateRes] = await Promise.all([
		col.aggregate().match(shippedMatch).group({ _id: '$kind', count: $.sum('$count') }).end(),
		col.where(scope ? { status: '待确认', ...scope } : { status: '待确认' }).count(),
		col.where(allocateWhere).count(),
		col.where(scope ? { status: '待发货', ...scope } : { status: '待发货' }).count(),
		col.where({ ...allocateWhere, date: today }).count(),
	])

	let todayShip = 0
	let todayBack = 0
	;(todayRes.data || []).forEach((r) => {
		if (r._id === 'return') todayBack = r.count || 0
		else todayShip = r.count || 0
	})
	return {
		todayShip,
		todayBack,
		todayBills: todayShip + todayBack,
		todayCount: todayShip + todayBack,
		pendingBills: pendingRes.total || 0,
		allocateBills: allocateRes.total || 0,
		todayAllocateBills: todayAllocateRes.total || 0,
		shippingBills: shippingRes.total || 0,
	}
}

module.exports = {
	east8Today,
	inboundTodayStats,
	outboundTodayStats,
}
