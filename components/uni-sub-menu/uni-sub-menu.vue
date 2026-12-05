<template>
	<view class="uni-sub-menu">
		<view class="uni-sub-menu__title"  :class="{'is-disabled':disabled}" :style="{paddingLeft:paddingLeft}" @click="select">
			<!-- 文字颜色默认走 CSS 的 $menu-text-color 系列变量，仅显式传入 textColor 时内联覆盖 -->
			<view class="uni-sub-menu__title-sub" :style="textColor && !disabled ? { color: textColor } : ''">
				<slot name="title"></slot>
			</view>
			<!-- uni-icons 的 color 是 JS 属性无法引用 scss 变量，取值与 $menu-brand-slogan-color 保持一致 -->
			<uni-icons class="uni-sub-menu__icon" :class="{transition:isOpen}" type="down" color="#8fa3c8" size="14"></uni-icons>
		</view>
		<view class="uni-sub-menu__content" :class="{'uni-sub-menu--close':!isOpen}" :style="backgroundColor ? { 'background-color': backgroundColor } : ''">
			<view id="content--hook">
				<slot></slot>
			</view>
		</view>
	</view>
</template>

<script>
	import rootParent from '../uni-nav-menu/mixins/rootParent.js'
	export default {
		name: 'uniSubMenu',
		mixins: [rootParent],
		props: {
			// 唯一标识
			index: {
				type: [String,Object],
				default(){
					return ''
				}
			},
			// TODO 自定义类名
			popperClass: {
				type: String,
				default: ''
			},
			// TODO 是否禁用
			disabled: {
				type: Boolean,
				default: false
			},
			// 展开菜单的背景色（默认走 CSS 的 $sub-menu-bg-color）
			backgroundColor: {
				type: String,
				default: ''
			},
		},
		data() {
			return {
				height: 0,
				oldheight: 0,
				isOpen: false,
				// 文字颜色统一由 uni.scss 的 $menu-text-color 系列变量经 CSS 控制，JS 默认值留空
				textColor: ''
			};
		},
		computed: {
			paddingLeft() {
				let subMenu = this.rootMenu && this.rootMenu.SubMenu && this.rootMenu.SubMenu.length || 0;
				return 20 + 20 * subMenu + 'px'
			}
		},
		created() {
			this.init()
		},
		destroyed() {
			// 销毁页面后，将当前页面实例从数据中删除
			if (this.$menuParent) {
				const menuIndex = this.$menuParent.subChildrens.findIndex(item => item === this)
				this.$menuParent.subChildrens.splice(menuIndex, 1)
			}
		},
		methods: {
			init() {
				// 所有父元素
				this.rootMenu = {
					NavMenu: [],
					SubMenu: []
				}
				this.childrens = []
				this.indexPath = []
				// 获取直系的所有父元素实例
				this.getParentAll('SubMenu', this)
				// 获取最外层父元素实例
				this.$menuParent = this.getParent('uniNavMenu', this)
				this.textColor = this.$menuParent.textColor
				// 直系父元素 SubMenu
				this.$subMenu = this.rootMenu.SubMenu

				// 将当前插入到menu数组中
				if(this.$menuParent){
					this.$menuParent.subChildrens.push(this)
				}
			},
			select() {
				if(this.disabled) return
				// 手动开关 sunMenu
				this.$menuParent.selectMenu(this)
			},
			open() {
				this.isOpen = true
			},
			close() {
				this.isOpen = false
			}
		}
	}
</script>

<style lang="scss">
	.uni-sub-menu {
		position: relative;
		/* background-color: #FFFFFF; */
	}

	.uni-sub-menu__title {
		display: flex;
		align-items: center;
		padding: 0 20px;
		padding-right: 10px;
		height: 56px;
		line-height: 56px;
		color: $menu-text-color;
		cursor: pointer;
	}

	.uni-sub-menu__title:hover {
		color: $menu-text-color-actived;
		outline: none;
		background-color: $menu-bg-color-hover;
	}

	.uni-sub-menu__title-sub {
		display: flex;
		align-items: center;
		flex: 1;
	}

	.uni-sub-menu--close {
		height: 0;
		/* transition: all 0.3s; */
	}

	.uni-sub-menu__content {
		overflow: hidden;
	}

	.uni-sub-menu__icon {
		max-height: auto;
		transition: all 0.2s;
	}

	.transition {
		transform: rotate(-180deg);
	}

	.is-disabled {
		color: $menu-text-color-disabled;
	}
	.uni-sub-menu__title.is-disabled:hover {
		background-color: inherit;
		color: $menu-text-color-disabled;
		cursor: not-allowed;
	}

</style>
