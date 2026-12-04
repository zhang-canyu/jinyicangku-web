'use strict'

/* ════════════════════════════════════════════════════════════════
 * 订阅消息通知公共模块 — 出库单状态变更通知
 *
 * 通道：微信小程序订阅消息（一次性订阅，额度由前端下单成功页 uni.requestSubscribeMessage 攒取）
 * 兜底：无论发送成败，先写 notify-log（后续应用内消息中心/红点可复用）
 *
 * 模板：订单状态通知（公众平台 → 订阅消息）
 *   character_string4.DATA 订单号
 *   thing9.DATA            客户姓名（thing ≤20 字）
 *   phrase8.DATA           订单状态（phrase ≤5 字）
 *
 * 使用约束：
 *   1. 只允许在业务云函数「事务 commit 之后」调用（事务外副作用，与 touchCustomers 同口径）
 *   2. 调用方需 try/catch 包裹，通知失败不影响单据主流程
 * ════════════════════════════════════════════════════════════════ */

const createConfig = require('uni-config-center')

/* 订阅消息模板 ID（更换模板时同步修改 data 字段键名）
 * 前端对应配置：common/config/notify.js（两端需同步更换） */
const TMPL_ALLOCATED = 'UfxAWP64k41EfX_eCoimO-r1YL29SLQDu5SUHCl-E7g'

/* 新下单通知（营业员下单 → 通知全体仓管）
 * 模板字段（公众平台模板详情键名）：character_string13=订单编号 / thing9=客户名称 / name2=下单用户
 * 订单编号为 character_string 类型，可承载完整单号（CK260904001） */
const TMPL_ORDER_CREATED = '2W6EjPVMUmDW3g9blbbzDGQ3sqxlvx4V-eecnz0F1wM'

/* 接收「新下单通知」的角色：与 auth-common.isStaff 同口径（admin/warehouse 均可配货） */
const STAFF_ROLES = ['warehouse', 'admin']

/* 点击通知跳转的出库单详情页 */
function detailPath(no) {
	return `pages/detail/detail-out?no=${encodeURIComponent(no || '')}`
}

/* access_token 内存缓存：同一热实例复用，冷启动重取（本场景发送频率低，可接受）
 * _tokenPending：并发调用共享同一次换取请求，避免群发时 N 个接收人各换一次 token */
let _tokenCache = { token: '', expire: 0 }
let _tokenPending = null

/* mp-weixin appid/appsecret：复用 uni-config-center/uni-id/config.json 的 mp-weixin.oauth.weixin */
function mpConfig() {
	const cfg = createConfig({ pluginId: 'uni-id' }).config() || {}
	const mp = (cfg['mp-weixin'] && cfg['mp-weixin'].oauth && cfg['mp-weixin'].oauth.weixin) || {}
	return { appid: mp.appid || '', appsecret: mp.appsecret || '' }
}

async function getAccessToken() {
	const now = Date.now()
	if (_tokenCache.token && now < _tokenCache.expire) return _tokenCache.token
	// 并发去重：同一冷实例上首批并发请求共用一次网络换取
	if (_tokenPending) return _tokenPending
	_tokenPending = (async () => {
		const { appid, appsecret } = mpConfig()
		if (!appid || !appsecret) {
			throw new Error('缺少小程序 appid/appsecret（uni-config-center/uni-id/config.json → mp-weixin.oauth.weixin）')
		}
		const res = await uniCloud.httpclient.request('https://api.weixin.qq.com/cgi-bin/token', {
			method: 'GET',
			/* 微信该接口参数名为 secret（非 appsecret），传错报 41004 appsecret missing */
			data: { grant_type: 'client_credential', appid, secret: appsecret },
			dataType: 'json',
			timeout: 8000,
		})
		const body = (res && res.data) || {}
		if (!body.access_token) throw new Error('获取 access_token 失败：' + JSON.stringify(body))
		/* 提前 5 分钟过期，避免临界点拿到失效 token */
		_tokenCache = { token: body.access_token, expire: now + ((Number(body.expires_in) || 7200) - 300) * 1000 }
		return _tokenCache.token
	})()
	try {
		return await _tokenPending
	} finally {
		_tokenPending = null
	}
}

/* thing 类型截断（≤20 字）；空值兜底 */
function thing(v, fallback) {
	const s = String(v == null ? '' : v).trim().slice(0, 20)
	return s || fallback
}

/* name 类型截断（≤10 字）；空值兜底 */
function name(v, fallback) {
	const s = String(v == null ? '' : v).trim().slice(0, 10)
	return s || fallback
}

