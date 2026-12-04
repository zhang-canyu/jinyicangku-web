'use strict'

/* 登录校验（全员可读）：库存数据仅对已登录且账号启用的用户开放 */
const { checkLogin, ok, fail } = require('auth-common')
const { fetchAll } = require('db-common')

/* 惰性获取集合引用 */
let _fabric = null
let _color = null
let _roll = null
let _zone = null
let _loc = null
function colFabric() {
	if (!_fabric) _fabric = uniCloud.database().collection('fabric')
	return _fabric
}
function colColor() {
	if (!_color) _color = uniCloud.database().collection('fabric_color')
	return _color
}
function colRoll() {
	if (!_roll) _roll = uniCloud.database().collection('stock_roll')
	return _roll
}
function colZone() {
	if (!_zone) _zone = uniCloud.database().collection('location_zone')
	return _zone
}
function colLoc() {
	if (!_loc) _loc = uniCloud.database().collection('location')
	return _loc
}

/* 库位补全区位：已带区号（如 A5-10）原样返回；无区号（如 5-10）按库位字典补成 A5-10 */
function withZone(code, zoneByCode) {
	if (/^[A-Za-z]/.test(code)) return code
	const zone = zoneByCode[code]
	return zone ? `${zone}${code}` : code
}

/* ── 在库细码查询实例缓存（30s）──
 * 出库登记页每选一次「品名+颜色」就拉一次全量在库卷（分页 fetchAll），
 * 同一组合 30s 内复用；配货/取消后会改库存，故 TTL 取短（比统计类更保守） */
const ROLLS_TTL = 30 * 1000
const _rollsCache = new Map()
const ROLLS_CACHE_MAX = 200

/* 查询所有被开剪（打样取样 / 大货配货开剪）过的细码卷 id 集合
 * （order_item.sample_cuts.roll_id 与 order_item.cuts.roll_id）
 * 分页拉取避免默认单次 100 条上限导致标记不全。
 * 模块级缓存：list()/getStockRolls() 每次调用都全表分页扫 order_item，成本高且
 * cut 标记仅影响展示——warm 实例内 60 秒复用，开剪落库后最迟 1 分钟可见；
 * 冷启动自然重建，无需失效钩子（若有强制刷新诉求再给调用方加 force 参数） */
let _cutIdsCache = null
let _cutIdsAt = 0
const CUT_IDS_TTL = 60 * 1000

async function fetchCutRollIds() {
	if (_cutIdsCache && Date.now() - _cutIdsAt < CUT_IDS_TTL) return _cutIdsCache
	const db = uniCloud.database()
	const cmd = db.command
	const ids = new Set()
	let offset = 0
	const pageSize = 500
	for (;;) {
		const res = await db
			.collection('order_item')
			.where(cmd.or([{ sample_cuts: cmd.exists(true) }, { cuts: cmd.exists(true) }]))
			.field({ sample_cuts: true, cuts: true })
			.skip(offset)
			.limit(pageSize)
			.get()
		res.data.forEach((it) => {
			;(it.sample_cuts || []).forEach((c) => {
				if (c && c.roll_id) ids.add(String(c.roll_id))
			})
			;(it.cuts || []).forEach((c) => {
				if (c && c.roll_id) ids.add(String(c.roll_id))
			})
		})
		if (res.data.length < pageSize) break
		offset += pageSize
	}
	_cutIdsCache = ids
	_cutIdsAt = Date.now()
	return ids
}

/* 分页拉全走 db-common 统一实现（fetchAll） */

/* 细码按批号 → 库位 分组，返回 BatchEntry[]（库位自动补全区位） */
function groupRolls(rolls, zoneByCode, cutIds) {
	const batchMap = {}
	rolls.forEach((r) => {
		const bn = r.batch_no || '未知批号'
		if (!batchMap[bn]) batchMap[bn] = {}
		const raw = (r.location || '').trim() || '未上架'
		const loc = raw === '未上架' ? raw : withZone(raw, zoneByCode)
		if (!batchMap[bn][loc]) batchMap[bn][loc] = []
		batchMap[bn][loc].push({ id: r._id, length: r.length, cut: !!(cutIds && cutIds.has(r._id)) })
	})
	return Object.keys(batchMap)
		.sort()
		.map((bn) => ({
			batchNo: bn,
			locations: Object.keys(batchMap[bn])
				.sort()
				.map((loc) => ({ locationCode: loc, rolls: batchMap[bn][loc] })),
		}))
}

