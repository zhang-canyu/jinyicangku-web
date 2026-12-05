<template>
	<view class="page">
		<view class="page-container">
			<!-- 筛选条：预警级别 / 需求稳定性 / 品名搜索 + 右侧汇总徽章 -->
			<view class="uni-stat--x p-m filter-bar">
				<view class="filter-item">
					<text class="filter-label">预警级别</text>
					<uni-data-select class="filter-select" v-model="filterLevel" :localdata="levelOptions"
						:clear="true" placeholder="全部" />
				</view>
				<view class="filter-item">
					<text class="filter-label">需求稳定性</text>
					<uni-data-select class="filter-select" v-model="filterStability" :localdata="stabilityOptions"
						:clear="true" placeholder="全部" />
				</view>
				<view class="filter-item filter-grow">
					<text class="filter-label">品名搜索</text>
					<input class="filter-input" v-model="keyword" placeholder="输入品名 / 颜色关键字" />
				</view>
				<view class="filter-item">
					<button class="filter-reset" @click="resetFilter">重置</button>
				</view>
				<!-- 右侧汇总徽章：随筛选实时联动 -->
				<view class="head-chips">
					<text class="chip chip-out">缺货 {{ summary.out }}</text>
					<text class="chip chip-warn">需补货 {{ summary.warn }}</text>
					<text class="chip chip-low">偏低 {{ summary.low }}</text>
					<text class="chip chip-all">共 {{ filteredList.length }} 项</text>
				</view>
			</view>

			<!-- 14 列主表 + 操作列（当前为演示数据，后端 lowStockList 就绪后替换 list 赋值即可） -->
			<view class="uni-stat--x p-m table-card">
				<view v-if="filteredList.length" class="rp-table">
					<view class="rp-row rp-head">
						<text class="rp-name">品名 / 颜色</text>
						<text class="rp-num">当前库存</text>
						<text class="rp-num">锁定量</text>
						<text class="rp-num">在途数量</text>
						<text class="rp-num">出货速度</text>
						<text class="rp-num">环比变化</text>
						<text class="rp-num">可用天数</text>
						<text class="rp-num">交期</text>
						<text class="rp-num">补货点</text>
						<text class="rp-num">建议补货量</text>
						<text class="rp-badge-col">预警级别</text>
						<text class="rp-num">动销客户数</text>
						<text class="rp-num">Top1客户占比</text>
						<text class="rp-badge-col">需求稳定性</text>
						<text class="rp-op">操作</text>
					</view>
					<view v-for="(d, i) in filteredList" :key="i" class="rp-row">
						<text class="rp-name">{{ d.fabric }} · {{ d.color }}</text>
						<text class="rp-num" :class="{ 'rp-danger': d.stock <= 0 }">{{ d.stock }}</text>
						<text class="rp-num">{{ d.locked }}</text>
						<text class="rp-num">{{ d.transit }}</text>
						<text class="rp-num">{{ d.speed }}/天</text>
						<text class="rp-num" :class="d.trend >= 0 ? 'rp-up' : 'rp-down'">
							{{ d.trend >= 0 ? '↑' : '↓' }}{{ Math.abs(d.trend) }}%
						</text>
						<text class="rp-num" :class="{ 'rp-danger': d.days <= 3 }">
							{{ d.days <= 0 ? '已缺' : d.days + ' 天' }}
						</text>
						<text class="rp-num">{{ d.leadTime }} 天</text>
						<text class="rp-num">{{ d.reorderPoint }}</text>
						<text class="rp-num rp-suggest">{{ d.suggest > 0 ? d.suggest : '—' }}</text>
						<text class="rp-badge-col">
							<text class="rp-badge" :class="d.level">{{ levelText[d.level] || d.level }}</text>
						</text>
						<text class="rp-num">{{ d.customers }}</text>
						<text class="rp-num">{{ d.topCust }}%</text>
						<text class="rp-badge-col">
							<text class="rp-st" :class="'st-' + d.stability">{{ stabilityText[d.stability] || d.stability }}</text>
						</text>
						<text class="rp-op">
							<text class="op-btn" @click="goToInbound(d)">去入库</text>
						</text>
					</view>
				</view>
				<text v-else class="empty-tip">没有符合筛选条件的补货提醒</text>
			</view>
		</view>
	</view>
</template>