/* openid 解析（单人与群发共用）：uni-id-users.wx_openid 对象键随绑定端而异——
 * uni-id-co 在小程序端写入的键为 "mp"，另有 "mp_<dcloudAppId>" 冗余键；
 * 兼容历史字符串形态与旧键名，兜底取对象内任意值 */
function pickOpenid(wxo) {
	if (!wxo) return ''
	if (typeof wxo === 'string') return wxo
	if (typeof wxo !== 'object') return ''
	const direct = wxo['mp'] || wxo['mp-weixin'] || ''
	if (direct) return direct
	return Object.values(wxo).filter((v) => typeof v === 'string' && v)[0] || ''
}

/* 发送订阅消息（低层）：失败抛错，由上层记录
 * access_token 拼 URL 查询串、body 为纯 JSON 字符串（微信接口标准调用方式） */
async function sendSubscribe(openid, templateId, page, data) {
	const token = await getAccessToken()
	const res = await uniCloud.httpclient.request(
		`https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(token)}`,
		{
			method: 'POST',
			content: JSON.stringify({ touser: openid, template_id: templateId, page, data }),
			contentType: 'json',
			dataType: 'json',
			timeout: 8000,
		},
	)
	const body = (res && res.data) || {}
	if (body.errcode !== 0) throw new Error(`订阅消息发送失败 errcode=${body.errcode} errmsg=${body.errmsg || ''}`)
	return body
}

/* 写 notify-log：先写后发，发送结果回写（兜底应用内消息中心） */
async function writeLog(log) {
	try {
		await uniCloud.database().collection('notify-log').add(log)
	} catch (e) {
		// 日志落库失败不影响通知主流程
	}
}

/* 批量写 notify-log：群发场景一次性落库（receiver_uid 保持单值语义，一人一条），
 * 避免逐条 add 叠加 N 次数据库 RTT 拖慢「提交下单」响应 */
async function writeLogs(logs) {
	if (!logs || !logs.length) return
	try {
		await uniCloud.database().collection('notify-log').add(logs)
	} catch (e) {
		// 批量失败退化为逐条重试，尽最大努力留痕
		for (const log of logs) await writeLog(log)
	}
}

/* ── 配货完成通知下单营业员（allocate：待配货→待确认；sampleAllocate：待配货→已完成）──
 * order：主表记录（需含 _id/no/customer/created_by）；statusTo 文案随流转类型传入。
 * 无 created_by（仓管直接出库单）不通知——配货人即建单人，无信息差。
 * 全程静默失败，返回 { sent, reason } 仅供调用方日志参考 */
async function notifyOrderAllocated(order, operatorName, statusTo = '已配货') {
	const res = { sent: false, reason: '' }
	try {
		if (!order || !order._id) { res.reason = 'invalid_order'; return res }
		const receiver = String(order.created_by || '').trim()
		if (!receiver) { res.reason = 'no_receiver'; return res }

		const no = String(order.no || '')
		const log = {
			event: 'allocated',
			order_id: String(order._id),
			order_no: no,
			customer: String(order.customer || ''),
			receiver_uid: receiver,
			status_from: '待配货',
			status_to: statusTo,
			operator: String(operatorName || ''),
			channel: 'subscribe',
			sent: false,
			reason: '',
			create_date: Date.now(),
		}

		const db = uniCloud.database()
		const ures = await db.collection('uni-id-users').doc(receiver).field({ wx_openid: true }).get()
		const u = ures && ures.data && ures.data[0]
		const openid = pickOpenid(u && u.wx_openid)
		if (!openid) {
			log.reason = 'no_openid'
			await writeLog(log)
			res.reason = log.reason
			return res
		}

		await sendSubscribe(openid, TMPL_ALLOCATED, detailPath(no), {
			character_string4: { value: no.slice(0, 32) || '-' },
			thing9: { value: thing(order.customer, '客户未填') },
			phrase8: { value: String(statusTo || '已配货').slice(0, 5) },
		})
		log.sent = true
		await writeLog(log)
		res.sent = true
		return res
	} catch (e) {
		res.reason = String((e && e.message) || e)
		try {
			await writeLog({
				event: 'allocated',
				order_id: String((order && order._id) || ''),
				order_no: String((order && order.no) || ''),
				customer: String((order && order.customer) || ''),
				receiver_uid: String((order && order.created_by) || ''),
				status_from: '待配货',
				status_to: String(statusTo || '已配货'),
				operator: String(operatorName || ''),
				channel: 'subscribe',
				sent: false,
				reason: res.reason,
				create_date: Date.now(),
			})
		} catch (e2) {
			// 双重失败仅放弃记录
		}
		return res
	}
}

