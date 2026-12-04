'use strict'

/* ════════════════════════════════════════════════════════════════
 * 统一鉴权与返回结构（公共模块，云对象共用）
 *
 *   返回结构：ok(data) → { code:0, message:'ok', data }
 *             fail(message, code=-1) → { code, message }
 *
 *   鉴权：getActor(ctx)  解析当前登录用户，返回 { uid, roles, user } 或 { fail }
 *         checkLogin(ctx)   仅要求已登录且账号启用
 *         checkAdmin(ctx, msg?)   仅 admin
 *         checkStaff(ctx, msg?)   仓管级：admin / warehouse
 *         checkEditor(ctx, msg?)  基础资料维护：admin / salesperson(sales)
 *       以上 checkXxx 成功返回 null，失败返回 { code, message }，调用方：
 *         const denied = await checkXxx(this); if (denied) return denied
 *
 *   角色工具：isStaff / isEditor / isSalesRole / actorName
 *
 * 口径与项目现有各云对象完全一致，仅做去重收敛，调用行为不变。
 * ════════════════════════════════════════════════════════════════ */

/* ── 统一返回结构 ── */
/* 登录状态失效专用错误码：前端仅凭它清理本地登录态（区别于普通业务失败 -1） */
const AUTH_EXPIRED_CODE = 30203
/* 服务端内部异常专用错误码：前端不得据此清登录态（如公共模块未部署、配置损坏） */
const SERVER_ERROR_CODE = 500

function ok(data) {
	return { code: 0, message: 'ok', data }
}
function fail(message, code = -1) {
	return { code, message }
}

/* ── 角色判定 ── */
/* 仓管级：管理员 / 仓管 */
const isStaff = (roles) => roles.includes('admin') || roles.includes('warehouse')
/* 基础资料维护：管理员 / 营业员（历史 sales 归入营业员） */
const isEditor = (roles) => roles.includes('admin') || roles.includes('salesperson') || roles.includes('sales')
/* 普通用户角色（非仓管级，如营业员） */
const isSalesRole = (roles) => !isStaff(roles)

/* 操作人姓名快照（uni-id 优先 nickname，其次 username） */
function actorName(user) {
	return String((user && (user.nickname || user.username)) || '').trim()
}

/* ── 实例级用户缓存（60s）──
 * 云函数实例常驻期间复用「uid → 用户/角色」，免去每次请求一次 uni-id-users 查询。
 * 取舍：改角色/停用账号后最多 60s 才生效；跨实例无法主动失效，故 TTL 取短。
 * 只缓存成功结果，各类失败路径一律不进缓存。 */
const ACTOR_CACHE_TTL = 60 * 1000
const ACTOR_CACHE_MAX = 200
const actorCache = new Map()

/* ── 核心：已解析 token → 用户与角色 ──
 * 角色只读自 uni-id-users.role，绝不做自动提权——
 * 历史版本曾内置「系统内无 admin 时把当前用户提升为 admin」的冷启动兼容，
 * 实为权限提升后门（管理员被误删/停用后，任意登录用户可自动获得管理员），已移除。
 * 初始管理员请通过 user-manage 管理接口或数据库控制台设置 */
async function actorFromToken(token) {
	const uid = token && token.uid
	if (!uid) return { fail: fail('未登录') }
	const hit = actorCache.get(uid)
	if (hit && Date.now() - hit.at < ACTOR_CACHE_TTL) return hit.value
	const db = uniCloud.database()
	const users = db.collection('uni-id-users')
	const res = await users.where({ _id: uid }).limit(1).get()
	if (!res.data.length) return { fail: fail('用户不存在') }
	const user = res.data[0]
	if (user.status === 1) return { fail: fail('账号已停用') }
	const roles = Array.isArray(user.role) ? user.role : user.role ? [user.role] : []
	const value = { uid, roles, user }
	/* 简单容量上限：超限时淘汰最早写入的一条，避免长期实例内存无界增长 */
	if (actorCache.size >= ACTOR_CACHE_MAX) {
		const oldest = actorCache.keys().next().value
		if (oldest) actorCache.delete(oldest)
	}
	actorCache.set(uid, { at: Date.now(), value })
	return value
}

/* 云对象入口：ctx 为云对象 this（含 getClientInfo / getUniIdToken） */
async function getActor(ctx) {
	/* 未带凭证：直接按「未登录」返回，不必进 checkToken */
	const rawToken = ctx.getUniIdToken()
	if (!rawToken) return { fail: fail('未登录', AUTH_EXPIRED_CODE) }
	const UniID = require('uni-id-common')
	const uniID = UniID.createInstance({ clientInfo: ctx.getClientInfo() })
	let token = null
	try {
		token = await uniID.checkToken(rawToken)
	} catch (e) {
		/* 只有「凭证类」错误才判定为登录失效：token 过期 / 验签失败 / 参数缺失。
		 * 公共模块未部署、配置损坏、内部异常等一律返回 500，绝不冒充登录过期——
		 * 否则一次部署失误就会被前端全局兜底当成过期，把所有在线用户踢下线 */
		const code = String((e && (e.errCode != null ? e.errCode : e.code)) || '')
		const authFail =
			code === '30202' ||
			code === '30203' ||
			/uni-id-(token-expired|check-token-failed|param-required)/.test(code)
		return {
			fail: authFail
				? fail('未登录或登录已过期', AUTH_EXPIRED_CODE)
				: fail('服务异常，请稍后重试', SERVER_ERROR_CODE),
		}
	}
	return actorFromToken(token)
}

/* ── 常用校验：成功返回 null，失败返回 { code, message } ── */

/* 仅登录（不自动提权，用于全员可读的查询） */
async function checkLogin(ctx) {
	const actor = await getActor(ctx, false)
	if (actor.fail) return actor.fail
	return null
}

/* 仅管理员 */
async function checkAdmin(ctx, message = '仅管理员可执行该操作') {
	const actor = await getActor(ctx)
	if (actor.fail) return actor.fail
	if (actor.roles.includes('admin')) return null
	return fail(message)
}

/* 仓管级（管理员 / 仓管） */
async function checkStaff(ctx, message = '无仓管权限') {
	const actor = await getActor(ctx)
	if (actor.fail) return actor.fail
	if (isStaff(actor.roles)) return null
	return fail(message)
}

/* 基础资料维护（管理员 / 营业员） */
async function checkEditor(ctx, message = '仅管理员和营业员可维护，仓管为只读') {
	const actor = await getActor(ctx)
	if (actor.fail) return actor.fail
	if (isEditor(actor.roles)) return null
	return fail(message)
}

module.exports = {
	ok,
	fail,
	AUTH_EXPIRED_CODE,
	SERVER_ERROR_CODE,
	getActor,
	checkLogin,
	checkAdmin,
	checkStaff,
	checkEditor,
	isStaff,
	isEditor,
	isSalesRole,
	actorName,
}
