import * as uniIdPagesStore from '@/uni_modules/uni-id-pages/common/store'
export default {
    namespaced: true,
    state: {},
    mutations: {},
    actions: {
		getUserInfo ({commit}) {
			const db = uniCloud.database()
			return db
				.collection('uni-id-users')
				.where('_id==$cloudEnv_uid')
				.field('username,nickname,mobile,email,role,permission')
				.get()
				.then(({result}) => {
					const [userInfo] = result.data

					uniIdPagesStore.mutations.setUserInfo(userInfo, true)

					return Promise.resolve(userInfo)
				})
				.catch((e) => {
					/* 查询失败（token 过期/网络异常）不再静默抛未捕获异常：
					 * 打日志即可——登录态兜底由 App.vue 启动拦截和 uni-data-menu 的缓存+重试机制处理 */
					console.error('[getUserInfo] 查询用户信息失败：', e)
					return Promise.reject(e)
				})
		}
	}
}