module.exports = {
	/* ── 接口：库存总览（品名 → 颜色 → 批号 → 库位 → 细码 树） ── */
	async list() {
		const denied = await checkLogin(this)
		if (denied) return denied
		/* 阶段1（四路并行，互不依赖）：
		 * 库位/区位字典、品名、开剪卷 id（扫 order_item，最慢的一步提前并行，
		 * 总耗时从「6 步串行相加」降为「max(阶段1) + max(阶段2)」） */
		const [zoneRows, locRows, fabrics, cutIds] = await Promise.all([
			fetchAll(colZone(), {}, ['_id', 'name'], [['sort', 'asc'], ['_id', 'asc']]),
			fetchAll(colLoc(), {}, ['code', 'zone_id'], [['_id', 'asc']]),
			fetchAll(colFabric(), {}, ['name', 'color_ids'], [['sort', 'asc'], ['_id', 'asc']]),
			fetchCutRollIds(),
		])
		// 库位字典：code → 区名（去掉「区」后缀），用于给库存中无区号的库位补全区位
		const zoneNameById = {}
		zoneRows.forEach((z) => {
			zoneNameById[z._id] = (z.name || '').replace(/区$/, '')
		})
		const zoneByCode = {}
		locRows.forEach((l) => {
			const code = (l.code || '').trim()
			const zone = zoneNameById[l.zone_id] || ''
			if (code && zone) zoneByCode[code] = zone
		})
		if (!fabrics.length) return ok({ list: [] })
		const cmd = uniCloud.database().command
		const colorIds = [...new Set(fabrics.reduce((s, f) => s.concat(f.color_ids || []), []))]
		/* 阶段2（两路并行，均只依赖 fabrics 的 color_ids）：
		 * 色卡名称 + 在库卷 */
		const [colors, rolls] = await Promise.all([
			colorIds.length
				? fetchAll(colColor(), { _id: cmd.in(colorIds) }, ['_id', 'name'], [['_id', 'asc']])
				: Promise.resolve([]),
			fetchAll(
				colRoll(),
				{ color_id: cmd.in(colorIds), status: '在库' },
				['_id', 'fabric_id', 'color_id', 'length', 'location', 'batch_no']
			),
		])
		const colorById = {}
		colors.forEach((c) => { colorById[c._id] = c })

		/* 颜色为全局共享：同一颜色可同时挂在多个品名下，
		 * 卷必须按 品名+颜色 双维度归组，否则同色卷会在每个引用它的品名下重复展示 */
		const rollByFabColor = {}
		rolls.forEach((r) => {
			const key = `${r.fabric_id || ''}::${r.color_id}`
			;(rollByFabColor[key] = rollByFabColor[key] || []).push(r)
		})

		const list = fabrics.map((f) => ({
			name: f.name,
			colors: (f.color_ids || []).map((id) => colorById[id]).filter(Boolean).map((c) => ({
				color: c.name,
				batches: groupRolls(rollByFabColor[`${f._id}::${c._id}`] || [], zoneByCode, cutIds),
			})),
		}))
		return ok({ list })
	},

	/* ── 接口：按品名+颜色查在库库存细码（出库登记用；同样要求登录，
	 *    历史版本为省一次 user 查询而免登录，现统一收敛） ── */
	async getStockRolls(params) {
		const denied = await checkLogin(this)
		if (denied) return denied
		const { name = '', color = '' } = params || {}
		const n = String(name).trim()
		const c = String(color).trim()
		if (!n || !c) return ok({ list: [] })
		/* 同「品名+颜色」30s 内复用，避免连续选行/回退重进时重复全量拉卷 */
		const cacheKey = `${n}\u0001${c}`
		const hit = _rollsCache.get(cacheKey)
		if (hit && Date.now() - hit.at < ROLLS_TTL) return ok(hit.data)
		const fabRes = await colFabric().where({ name: n }).limit(1).get()
		if (!fabRes.data.length) return ok({ list: [] })
		const colorIds = fabRes.data[0].color_ids || []
		if (!colorIds.length) return ok({ list: [] })
		const colorRes = await colColor().where({ _id: uniCloud.database().command.in(colorIds), name: c }).limit(1).get()
		if (!colorRes.data.length) return ok({ list: [] })
		// 同色可挂多个品名：必须同时限定 fabric_id，避免列出其他品名下的同色卷
		const rolls = await fetchAll(
			colRoll(),
			{ fabric_id: fabRes.data[0]._id, color_id: colorRes.data[0]._id, status: '在库' },
			['_id', 'length', 'location', 'batch_no'],
			[['location', 'asc'], ['_id', 'asc']]
		)
		const cutIds = await fetchCutRollIds()
		const data = {
			list: rolls.map((r) => ({
				id: r._id,
				length: Number(r.length),
				location: (r.location || '').trim() || '未上架',
				batchNo: r.batch_no || '',
				cut: cutIds.has(r._id),
			})),
		}
		if (_rollsCache.size >= ROLLS_CACHE_MAX) {
			const oldest = _rollsCache.keys().next().value
			if (oldest) _rollsCache.delete(oldest)
		}
		_rollsCache.set(cacheKey, { at: Date.now(), data })
		return ok(data)
	},
}