<script>
	/* 补货提醒独立页面（操作台）：
	 * 全宽 14 列 + 操作列，替代首页半宽卡（首页保留 Top 3 精简雷达跳转到本页）
	 * 数据当前为前端演示数据：后端 lowStockList 云对象就绪后，在 load() 中整体替换 this.list */
	export default {
		data() {
			return {
				/* 筛选条件 */
				filterLevel: '',
				filterStability: '',
				keyword: '',
				levelOptions: [{
						value: 'out',
						text: '缺货'
					},
					{
						value: 'warn',
						text: '需补货'
					},
					{
						value: 'low',
						text: '偏低'
					}
				],
				stabilityOptions: [{
						value: 'stable',
						text: '稳定'
					},
					{
						value: 'swing',
						text: '波动'
					},
					{
						value: 'rare',
						text: '偶发'
					}
				],
				levelText: { out: '缺货', warn: '需补货', low: '偏低' },
				stabilityText: { stable: '稳定', swing: '波动', rare: '偶发' },
				/* 字段说明：
				 * locked 锁定量（已分配未出库）/ transit 在途数量 / speed 出货速度（近 7 天日均）
				 * trend 环比变化%（本周 vs 上周速度）/ days 预计可用天数（净可用 ÷ 日均，≤0 表示已缺）
				 * leadTime 供应商交期（天）/ reorderPoint 补货点（= 速度×交期 + 安全库存）
				 * customers 动销客户数 / topCust Top1 客户占比% / stability 需求稳定性 */
				list: [
					{ fabric: '全棉四面弹', color: '藏青', stock: 0, locked: 5, transit: 20, speed: 2.4, trend: 35, days: 0, leadTime: 7, reorderPoint: 15, suggest: 30, level: 'out', customers: 6, topCust: 38, stability: 'stable' },
					{ fabric: '莫代尔针织', color: '黑', stock: 2, locked: 4, transit: 30, speed: 3.0, trend: 50, days: 0, leadTime: 8, reorderPoint: 18, suggest: 20, level: 'out', customers: 8, topCust: 28, stability: 'stable' },
					{ fabric: '雪纺印花', color: '米白', stock: 3, locked: 2, transit: 0, speed: 2.0, trend: -20, days: 0.5, leadTime: 10, reorderPoint: 12, suggest: 24, level: 'out', customers: 4, topCust: 45, stability: 'swing' },
					{ fabric: '涤纶梭织', color: '大红', stock: 8, locked: 0, transit: 10, speed: 1.6, trend: 12, days: 5, leadTime: 5, reorderPoint: 10, suggest: 16, level: 'warn', customers: 5, topCust: 30, stability: 'stable' },
					{ fabric: '醋酸缎', color: '雾灰', stock: 6, locked: 1, transit: 0, speed: 1.0, trend: -10, days: 5, leadTime: 12, reorderPoint: 9, suggest: 10, level: 'low', customers: 4, topCust: 33, stability: 'swing' },
					{ fabric: '牛仔布', color: '深蓝', stock: 11, locked: 3, transit: 0, speed: 1.2, trend: 8, days: 6.7, leadTime: 6, reorderPoint: 8, suggest: 12, level: 'low', customers: 7, topCust: 22, stability: 'stable' },
					{ fabric: '天丝麻', color: '本白', stock: 7, locked: 0, transit: 0, speed: 0.6, trend: -5, days: 11.7, leadTime: 14, reorderPoint: 5, suggest: 0, level: 'low', customers: 2, topCust: 70, stability: 'rare' },
					{ fabric: '真丝缎', color: '香槟', stock: 14, locked: 0, transit: 0, speed: 0.8, trend: -45, days: 17.5, leadTime: 15, reorderPoint: 6, suggest: 0, level: 'low', customers: 3, topCust: 60, stability: 'rare' },
				]
			}
		},
		computed: {
			/* 汇总：各预警级别数量 */
			summary() {
				const s = { out: 0, warn: 0, low: 0 }
				this.list.forEach((d) => { s[d.level] = (s[d.level] || 0) + 1 })
				return s
			},
			/* 筛选 + 排序：可用天数升序（最紧急最前，已缺 days=0 自然置顶） */
			filteredList() {
				const kw = this.keyword.trim().toLowerCase()
				return this.list
					.filter((d) => !this.filterLevel || d.level === this.filterLevel)
					.filter((d) => !this.filterStability || d.stability === this.filterStability)
					.filter((d) => !kw || (d.fabric + d.color).toLowerCase().includes(kw))
					.slice()
					.sort((a, b) => a.days - b.days)
			}
		},
		methods: {
			/* 重置筛选 */
			resetFilter() {
				this.filterLevel = ''
				this.filterStability = ''
				this.keyword = ''
			},
			/* 去入库：跳入库订单页（带品名参数预填搜索）；入库订单页是入库业务的操作台 */
			goToInbound(d) {
				uni.navigateTo({
					url: '/pages/inbound/list?keyword=' + encodeURIComponent(d.fabric)
				})
			}
		}
	}
