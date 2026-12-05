<template>
	<view class="page">
		<view class="page-container">
			<!-- 筛选卡：单行——日期 chips 靠左，状态/搜索/重置靠右（与出库订单页同布局） -->
			<view class="uni-stat--x p-m filter-bar">
				<view class="filter-item">
					<text class="filter-label">日期</text>
					<view class="chip-group">
						<view v-for="(d, i) in dateQuickOptions" :key="'d' + i" class="chip"
							:class="{ active: datePresetIndex === i }" @tap="pickDatePreset(i)">{{ d }}</view>
					</view>
				</view>
				<!-- 右侧组：状态 + 搜索 + 重置（窄屏放不下时自动换行） -->
				<view class="filter-right">
					<view class="filter-item">
						<text class="filter-label">状态</text>
						<uni-data-select class="filter-select" v-model="statusIndex" :localdata="statusSelectOptions"
							placeholder="全部" :clear="false" @change="onStatusChange" />
					</view>
					<view class="filter-item filter-grow">
						<text class="filter-label">搜索</text>
						<input class="filter-input" type="text" v-model="keyword" @confirm="onSearch"
							placeholder="单号 / 品名 / 颜色" />
					</view>
					<view class="filter-item">
						<view class="filter-reset" @click="resetFilter">重置</view>
					</view>
				</view>
			</view>

			<!-- 7 列主表（与出库订单页同款自绘表，inbound-manage 云对象服务端筛选+分页） -->
			<view class="uni-stat--x p-m table-card">
				<view v-if="list.length" class="od-table">
					<view class="od-row od-head">
						<text class="od-no">单号</text>
						<text class="od-fabric">品名 / 颜色</text>
						<text class="od-badge-col">状态</text>
						<text class="od-num">条数 / 米数</text>
						<text class="od-op">操作员</text>
						<text class="od-date">日期</text>
						<text class="od-act">操作</text>
					</view>
					<view v-for="o in list" :key="o.id" class="od-row">
						<text class="od-no">{{ o.no || '—' }}</text>
						<text class="od-fabric od-link" @click="openDetail(o)">
							{{ o.fabric }} · {{ o.color }}
							<text v-if="o.items && o.items.length > 1" class="more-count">共 {{ o.items.length }} 项</text>
						</text>
						<text class="od-badge-col">
							<text class="od-status" :class="'st-' + o.statusKey">{{ o.status }}</text>
						</text>
						<text class="od-num">{{ amountText(o) }}</text>
						<text class="od-op">{{ o.operator || '—' }}</text>
						<text class="od-date">
							<text>{{ o.date || '—' }}</text>
							<text v-if="o.time" class="od-time">{{ o.time }}</text>
						</text>
						<text class="od-act">
							<view class="op-cell">
								<text class="op-btn" @click="openDetail(o)">详情</text>
								<text v-if="o.statusKey === 'pending'" class="op-btn op-btn-warn"
									@click="confirmInbound(o)">确认收货</text>
							</view>
						</text>
					</view>
				</view>
				<view v-else class="table-empty">
					<text>{{ loading ? '加载中…' : (emptyText || '暂无入库订单') }}</text>
				</view>
			</view>

			<view class="uni-pagination-box" v-if="pagination.total > pagination.size">
				<uni-pagination show-icon show-page-size :page-size="pagination.size"
					v-model="pagination.current" :total="pagination.total" @change="onPageChanged" />
			</view>
		</view>

		<!-- ── 入库单详情抽屉（到货清单式：单号 + 状态 + 明细行 + 合计） ──
		 * 到货退货单：头部红色标签 + 明细行左侧红色竖线，与正常入库单区分 -->
		<uni-popup ref="detailPopup" type="right" :mask-click="true">
			<view class="detail-popup">
				<view class="detail-header">
					<view class="detail-header-left">
						<text class="detail-no">{{ currentOrder ? currentOrder.no : '—' }}</text>
						<view v-if="currentOrder" class="od-status" :class="'st-' + currentOrder.statusKey">
							{{ currentOrder.status }}</view>
					</view>
					<view class="detail-close" @tap="closeDetail">×</view>
				</view>

				<scroll-view scroll-y class="detail-scroll">
					<template v-if="currentOrder">
						<view class="detail-meta">
							<view class="meta-row"><text class="meta-label">日期</text><text>{{ currentOrder.date }} {{ currentOrder.time }}</text></view>
							<view class="meta-row"><text class="meta-label">操作员</text><text>{{ currentOrder.operator || '—' }}</text></view>
							<view class="meta-row"><text class="meta-label">备注</text><text>{{ currentOrder.remark || '—' }}</text></view>
						</view>

						<view class="detail-items">
							<view class="items-title">到货明细</view>
							<view v-for="(it, i) in currentOrder.items" :key="i" class="item-row"
								:class="{ 'item-returned': currentOrder.statusKey === 'returned' }">
								<view class="item-main">
									<text class="item-name">{{ it.fabric }} · {{ it.color }}</text>
									<text v-if="it.remark" class="item-remark">{{ it.remark }}</text>
								</view>
								<view class="item-nums">
									<text>{{ it.count }} 条</text>
									<text>{{ it.meter }} 米</text>
								</view>
							</view>
							<view class="items-total">
								<text>合计</text>
								<text>{{ currentOrder.count }} 条 / {{ currentOrder.meter }} 米</text>
							</view>
						</view>
					</template>
				</scroll-view>
			</view>
		</uni-popup>
	</view>
