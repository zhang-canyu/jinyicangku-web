'use strict'

/**
 * db-common：分页拉取集合全量记录的统一实现
 *
 * 背景：云函数端单次 get 默认只返回 100 条（阿里云单批上限 500），
 * 品名/库存卷/库位等数据量增长超过单批上限后，不分页会**静默截断**——
 * 统计少算、列表缺行，且不报错、难以察觉。
 *
 * 本模块是唯一实现（原先分散在 card/inventory/stocktake/dict 四处拷贝，
 * 页大小 200/500 不一的口径漂移由此消除）；新增分页拉全需求一律 require 本模块。
 */

/**
 * 分页拉取集合下全部匹配记录
 * @param {object} col 集合引用（db.collection(...)）
 * @param {object|null} where 查询条件；null/undefined = 全量
 * @param {string[]} fields 返回字段名数组（投影）；空数组 = 全字段
 * @param {Array<[string, string]>} orders 排序 [['key','dir']]；
 *   跨页分页必须给定稳定排序（如 [['_id','asc']]）防止漏重
 * @param {number} pageSize 每页条数（默认 500，阿里云单批上限）
 * @returns {Promise<object[]>}
 */
async function fetchAll(col, where = null, fields = [], orders = [], pageSize = 500) {
	const out = []
	const proj = fields.length ? fields.reduce((m, f) => ((m[f] = true), m), {}) : null
	for (let offset = 0; ; offset += pageSize) {
		let q = col
		if (where) q = q.where(where)
		orders.forEach(([key, dir]) => {
			q = q.orderBy(key, dir)
		})
		if (proj) q = q.field(proj)
		const res = await q.skip(offset).limit(pageSize).get()
		out.push(...res.data)
		if (res.data.length < pageSize) break
	}
	return out
}

module.exports = { fetchAll }
