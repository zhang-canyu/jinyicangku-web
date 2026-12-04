'use strict'

/**
 * datetime-common：东八区日期/时间与业务单号生成的统一实现
 *
 * 背景：云函数运行环境默认 UTC+0，业务口径为东八区（UTC+8）——
 * 统一 +8h 后用 getUTC* 取字段，避免凌晨创建的单号/归日日期与前端本地日期错位。
 * 原先该模式在 quick-order/inbound/outbound/stocktake/report 各自实现（8 处拷贝），
 * 单号生成也有 QK/RK/CK/PD 四份同构逻辑，口径漂移风险由此消除。
 */

const pad2 = (x) => String(x).padStart(2, '0')

/** 东八区日期字符串 YYYY-MM-DD（默认当前时刻，可传时间戳） */
function east8Date(ts = Date.now()) {
	const d = new Date(Number(ts) + 8 * 3600 * 1000)
	return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}

/** 东八区时间 HH:mm（当日展示用） */
function east8Time(ts = Date.now()) {
	const d = new Date(Number(ts) + 8 * 3600 * 1000)
	return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

/** { date: 'YYYY-MM-DD', time: 'HH:mm' }（列表展示/落库口径） */
function east8Now(ts = Date.now()) {
	return { date: east8Date(ts), time: east8Time(ts) }
}

/** 东八区当日 0 点的时间戳（UTC ms），供「今天/近 N 天」窗口过滤 */
function east8DayStart(ts = Date.now()) {
	const d = new Date(Number(ts) + 8 * 3600 * 1000)
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 8 * 3600 * 1000
}

/**
 * 生成业务单号/批号：`${prefix}${YYMMDD}${序号}`（东八区日期 + 集合内当日最大序号 +1）
 * 单号规则统一来源：QK(快捷单)/RK(入库)/CK(出库)/PD(盘点批号) 原为四份拷贝
 * @param {object} col 集合引用（db.collection(...)）
 * @param {string} field 单号字段名（'no' / 'batch_no'）
 * @param {string} prefix 前缀（'QK' / 'RK' / 'CK' / 'PD'）
 * @param {number} pad 序号位数（默认 3；入库/批号历史口径为 2 位）
 * @param {number} tsRef 时间戳基准（默认当前，测试/补录场景可传指定时刻）
 * @returns {Promise<string>}
 */
async function genSerialNo(col, field, prefix, pad = 3, tsRef = Date.now()) {
	const d = new Date(Number(tsRef) + 8 * 3600 * 1000)
	const pre = `${prefix}${String(d.getUTCFullYear()).slice(-2)}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`
	const res = await col.where({ [field]: new RegExp(`^${pre}`) }).orderBy(field, 'desc').limit(1).get()
	const last = (res.data[0] && res.data[0][field]) || ''
	const seq = last ? parseInt(last.slice(-pad), 10) + 1 : 1
	return `${pre}${String(seq).padStart(pad, '0')}`
}

module.exports = { east8Date, east8Time, east8Now, east8DayStart, genSerialNo }