</template>

<script>
	/* 入库订单页（操作台）：骨架复刻出库订单页（order/list），数据走 inbound-manage 云对象：
	 *   list 列表（服务端筛选+分页）/ get 详情 / confirm 确认入库（事务入账库存）
	 * customUI:true 让错误以 {code,message} 返回，由页面降级处理不抛异常 */
	const inboundCo = uniCloud.importObject('inbound-manage', { customUI: true })

	const PAGE_SIZE = 10
	const STATUS_OPTIONS = ['全部', '待入库', '已入库', '已完成', '到货退货']
	/* 状态索引 → 云端 status 参数（历史两态 待确认→待入库、已完成→已入库 由云端兼容）；
	 * 「到货退货」是类型（kind=return）而非状态，index 4 传 status=all + kind=return */
	const STATUS_PARAMS = ['all', '待入库', '已入库', '已完成', 'all']
	/* 云端状态文案 → 徽章样式 key（与页面 st-* 类对应） */
	const STATUS_KEY_MAP = { '待入库': 'pending', '待确认': 'pending', '已入库': 'received', '已完成': 'done', '到货退货': 'returned' }
	const DATE_OPTIONS = ['全部', '今天', '近 3 天', '近 7 天', '近 30 天']

	export default {
		data() {
			return {
				keyword: '',
				loading: false,
				emptyText: '暂无入库订单',
				hasLoaded: false,
				statusIndex: 0,
				statusOptions: STATUS_OPTIONS,
				/* 状态下拉数据源（uni-data-select 需 {text,value} 格式，value 为索引） */
				statusSelectOptions: STATUS_OPTIONS.map((s, i) => ({ text: s, value: i })),
				datePresetIndex: 1,
				dateQuickOptions: DATE_OPTIONS,
				pagination: { current: 1, size: PAGE_SIZE, total: 0 },
				currentOrder: null,
				/* 列表数据（云端 inbound-manage.list 返回，行字段映射见 load 内 rowToView） */
				list: []
			}
		},
		/* 接收外部跳转参数：补货提醒页「去入库」带品名关键字 → 预填搜索框并加载 */
		onLoad(e) {
			if (e && e.keyword) {
				this.keyword = decodeURIComponent(e.keyword)
			}
			this.load(true)
		},
		onShow() {
			// 从其他页面返回时静默刷新（如确认入库后从详情页返回）
			if (this.hasLoaded) this.load(false)
		},
		methods: {
			/* 状态视图映射：退货单（kind=return）在待入库态显示红色「到货退货」徽章，
			 * 已入库/已完成退货显示真实状态；正常单直接映射云端状态文案 */
			returnStatusOf(r) {
				const isReturnPending = r.kind === 'return' && (r.status === '待入库' || r.status === '待确认')
				return {
					status: isReturnPending ? '到货退货' : (r.status || '待入库'),
					statusKey: isReturnPending ? 'returned' : (STATUS_KEY_MAP[r.status] || 'other'),
				}
			},
			/* 日期预设 → startDate/endDate（YYYY-MM-DD）：
			 * 0 全部（无过滤）/ 1 今天 / 2 近3天 / 3 近7天 / 4 近30天（均含今天）；
			 * 云端按状态联动归期（已入库单按实际入库时间，其余按登记日期） */
			getPresetRange(idx) {
				if (!idx) return null
				const today = new Date(); today.setHours(0, 0, 0, 0)
				const p = (x) => String(x).padStart(2, '0')
				const fmt = (d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
				const shift = (days) => { const d = new Date(today); d.setDate(d.getDate() + days); return d }
				/* 今天 / 近 N 天：单日或 [今天-(N-1), 今天] 区间 */
				if (idx === 1) { const s = fmt(today); return { startDate: s, endDate: s } }
				const span = { 2: 2, 3: 6, 4: 29 }[idx]
				return { startDate: fmt(shift(-span)), endDate: fmt(today) }
			},
			/* 组装云端 list 参数：状态索引映射（到货退货=kind）+ 日期区间 + 关键词 + 分页 */
			buildParams() {
				const p = {
					status: STATUS_PARAMS[this.statusIndex] || 'all',
					page: this.pagination.current,
					pageSize: this.pagination.size,
				}
				if (this.statusIndex === 4) p.kind = 'return'
				const kw = this.keyword.trim()
				if (kw) p.keyword = kw
				const range = this.getPresetRange(this.datePresetIndex)
				if (range) { p.startDate = range.startDate; p.endDate = range.endDate }
				return p
			},
			async load(reset = true) {
				if (reset) this.pagination.current = 1
				this.loading = true
				if (!this.hasLoaded) this.emptyText = '加载中…'
				try {
					const res = await inboundCo.list(this.buildParams())
					if (res && res.code === 0) {
						const data = res.data || {}
						this.list = (data.list || []).map((r) => ({
							id: r.id,
							no: r.batchNo || '',
							fabric: r.name || '',
							color: r.color || '',
							count: r.count || 0,
							meter: r.meter || 0,
							supplier: r.supplier || '',
							location: r.location || '',
							kind: r.kind || 'arrival',
							/* 退货单在待入库态显示红色「到货退货」徽章；已入库退货显示真实状态 */
							...this.returnStatusOf(r),
							operator: '',
							date: r.date || '',
							time: r.time || '',
						}))
						/* total 仅首页返回；翻页时用 hasMore 估算末页条数修正分页器 */
						if (data.total !== undefined && data.total !== null) {
							this.pagination.total = data.total || 0
						} else if (data.hasMore === false) {
							this.pagination.total = (this.pagination.current - 1) * this.pagination.size + this.list.length
						}
						this.emptyText = this.list.length === 0 ? '暂无入库订单' : ''
						this.hasLoaded = true
					} else {
						const msg = (res && res.message) || '加载失败'
						uni.showToast({ title: msg, icon: 'none' })
						this.emptyText = msg
					}
				} catch (e) {
					uni.showToast({ title: (e && e.message) || '加载失败', icon: 'none' })
					this.emptyText = (e && e.message) || '加载失败'
				} finally {
					this.loading = false
				}
			},
			amountText(o) {
				return (o.count || 0) + ' 条 / ' + (o.meter || 0) + ' 米'
			},
			onSearch() {
				this.load(true)
			},
			/* 重置全部筛选条件（回落到默认「今天」）并重新加载 */
			resetFilter() {
				this.keyword = ''
				this.statusIndex = 0
				this.datePresetIndex = 1
				this.load(true)
			},
			/* 状态下拉选中：v 为索引（与 v-model 双向绑定自动更新 statusIndex） */
			onStatusChange(v) {
				if (typeof v === 'number') this.load(true)
			},
			pickStatus(i) {
				this.statusIndex = i
				this.load(true)
			},
			pickDatePreset(i) {
				this.datePresetIndex = i
				this.load(true)
			},
			onPageChanged(e) {
				this.pagination.current = e.current || 1
				this.load(false)
			},
			/* 详情抽屉：inboundCo.get 拉完整单据（含 rolls 细码），每次打开都重拉保证最新 */
			async openDetail(o) {
				this.$refs.detailPopup.open()
				try {
					const res = await inboundCo.get({ id: o.id })
					if (res && res.code === 0) {
						const r = res.data || {}
						const meter = r.meter || (r.rolls || []).reduce((s, v) => s + (Number(v) || 0), 0)
						this.currentOrder = {
							id: r.id,
							no: r.batchNo || '',
							...this.returnStatusOf(r),
							date: r.date || '',
							time: r.time || '',
							operator: '',
							remark: r.supplier ? `供应商：${r.supplier}` : '',
							location: r.location || '',
							count: r.count || 0,
							meter: parseFloat(Number(meter).toFixed(1)),
							/* 入库单为单款单色一档，统一映射为 items 数组供模板渲染 */
							items: [{
								fabric: r.name || '',
								color: r.color || '',
								count: r.count || 0,
								meter: parseFloat(Number(meter).toFixed(1)),
								remark: r.location ? `库位：${r.location}` : '',
							}],
						}
					} else {
						uni.showToast({ title: (res && res.message) || '加载失败', icon: 'none' })
					}
				} catch (e) {
					uni.showToast({ title: (e && e.message) || '加载失败', icon: 'none' })
				}
			},
			closeDetail() {
				this.$refs.detailPopup.close()
			},
			/* 确认收货：inboundCo.confirm（事务：状态流转 + 生成库存卷 + 品名字典联动），成功后刷新列表 */
			confirmInbound(o) {
				uni.showModal({
					title: '确认收货',
					content: `确认 ${o.no} 到货入库？（${o.count} 条 / ${o.meter} 米）`,
					success: async (res) => {
						if (!res.confirm) return
						try {
							const r = await inboundCo.confirm({ id: o.id })
							if (r && r.code === 0) {
								uni.showToast({ title: '已入库', icon: 'success' })
								this.load(false)
							} else {
								uni.showToast({ title: (r && r.message) || '入库失败', icon: 'none' })
							}
						} catch (e) {
							uni.showToast({ title: (e && e.message) || '入库失败', icon: 'none' })
						}
					}
				})
			}
		}
	}
</script>

<style lang="scss" scoped>
	/* ========== 入库订单页（与出库订单页同款设计体系：筛选单行卡 + 自绘全宽表） ========== */
	.page-container {
		padding: 16px;
	}

	/* ── 筛选卡：单行——日期 chips 靠左，状态/搜索/重置靠右 ── */
	.filter-bar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 12px 24px;
		margin-bottom: 16px;
	}
	.filter-item {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.filter-right {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 12px 16px;
		margin-left: auto;
	}
	.filter-label {
		font-size: 13px;
		color: #4e5969;
		flex-shrink: 0;
	}
	.filter-grow {
		flex: 1;
		max-width: 320px;
		min-width: 200px;
	}
	.filter-input {
		flex: 1;
		height: 32px;
		padding: 0 10px;
		border: 1px solid #e5e6eb;
		border-radius: 4px;
		font-size: 13px;
		color: #1d2129;
		background: #fff;
	}
	.filter-select {
		width: 140px;
	}
	.filter-reset {
		height: 32px;
		line-height: 32px;
		padding: 0 16px;
		font-size: 13px;
		color: #4e5969;
		background: #f5f7fa;
		border-radius: 4px;
		transition: background 0.15s ease;
	}
	.filter-reset:hover { background: #eceff3; }

	/* chips 组：胶囊筛选（选中实底蓝） */
	.chip-group {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip {
		padding: 4px 12px;
		border-radius: 14px;
		font-size: 12px;
		color: #4e5969;
		background: #f5f7fa;
		cursor: pointer;
		user-select: none;
		white-space: nowrap;
		transition: all 0.15s ease;
	}
	.chip:hover { background: #eceff3; }
	.chip.active {
		color: #fff;
		background: #2979ff;
		font-weight: 600;
	}

	/* ── 7 列自绘表格（出库订单页同款：灰底圆角表头 + 斑马纹） ── */
	.table-card {
		overflow-x: auto;
	}
	.od-table {
		min-width: 960px;
	}
	.od-row {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 11px 16px;
		font-size: 13px;
		color: #1d2129;
		border-bottom: 1px solid #f2f3f5;
	}
	.od-row:nth-child(odd) {
		background: #fafbfc;
	}
	.od-head {
		background: #f5f7fa;
		border-radius: 6px;
		border-bottom: none;
		font-size: 12px;
		color: #86909c;
	}
	.od-no {
		width: 150px;
		flex-shrink: 0;
		font-family: 'SFMono-Regular', Consolas, monospace;
		font-variant-numeric: tabular-nums;
	}
	.od-fabric {
		flex: 1;
		min-width: 0;
		color: #2979ff;
		cursor: pointer;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.more-count {
		font-size: 11px;
		color: #86909c;
	}
	.od-badge-col {
		width: 84px;
		flex-shrink: 0;
		display: flex;
		justify-content: center;
	}
	.od-num {
		width: 110px;
		flex-shrink: 0;
		text-align: right;
		color: #606266;
		font-variant-numeric: tabular-nums;
	}
	.od-op {
		width: 90px;
		flex-shrink: 0;
		color: #4e5969;
	}
	.od-date {
		width: 130px;
		flex-shrink: 0;
		display: flex;
		align-items: baseline;
		gap: 6px;
		font-variant-numeric: tabular-nums;
	}
	.od-time {
		font-size: 11px;
		color: #86909c;
	}
	.od-act {
		width: 140px;
		flex-shrink: 0;
		display: flex;
		justify-content: center;
	}

	.op-cell {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
	}
	.op-btn {
		padding: 3px 12px;
		border: 1px solid #2979ff;
		border-radius: 4px;
		font-size: 12px;
		color: #2979ff;
		cursor: pointer;
		transition: all 0.15s ease;
		white-space: nowrap;
	}
	.op-btn:hover {
		color: #fff;
		background: #2979ff;
	}
	/* 确认收货：橙色描边（动作按钮与查看按钮色彩区分） */
	.op-btn-warn {
		border-color: #b88230;
		color: #b88230;
	}
	.op-btn-warn:hover {
		color: #fff;
		background: #b88230;
	}

	/* 状态徽章（与出库订单页同命名体系）：待入库橙 / 已入库绿 / 已完成实底绿 / 到货退货红 */
	.od-status {
		display: inline-block;
		padding: 2px 10px;
		border-radius: 10px;
		font-size: 11px;
		white-space: nowrap;
	}
	.st-pending { background: #fdf0e0; color: #b88230; }
	.st-received { background: #e8f7e8; color: #529b2e; }
	.st-done { background: #1d8c5d; color: #fff; font-weight: 600; }
	.st-returned { background: #fef0f0; color: #f56c6c; }
	.st-other { background: #f2f3f5; color: #86909c; }

	/* 分页与空态 */
	.uni-pagination-box {
		margin-top: 16px;
		display: flex;
		justify-content: center;
	}
	.table-empty {
		padding: 48px 0;
		text-align: center;
		font-size: 13px;
		color: #86909c;
	}

	/* ── 详情抽屉 ── */
	.detail-popup {
		display: flex;
		flex-direction: column;
		width: 520px;
		max-width: 100vw;
		height: 100vh;
		background: #fff;
	}
	.detail-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px;
		border-bottom: 1px solid #f2f3f5;
	}
	.detail-header-left {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.detail-no {
		font-size: 16px;
		font-weight: 700;
		color: #1d2129;
	}
	.detail-close {
		font-size: 22px;
		color: #86909c;
		padding: 0 6px;
	}
	.detail-scroll {
		flex: 1;
		padding: 16px;
		box-sizing: border-box;
	}
	.detail-meta {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-bottom: 12px;
		border-bottom: 1px solid #f2f3f5;
	}
	.meta-row {
		display: flex;
		gap: 12px;
		font-size: 13px;
		color: #1d2129;
	}
	.meta-label {
		width: 56px;
		color: #86909c;
		flex-shrink: 0;
	}

	.detail-items {
		margin-top: 12px;
	}
	.items-title {
		font-size: 13px;
		font-weight: 600;
		color: #4e5969;
		margin-bottom: 8px;
	}
	.item-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 10px 12px;
		border-bottom: 1px solid #f2f3f5;
		border-left: 3px solid transparent;
	}
	/* 到货退货单：明细行红色左边线标记 */
	.item-returned {
		border-left-color: #f56c6c;
		background: #fffafa;
	}
	.item-main {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}
	.item-name {
		font-size: 13px;
		color: #1d2129;
	}
	.item-remark {
		font-size: 11px;
		color: #f56c6c;
	}
	.item-nums {
		display: flex;
		gap: 14px;
		font-size: 13px;
		color: #606266;
		font-variant-numeric: tabular-nums;
		flex-shrink: 0;
	}
	.items-total {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px;
		font-size: 13px;
		font-weight: 600;
		color: #1d2129;
		background: #f5f7fa;
		border-radius: 6px;
		margin-top: 10px;
	}
</style>