</script>

<style lang="scss" scoped>
	/* ========== 补货提醒页（全宽操作台风格） ========== */
	.page-container {
		padding: 16px;
	}

	/* 页头卡：标题 + 汇总徽章 */
	.head-chips {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-left: auto;
		flex-shrink: 0;
	}
	.chip {
		padding: 4px 12px;
		border-radius: 12px;
		font-size: 12px;
		font-weight: 600;
	}
	.chip-out { background: #fef0f0; color: #f56c6c; }
	.chip-warn { background: #fdf6ec; color: #e6a23c; }
	.chip-low { background: #fdf6ec; color: #b88230; }
	.chip-all { background: #ecf5ff; color: #2979ff; }

	/* 筛选条 */
	.filter-bar {
		display: flex;
		align-items: center;
		gap: 20px;
		margin-bottom: 16px;
	}
	.filter-item {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.filter-grow {
		flex: 1;
		max-width: 320px;
	}
	.filter-label {
		font-size: 13px;
		color: #4e5969;
		flex-shrink: 0;
	}
	.filter-select {
		width: 140px;
	}
	.filter-input {
		flex: 1;
		height: 32px;
		padding: 0 10px;
		border: 1px solid #e5e6eb;
		border-radius: 4px;
		font-size: 13px;
		color: #1d2129;
	}
	.filter-reset {
		height: 32px;
		line-height: 30px;
		padding: 0 16px;
		font-size: 13px;
		color: #4e5969;
		background: #f5f7fa;
		border-radius: 4px;
	}

	/* ========== 15 列表格（14 数据列 + 操作列） ========== */
	.table-card {
		overflow-x: auto;
	}
	.rp-table {
		min-width: 1400px;
	}
	.rp-row {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 10px 16px;
		font-size: 13px;
		color: #1d2129;
		border-bottom: 1px solid #f2f3f5;
	}
	.rp-row:nth-child(odd) {
		background: #fafbfc;
	}
	.rp-head {
		background: #f5f7fa;
		border-radius: 6px;
		border-bottom: none;
		font-size: 12px;
		color: #86909c;
	}
	.rp-name {
		flex: 1;
		min-width: 150px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.rp-num {
		width: 84px;
		flex-shrink: 0;
		text-align: right;
		color: #606266;
		font-variant-numeric: tabular-nums;
	}
	.rp-badge-col {
		width: 88px;
		flex-shrink: 0;
		display: flex;
		justify-content: center;
	}
	.rp-badge {
		padding: 2px 8px;
		border-radius: 10px;
		font-size: 11px;
		color: #fff;
	}
	.rp-badge.out { background: #f56c6c; }
	.rp-badge.warn { background: #e6a23c; }
	.rp-badge.low { background: #f7ba2a; }
	/* 需求稳定性：浅底文字徽章 */
	.rp-st {
		padding: 2px 8px;
		border-radius: 10px;
		font-size: 11px;
	}
	.rp-st.st-stable { background: #e8f7e8; color: #529b2e; }
	.rp-st.st-swing { background: #fdf0e0; color: #b88230; }
	.rp-st.st-rare { background: #f2f3f5; color: #86909c; }
	/* 强调列 */
	.rp-suggest { color: #2979ff; font-weight: 600; }
	.rp-up { color: #529b2e; font-weight: 600; }
	.rp-down { color: #f56c6c; font-weight: 600; }
	.rp-danger { color: #f56c6c !important; font-weight: 600; }
	/* 操作列 */
	.rp-op {
		width: 72px;
		flex-shrink: 0;
		display: flex;
		justify-content: center;
	}
	.op-btn {
		padding: 3px 10px;
		border: 1px solid #2979ff;
		border-radius: 4px;
		font-size: 12px;
		color: #2979ff;
	}
	.empty-tip {
		display: block;
		padding: 40px 0;
		text-align: center;
		font-size: 13px;
		color: #86909c;
	}
</style>
