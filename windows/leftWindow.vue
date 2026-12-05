<template>
	<scroll-view class="sidebar" scroll-y="true">
		<!-- 侧栏品牌区：Logo + 应用名 + 副标题（对应设计稿深蓝侧栏顶部） -->
		<view class="sidebar-brand">
			<image class="sidebar-logo" src="/static/logo.png" mode="aspectFit"></image>
			<view class="sidebar-brand-text">
				<text class="sidebar-app-name">{{ appName }}</text>
				<text class="sidebar-app-slogan">高效管理 · 精准库存</text>
			</view>
		</view>
		<!-- unique-opened：手风琴模式，展开某个子菜单时自动收拢其他已展开的子菜单 -->
		<!-- v-if 登录态守卫：未登录时不渲染菜单组件，避免 clientDB 以匿名身份首查被拒导致菜单空白 -->
		<uni-data-menu v-if="userInfo && userInfo._id" ref="menu" :value="currentMenu" :staticMenu="staticMenu"
			collection="opendb-admin-menus" :unique-opened="true" :page-size="500" :field="field"
			where="enable==true" orderby="sort asc" @select="select">
		</uni-data-menu>
	</scroll-view>
</template>

<script>
	import {
		mapState,
		mapActions
	} from 'vuex'
	import config from '@/admin.config.js'
	export default {
		data() {
			return {
				...config.sideBar,
				field: 'url as value, name as text, menu_id, parent_id, sort, icon, permission',
				currentMenu: '/'
			}
		},
		computed: {
			...mapState('app', ['inited', 'navMenu', 'active', 'appName']),
			userInfo () {
				return this.$uniIdPagesStore.store.userInfo
			}
		},

		watch: {
			// #ifdef H5
			$route: {
				immediate: true,
				handler(newRoute, oldRoute) {
					const path = newRoute.fullPath
					if (path) {
						this.currentMenu = this.splitFullPath(path)
					}
				}
			},
			// #endif
			userInfo: {
				handler(newVal, oldVal) {
					if (newVal && newVal._id) {
						// 当用户信息发生变化后（登录成功/用户信息更新），重新加载左侧菜单
						this.reloadMenu()
					}
				}
			}
		},
		mounted() {
			/* H5 首查补位（修复「每次打开页面菜单空白、要手动刷新才显示」）：
			 * 1. uni-data-menu 的 created 里 H5 分支不发起首查（#ifndef H5）；
			 * 2. userInfo 从 storage 同步读取，挂载时就已是最终值 → watch 永不触发；
			 * 两者叠加导致 H5 下没有任何云端首查——首开无缓存则空白，有缓存则不刷新。
			 * 挂载后主动查一次；未登录时 $refs.menu 不存在则跳过（登录成功由 watch 触发）。
			 * 查询失败由组件内延迟重试兜底，菜单渲染另有本地缓存兜底。 */
			this.$nextTick(() => {
				this.reloadMenu()
			})
		},
		methods: {
			...mapActions({
				setRoutes: 'app/setRoutes'
			}),
			/* 安全触发菜单组件重新加载：未登录时组件未渲染（v-if），$refs.menu 不存在则跳过 */
			reloadMenu() {
				this.$nextTick(() => {
					if (this.$refs.menu) {
						this.$refs.menu.load()
					}
				})
			},
			select(e, routes) {
				let url = e.value
				if (!url) {
					url = this.active
				}
				this.clickMenuItem(url)
				this.setRoutes(routes)
				// #ifdef H5
				// #ifdef VUE3
				uni.hideLeftWindow()
				// #endif
				// #endif
			},
			clickMenuItem(url) {
				// #ifdef H5
				if (url.indexOf('http') === 0) {
					return window.open(url)
				}
				// #endif

				// url 开头可用有 / ，也可没有
				if (url[0] !== '/' && url.indexOf('http') !== 0) {
					url = '/' + url
				}
				// #ifndef H5
				if (url === "/") {
					url = config.index.url;
				}
				// #endif
				// TODO 后续要调整
				uni.redirectTo({
					url: url,
					fail: () => {
						uni.showModal({
							title: '提示',
							content: '页面 ' + url + ' 跳转失败',
							showCancel: false
						})
					}
				})
			},
			splitFullPath(path) {
				if (!path) {
					path = '/'
				}
				return path.split('?')[0]
			},
		}
	}
</script>

<style lang="scss">
	.sidebar {
		position: fixed;
		/* 左右上下结构：侧栏通顶占满全高（顶部为品牌区），fixed 相对视口定位 */
		top: 0;
		width: 240px;
		height: 100vh;
		box-sizing: border-box;
		border-right: 1px solid $left-window-border-color;
		background-color: $left-window-bg-color;
		padding-bottom: 10px;
	}

	/* 侧栏品牌区（颜色由 uni.scss 的 $menu-brand-* 变量统一控制） */
	.sidebar-brand {
		display: flex;
		align-items: center;
		padding: 16px 14px 10px;
	}

	.sidebar-logo {
		width: 38px;
		height: 38px;
		flex-shrink: 0;
		border-radius: 8px;
		padding: 5px;
		box-sizing: border-box;
		background-color: $menu-brand-logo-bg;
	}

	.sidebar-brand-text {
		display: flex;
		flex-direction: column;
		margin-left: 10px;
		overflow: hidden;
	}

	.sidebar-app-name {
		color: $menu-brand-name-color;
		font-size: 15px;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.sidebar-app-slogan {
		color: $menu-brand-slogan-color;
		font-size: 11px;
		margin-top: 3px;
		white-space: nowrap;
	}

	/* #ifdef H5 */
	.sidebar ::-webkit-scrollbar {
		display: none;
		// scrollbar-width: thin;
	}
	/* #endif */

	.title {
		margin-left: 5px;
	}
</style>