/* ── 新下单通知全体仓管（create：营业员/打样下单成功，状态进入「待配货」）──
 * 与 notifyOrderAllocated 同口径：事务 commit 之后调用、全程静默失败、notify-log 兜底。
 * 差异：接收人是「一批人」——所有仓管级用户（role ∈ STAFF_ROLES），逐个解析 openid 逐个发，
 * 每人一条 notify-log（receiver_uid 保持单值语义，schema 无需改结构）。
 * 额度说明：一次性订阅额度按接收人本人累加，仓管须自己在「出库订单」页授权过才有额度，
 * 未授权时微信返回 43101，此处静默记 reason，不影响建单。
 * 返回 { sent, total, reason } 仅供调用方日志参考 */
async function notifyOrderCreated(order, operatorName, statusTo = '待配货') {
	const res = { sent: 0, total: 0, reason: '' }
	try {
		if (!order || !order._id) { res.reason = 'invalid_order'; return res }
		const no = String(order.no || '')
		const base = {
			event: 'created',
			order_id: String(order._id),
			order_no: no,
			customer: String(order.customer || ''),
			receiver_uid: '',
			status_from: '',
			status_to: String(statusTo || '待配货'),
			operator: String(operatorName || ''),
			channel: 'subscribe',
			sent: false,
			reason: '',
			create_date: Date.now(),
		}
		if (!TMPL_ORDER_CREATED) {
			base.reason = 'tmpl_not_configured'
			await writeLog(base)
			res.reason = base.reason
			return res
		}

		/* 查全部在职仓管：role 为数组，数组包含语义可直接 where 命中；
		 * 不按 status 过滤——部分历史用户无该字段，避免静默漏掉接收人
		 *（离职人员由管理员解绑微信后自然落到 no_openid，不会误发） */
		const db = uniCloud.database()
		const cmd = db.command
		const ures = await db
			.collection('uni-id-users')
			.where(cmd.or(STAFF_ROLES.map((r) => ({ role: r }))))
			.field({ _id: true, wx_openid: true })
			.limit(50)
			.get()
		const users = (ures && ures.data) || []
		res.total = users.length
		if (!users.length) { res.reason = 'no_receiver'; return res }

		const selfUid = String(order.created_by || '').trim() // 管理员自下单不自我通知
		/* 并发发送 + 批量落日志：仓管组通常 3~10 人，逐个串行会把「一次微信接口 ≈ 数百毫秒 RTT」
		 * 累加成数秒，直接转嫁为前端「提交下单」的等待。改为一次并发发送、最后一并写日志，
		 * 整段耗时由 N×RTT 收敛到 ≈1×RTT。 */
		const targets = []
		for (const u of users) {
			const uid = String((u && u._id) || '')
			if (uid && uid === selfUid) continue
			targets.push({ uid, openid: pickOpenid(u && u.wx_openid) })
		}
		if (!targets.length) { res.reason = 'no_receiver'; return res }

		const logs = []
		await Promise.all(
			targets.map(async (t) => {
				const log = Object.assign({}, base, { receiver_uid: t.uid })
				if (!t.openid) {
					log.reason = 'no_openid'
					logs.push(log)
					return
				}
				try {
					await sendSubscribe(t.openid, TMPL_ORDER_CREATED, detailPath(no), {
						/* 键名取自公众平台模板详情：订单编号 character_string13 / 客户名称 thing9 / 下单用户 name2 */
						character_string13: { value: no.slice(0, 32) || '-' },
						thing9: { value: thing(order.customer, '客户未填') },
						name2: { value: name(operatorName, '营业员') },
					})
					log.sent = true
				} catch (e) {
					log.reason = String((e && e.message) || e)
				}
				logs.push(log)
			}),
		)
		await writeLogs(logs)
		res.sent = logs.filter((l) => l.sent).length
		return res
	} catch (e) {
		res.reason = String((e && e.message) || e)
		await writeLog({
			event: 'created',
			order_id: String((order && order._id) || ''),
			order_no: String((order && order.no) || ''),
			customer: String((order && order.customer) || ''),
			receiver_uid: '',
			status_from: '',
			status_to: String(statusTo || '待配货'),
			operator: String(operatorName || ''),
			channel: 'subscribe',
			sent: false,
			reason: res.reason,
			create_date: Date.now(),
		})
		return res
	}
}

module.exports = {
	notifyOrderAllocated,
	notifyOrderCreated,
}
