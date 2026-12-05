<template>
	<view class="fix-top-window">
		<view class="uni-container">
			<!-- 提示条1：初始化db_init.json -->
			<uni-notice-bar v-if="showdbInit" showGetMore showIcon class="mb-m pointer" text="检测到您未初始化db_init.json，请先右键uniCloud/database/db_init.json文件，执行初始化云数据库，否则左侧无法显示菜单等数据" background-color="#fef0f0" color="#f56c6c" @click="toAddAppId" />
			<!-- 提示条2：添加应用 -->
			<uni-notice-bar v-if="showAddAppId" showGetMore showIcon class="mb-m pointer" text="检测到您还未添加应用，点击前往应用管理添加" @click="toAddAppId" />
			<!-- KPI 统计卡：先做前端样式（静态假数据），后续接云对象聚合接口后替换 -->
			<view class="kpi-row mb-m">
				<view v-for="k in kpiList" :key="k.label" class="uni-stat--x kpi-card">
					<view class="kpi-icon" :class="'tone-' + k.tone">
						<uni-icons :type="k.icon" size="22" color="#ffffff"></uni-icons>
					</view>
					<view class="kpi-meta">
						<text class="kpi-label">{{ k.label }}</text>
						<view class="kpi-value-row">
							<text class="kpi-value" :class="{ 'kpi-value-warn': k.warn }">{{ k.value }}</text>
							<text class="kpi-unit">{{ k.unit }}</text>
						</view>
						<view v-if="k.delta !== null" class="kpi-delta" :class="k.up ? 'up' : 'down'">
							<uni-icons :type="k.up ? 'top' : 'bottom'" size="12" :color="k.up ? '#67c23a' : '#f56c6c'"></uni-icons>
							<text>较上期 {{ k.delta }}</text>
						</view>
					</view>
				</view>
			</view>
			<!-- 图表区：出库曲线（左）与客户出货排名（右）左右并排，各自独立加载与降级 -->
			<view class="rank-row mb-m">
				<view class="uni-stat--x p-m rank-col main-col">
					<view class="uni-stat-card-header">
						<text>销售曲线</text>
						<!-- 周期筛选：切换后重新加载曲线（云端 days 上限 30，选项不含 90 天） -->
						<uni-data-select class="out-days-select" v-model="outDays" :localdata="outDaysOptions"
							:clear="false" @change="loadOutChart"></uni-data-select>
					</view>
					<!-- 自绘图例：uCharts 内置图例与绘图区的间距不可配置，自绘可精确控制上下留白 -->
					<view class="out-legend">
						<view class="out-legend-item">
							<view class="out-legend-dot" style="background-color: #2979ff;"></view>
							<text>出库条数</text>
						</view>
						<view class="out-legend-item">
							<view class="out-legend-dot" style="background-color: #23b25f;"></view>
							<text>入库条数</text>
						</view>
					</view>
					<view class="out-chart-box">
						<text v-if="outChartLoading" class="out-chart-tip">加载中…</text>
						<text v-else-if="outChartError" class="out-chart-tip out-chart-tip-err">{{ outChartError }}</text>
						<text v-else-if="!outTotal && !inTotal" class="out-chart-tip">近 {{ outDays }} 天暂无出入库记录</text>
						<qiun-data-charts v-else type="line" :chartData="outChartData" :opts="outChartOpts"
							:errorMessage="outChartError" />
					</view>
				</view>

				<view class="uni-stat--x p-m rank-col cust-card">
					<view class="uni-stat-card-header">
						<text>客户前10出货</text>
						<!-- 周期筛选：topCustomerOut 云端 days 上限 90，比曲线多一档 -->
						<uni-data-select class="out-days-select" v-model="custDays" :localdata="custDaysOptions"
							:clear="false" @change="loadCustChart"></uni-data-select>
					</view>
					<view class="cust-chart-box">
						<text v-if="custChartLoading" class="out-chart-tip">加载中…</text>
						<text v-else-if="custChartError" class="out-chart-tip out-chart-tip-err">{{ custChartError }}</text>
						<text v-else-if="!custList.length" class="out-chart-tip">近 30 天暂无客户出货记录</text>
						<!-- 自绘图例：uCharts 内置图例色块大小绑定字号无法独立缩小，改 HTML 色点 + 文字分离 -->
						<view v-else class="cust-ring-legend-row">
							<view class="cust-ring-box">
								<qiun-data-charts type="ring" :chartData="custChartData" :opts="custChartOpts"
									:errorMessage="custChartError" />
							</view>
							<view class="cust-legend-col">
								<view v-for="(d, i) in custList" :key="d.customer" class="cust-legend-item">
									<view class="cust-legend-dot" :style="{ backgroundColor: CUST_COLORS[i % CUST_COLORS.length] }"></view>
									<text class="cust-legend-name">{{ d.customer }}</text>
								</view>
							</view>
						</view>
					</view>
				</view>

				<!-- 产品出库排名：表格样式，与客户前10并排（同行 rank-row 双卡） -->
				<view class="uni-stat--x p-m prod-card rank-col">
					<view class="uni-stat-card-header">
						<text>近 30 天产品出库排名</text>
					</view>
					<text v-if="prodChartLoading" class="out-chart-tip">加载中…</text>
					<text v-else-if="prodChartError" class="out-chart-tip out-chart-tip-err">{{ prodChartError }}</text>
					<text v-else-if="!prodList.length" class="out-chart-tip">近 30 天暂无产品出库记录</text>
					<view v-else class="prod-table">
						<view class="prod-table-head">
							<text class="pt-idx">排名</text>
							<text class="pt-name">产品名称</text>
							<text class="pt-count">出库条数</text>
						</view>
						<view v-for="(d, i) in prodList" :key="d.product" class="prod-table-row">
							<text class="pt-idx">
								<text class="pt-badge" :class="['top' + (i + 1)]" v-if="i < 3">{{ i + 1 }}</text>
								<text v-else>{{ i + 1 }}</text>
							</text>
							<text class="pt-name">{{ d.product }}</text>
							<text class="pt-count">{{ d.count }} 条</text>
						</view>
					</view>
				</view>
			</view>

			<!-- 待确认订单：垂直滚动通知（swiper 逐条轮播，每 3s 上滚一条；点击跳出库订单页）
				 只取状态=待确认的单据（动作提醒：需要尽快确认），替代原补货提醒精简雷达 -->
			<view class="uni-stat--x p-m mb-m latest-card">
				<view class="uni-stat-card-header">
					<text>待确认订单</text>
				</view>
				<view v-if="latestLoading" class="latest-empty"><text>加载中…</text></view>
				<text v-else-if="latestError" class="out-chart-tip out-chart-tip-err">{{ latestError }}</text>
				<text v-else-if="!latestOrders.length" class="out-chart-tip">暂无待确认订单</text>
				<swiper v-else class="latest-swiper" vertical circular autoplay :interval="3000" :duration="500">
					<swiper-item v-for="o in latestOrders" :key="o.id">
						<view class="latest-row" @click="goOrderList">
							<text class="latest-status">
								<text class="latest-badge" :class="statusBadgeClass(o.status)">{{ o.status || '—' }}</text>
							</text>
							<text class="latest-no">{{ o.no || '—' }}</text>
							<text class="latest-cust">{{ o.customer || '—' }}</text>
							<text class="latest-time">{{ o.date || '—' }}</text>
						</view>
					</swiper-item>
				</swiper>
			</view>
		</view>

		<!-- #ifndef H5 -->
		<fix-window />
		<!-- #endif -->
	</view>
</template>

<script>
	import config from '@/admin.config.js'
	/* 出库云对象：customUI 让错误由调用方处理（首页失败时降级为文案提示，不弹 toast 打断统计加载） */
	const outboundCo = uniCloud.importObject('outbound-manage', { customUI: true })
	/* 报表云对象：KPI 统计卡汇总（dashboardSummary 一次请求返回全部卡片值） */
	const reportCo = uniCloud.importObject('report-manage', { customUI: true })
	/* 入库云对象：出入库曲线的第二条系列（按日入库条数） */
	const inboundCo = uniCloud.importObject('inbound-manage', { customUI: true })

	/* 柱顶名称截断：超过 6 字取前 5 字 + 省略号
	 * 两个排名图并排后每栏只剩半宽，名称不打招呼会与邻柱文字重叠 */
	// shortName 已随产品排名柱状图改为表格而移除（表格用 CSS ellipsis 截断）

	export default {
		data() {
			return {
				showAddAppId: false,
				showdbInit: false,
				/* 5 个 KPI 统计卡：初始为占位 0，onReady 时 loadKpi() 调 report-manage.dashboardSummary
				 * 一次性替换为真实值（delta 为 null 的卡隐藏环比行）
				 * 卡片语义：今日入库/今日出库（进出对称，条数口径）→ 在库条数（当前库存水位）→
				 *   今日新增客户（增长）→ 缺货/需补货（预警，warn: true 值红色强调） */
				kpiList: [{
					label: '今日入库',
					value: '0',
					unit: '条',
					delta: null,
					up: true,
					icon: 'download',
					tone: 'green'
				}, {
					label: '今日出库',
					value: '0',
					unit: '条',
					delta: null,
					up: true,
					icon: 'cart',
					tone: 'blue'
				}, {
					label: '在库条数',
					value: '0',
					unit: '条',
					delta: null,
					up: true,
					icon: 'list',
					tone: 'purple'
				}, {
					label: '今日新增客户',
					value: '0',
					unit: '家',
					delta: null,
					up: true,
					icon: 'personadd',
					tone: 'orange'
				}, {
					label: '缺货 / 需补货',
					value: '0',
					unit: '项',
					delta: null,
					up: false,
					icon: 'flag',
					tone: 'red',
					warn: true
				}],
					/* 近 30 天出入库条数曲线 */
				outChartLoading: false,
				outChartError: '',
				outTotal: 0,
				inTotal: 0,
				outChartData: { categories: [], series: [] },
				/* 曲线周期筛选（天）；云端 dailyOutCount 的 days 上限为 30，故不含 90 */
				outDays: 30,
				outDaysOptions: [{
					value: 7,
					text: '近 7 天'
				}, {
					value: 14,
					text: '近 14 天'
				}, {
					value: 30,
					text: '近 30 天'
				}],
					outChartOpts: {
					/* 出库蓝 / 入库绿，与图例和产品排名卡配色呼应 */
					color: ['#2979ff', '#23b25f'],
					/* 画布留白：顶部 6（图例上方）/ 右 15 / 底 10 / 左 8（与右侧条形图左缘一致，便于两卡横向对齐） */
					padding: [6, 15, 10, 8],
					enableScroll: false,
					/* 关闭数据点上的数值标签（tooltip 悬停仍可查看具体数值） */
					dataLabel: false,
					/* 内置图例关闭（间距不可控），改用卡片内自绘 HTML 图例 */
					legend: { show: false },
					/* labelCount：30 个日期标签全显示会重叠，强制稀疏成 ~10 个（自动隔位采样） */
					xAxis: { disableGrid: true, fontSize: 11, lineHeight: 20, fontColor: '#909399', labelCount: 10 },
					yAxis: { gridType: 'dash', dashLength: 4, data: [{ min: 0 }] },
					extra: {
						line: { type: 'curve', width: 2, activeType: 'hollow' },
					},
				},
				/* 客户出货排名：周期筛选（云端 topCustomerOut 的 days 上限 90） */
				custDays: 30,
				custDaysOptions: [{
					value: 7,
					text: '近 7 天'
				}, {
					value: 14,
					text: '近 14 天'
				}, {
					value: 30,
					text: '近 30 天'
				}, {
					value: 90,
					text: '近 90 天'
				}],
				custChartLoading: false,
				custChartError: '',
				custList: [],
				custTotal: 0,
				custChartData: { categories: [], series: [] },
				/* 环形图与自绘图例共用的 10 色板（uCharts 默认色，显式声明保证 canvas 与图例一致） */
				CUST_COLORS: ['#1890ff', '#2fc25b', '#facc14', '#f04864', '#8543e0', '#90ed7d', '#f8d354', '#ed3e5c', '#7052a4', '#40a6ff'],
				/* 客户出货排名：环形图（ring）——展示各客户出货占比，
				 * 无坐标系，周期筛选仅切换数据集合 */
				custChartOpts: {
					/* 显式色板：与自绘 HTML 图例共用同一数组 */
					color: ['#1890ff', '#2fc25b', '#facc14', '#f04864', '#8543e0', '#90ed7d', '#f8d354', '#ed3e5c', '#7052a4', '#40a6ff'],
					/* 上下小：给右侧图例留足整卡高度，10 个客户名一列放得下（56 会被压成 2 列） */
					padding: [8, 8, 8, 8],
					enableScroll: false,
					/* 内置图例关闭：色块大小绑定字号无法独立缩小，改用自绘 HTML 图例（色点 8px + 文字 13px） */
					legend: { show: false },
					/* 扇区外侧显示占比/数值标签 */
					dataLabel: true,
					/* 环心标题：qiun 内置默认演示文案是「收益率」，必须显式覆盖；
					 * name 在 loadCustChart 中动态填入总条数 */
					title: { name: '', fontSize: 20, color: '#303133', fontWeight: 'bold' },
					subtitle: { name: '总条数', fontSize: 12, color: '#909399' },
					extra: { ring: { ringWidth: 24, offsetAngle: 0, labelWidth: 15 } },
				},
				/* 近 30 天产品出库排名（表格展示，仅需列表数据） */
				prodChartLoading: false,
				prodChartError: '',
				prodList: [],
				prodTotal: 0,
				/* ── 最新订单滚动通知：出库云对象取最近 10 条（单号/客户/状态/日期） ── */
				latestOrders: [],
				latestLoading: false,
				latestError: '',
			}
		},
		onReady() {
			// 检查appId
			this.checkAppId();

			this.checkdbInit();

			// 近 30 天出库条数曲线
			this.loadOutChart();

			// 近 30 天客户出货量排名
			this.loadCustChart();

			// 近 30 天产品出库排名
			this.loadProdChart();

			// 最新订单滚动通知
			this.loadLatestOrders();

			// KPI 统计卡真实数据
			this.loadKpi();
		},

		methods: {
			/* KPI 统计卡：report-manage.dashboardSummary 一次请求取全部卡片真实值（云端 60s 缓存）
			 * delta 环比 = (今值−昨日)/昨日，无昨日基数（prev=0）或即时值（在库/缺货）时置 null 隐藏该行 */
			async loadKpi() {
				try {
					const res = await reportCo.dashboardSummary()
					if (res && res.code === 0) {
						const d = res.data || {}
						const fmt = (v) => Number(v || 0).toLocaleString()
						const pct = (cur, prev) => (Number(prev) > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 + '%' : null)
						this.kpiList = [
							{ label: '今日入库', value: fmt(d.inboundToday), unit: '条', delta: pct(d.inboundToday, d.inboundPrev), up: Number(d.inboundToday || 0) >= Number(d.inboundPrev || 0), icon: 'download', tone: 'green' },
							{ label: '今日出库', value: fmt(d.outboundToday), unit: '条', delta: pct(d.outboundToday, d.outboundPrev), up: Number(d.outboundToday || 0) >= Number(d.outboundPrev || 0), icon: 'cart', tone: 'blue' },
							{ label: '在库条数', value: fmt(d.stockRolls), unit: '条', delta: null, up: true, icon: 'list', tone: 'purple' },
							{ label: '今日新增客户', value: fmt(d.newCustomers), unit: '家', delta: pct(d.newCustomers, d.customersPrev), up: Number(d.newCustomers || 0) >= Number(d.customersPrev || 0), icon: 'personadd', tone: 'orange' },
							{ label: '缺货 / 需补货', value: fmt(d.replenishCount), unit: '项', delta: null, up: false, icon: 'flag', tone: 'red', warn: true },
						]
					}
				} catch (e) {
					// KPI 静默失败：保持占位 0，不影响页面其他模块
				}
			},
			/* 状态徽章样式类（与出库订单页 statusBadgeClass 同口径） */
			statusBadgeClass(s) {
				return ({
					'待配货': 'st-wait',
					'待确认': 'st-confirm',
					'待发货': 'st-ship',
					'已发货': 'st-shipped',
					'已完成': 'st-done',
					'已取消': 'st-cancel',
				})[s] || 'st-other'
			},

			/* 待确认订单：仅当天（登记日期=今天）的待确认单据，最近 10 条（云端按创建时间倒序），
			 * 失败降级为卡内错误文案 */
			async loadLatestOrders() {
				this.latestLoading = true
				this.latestError = ''
				try {
					const today = new Date()
					const p = (x) => String(x).padStart(2, '0')
					const dateStr = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`
					const res = await outboundCo.list({ page: 1, pageSize: 10, status: '待确认', startDate: dateStr, endDate: dateStr })
					if (res && res.code === 0) {
						this.latestOrders = (res.data && res.data.list) || []
					} else {
						throw new Error((res && res.message) || '加载失败')
					}
				} catch (e) {
					this.latestError = (e && e.message) || '加载失败'
				} finally {
					this.latestLoading = false
				}
			},

			/* 点击通知行跳出库订单页 */
			goOrderList() {
				uni.navigateTo({ url: '/pages/order/list' })
			},

			/* 近 30 天每日出入库条数曲线（两条系列同图对比）：
			 * 出库口径与报表条数列一致（source≠sample + 已发货；打样单不计条数）
			 * 入库口径与今日入库统计一致（已入库/已完成 + 登记日期，到货退货都计）
			 * 两接口并行调用，任一失败整卡降级为文案提示，不影响页面其他模块 */
			async loadOutChart() {
				this.outChartLoading = true
				this.outChartError = ''
				try {
					// days 由右上角周期筛选控制（7/14/30），切换周期后重新拉取
					// allSettled 隔离两侧：入库接口异常不再拖垮出库曲线（此前 Promise.all 一挂全挂）
					const [outSettled, inSettled] = await Promise.allSettled([
						outboundCo.dailyOutCount({ days: this.outDays }),
						inboundCo.dailyInCount({ days: this.outDays }),
					])
					// 出库为主数据：失败整卡降级为错误文案
					if (outSettled.status === 'rejected') {
						throw outSettled.reason
					}
					const outRes = outSettled.value
					// 云端 ok() 返回 { code, message, data }，列表在 res.data.list（不是 res.list）
					const outList = (outRes && outRes.code === 0 && outRes.data && outRes.data.list) || []
					// 入库侧失败或异常返回时，入库曲线缺省为空点（不绘制），不影响出库曲线
					let inList = []
					if (inSettled.status === 'fulfilled') {
						const inRes = inSettled.value
						inList = (inRes && inRes.code === 0 && inRes.data && inRes.data.list) || []
					}
					this.outTotal = outList.reduce((s, d) => s + (d.count || 0), 0)
					this.inTotal = inList.reduce((s, d) => s + (d.count || 0), 0)
					this.outChartData = {
						categories: outList.map((d) => d.label),
						series: [
							{ name: '出库条数', data: outList.map((d) => d.count || 0) },
							{ name: '入库条数', data: inList.length ? inList.map((d) => d.count || 0) : outList.map(() => null) },
						],
					}
					/* y 轴上限：取两系列实际峰值 ×1.2 留出头部空间，向上取整到整数刻度，
					 * 避免峰值曲线贴顶不美观；min 仍固定 0，防止波动被夸大 */
					const peak = Math.max(
						...outList.map((d) => d.count || 0),
						...inList.map((d) => d.count || 0),
						0
					)
					const step = peak > 300 ? 100 : peak > 120 ? 50 : peak > 50 ? 20 : 10
					const yMax = Math.ceil((peak * 1.2) / step) * step || 10
					this.outChartOpts = {
						...this.outChartOpts,
						yAxis: {
							gridType: 'dash',
							dashLength: 4,
							splitNumber: 4,
							data: [{ min: 0, max: yMax }],
						},
					}
				} catch (e) {
					this.outChartError = (e && e.message) || '加载失败'
				} finally {
					this.outChartLoading = false
				}
				},

				/* 近 30 天客户出货量排名：口径与上方曲线一致（source≠sample + 已发货，打样单不计条数）
				* 云端已按条数降序取前 N 名，前端只负责渲染；加载失败降级为卡片内文案提示 */
				async loadCustChart() {
				this.custChartLoading = true
				this.custChartError = ''
				try {
					const res = await outboundCo.topCustomerOut({ days: this.custDays, limit: 10 })
					// 云端 ok() 返回 { code, message, data }，列表在 res.data.list
					const list = (res && res.code === 0 && res.data && res.data.list) || []
					this.custList = list
					this.custTotal = list.reduce((s, d) => s + (d.count || 0), 0)
						/* 环形图数据格式：series[0].data 为 { name, value } 数组（无坐标系，不需要 categories） */
					this.custChartData = {
						series: [{
							data: list.map((d) => ({ name: d.customer, value: d.count || 0 })),
							/* 扇区外侧标签只显示数量（客户名由右侧图例承担，避免绕环排长名拥挤）；
							 * uCharts 绘制标签与 tooltip 两处调用本 formatter：绘制时有 index → 返回数量，
							 * tooltip 无 index → 返回原值 */
							formatter: (val, index) => (index === undefined ? val : (list[index] && list[index].count) || 0),
							textSize: 10,
							textColor: '#606266',
						}],
					}
					/* 环心动态显示当前周期总条数（覆盖 qiun 默认演示文案「收益率」） */
					this.custChartOpts = {
						...this.custChartOpts,
						title: { ...this.custChartOpts.title, name: String(this.custTotal) },
					}
				} catch (e) {
					this.custChartError = (e && e.message) || '加载失败'
				} finally {
					this.custChartLoading = false
				}
				},

				/* 近 30 天产品（品名）出库排名：口径同上（source≠sample + 已发货，打样单不计条数）
				* 品名只在明细表，云端已两步联表聚合好并按条数降序取前 N 名 */
				async loadProdChart() {
				this.prodChartLoading = true
				this.prodChartError = ''
				try {
					const res = await outboundCo.topProductOut({ days: 30, limit: 10 })
					const list = (res && res.code === 0 && res.data && res.data.list) || []
					this.prodList = list
					this.prodTotal = list.reduce((s, d) => s + (d.count || 0), 0)
				} catch (e) {
					this.prodChartError = (e && e.message) || '加载失败'
				} finally {
					this.prodChartLoading = false
				}
				},

			toAddAppId() {
				// 隐藏添加App ID的标识
				this.showAddAppId = false;
				// 使用uni.navigateTo方法进行页面跳转到指定路径
				uni.navigateTo({
					url: "/pages/system/app/list",
					events: {
						// 注册事件，用于在目标页面刷新数据后执行回调
						refreshData: () => {
							this.checkAppId();
						}
					}
				});
			},

			async checkAppId() {
				try {
					// 获取uniCloud数据库的实例
					const db = uniCloud.database();
					// 查询'opendb-app-list'集合的数据数量
					let res = await db.collection('opendb-app-list').count();
					// 如果查询结果为空或total为0，则显示添加App ID的标识
					this.showAddAppId = (!res.result || res.result.total === 0) ? true : false;
				} catch (e) {
					// 登录态失效（token 过期/无效）→ 弹提示引导重新登录，而非静默报权限错误
					if (this.handleTokenInvalid(e)) return
					console.error('checkAppId 查询失败：', e)
				}
			},

			async checkdbInit(){
				try {
					// 获取uniCloud数据库的实例
					const db = uniCloud.database();
					// 查询'opendb-app-list'集合的数据数量
					let res = await db.collection('opendb-admin-menus').count();
					// 如果查询结果为空或total为0，则显示添加App ID的标识
					this.showdbInit = (!res.result || res.result.total === 0) ? true : false;
					if (this.showdbInit) {
						uni.showModal({
							title: "重要提示",
							content: `检测到您未初始化数据库，请先右键uni-admin项目根目下的 uniCloud/database 目录，执行初始化云数据库，否则左侧无法显示菜单等数据`,
							showCancel: false,
							confirmText: "我知道了"
						});
					}
				} catch (e) {
					// 登录态失效（token 过期/无效）→ 弹提示引导重新登录，而非静默报权限错误
					if (this.handleTokenInvalid(e)) return
					console.error('checkdbInit 查询失败：', e)
				}
			},

			/* 登录态失效统一处理：token 过期/无效/为空（errCode 或权限错误文案）→
			 * 弹「登录已过期」提示并跳转登录页；返回 true 表示已按登录失效处理 */
			handleTokenInvalid(e) {
				const tokenErrCodes = ['UNI_ID_TOKEN_EXPIRED', 'UNI_ID_TOKEN_INVALID', 'UNI_ID_CHECK_TOKEN_FAILED', 'UNI_ID_TOKEN_EMPTY']
				const msg = (e && (e.errMsg || e.message)) || ''
				const isTokenErr = (e && tokenErrCodes.includes(e.errCode)) || /token|登录状态失效|权限校验未通过/i.test(msg)
				if (!isTokenErr) return false
				uni.showModal({
					title: '登录已过期',
					content: '登录状态已失效，请重新登录',
					showCancel: false,
					success: () => uni.reLaunch({ url: config.login.url })
				})
				return true
			}

		}

	}
</script>

<style lang="scss" scoped>
	/* ========== 看板风格（大厂设计语言）==========
	 * 设计原则（参考 Ant Design / Element 后台）：
	 *   1. 间距节奏统一走 16px（8pt 网格），页面/卡片/行距三处一致，保证呼吸感
	 *   2. 卡片分层靠「双层柔和阴影」而非硬边框，视觉更轻
	 *   3. 标题、图表、留白比例 1:4:1 左右，图表区为主要信息密度
	 * 说明：uni-admin 为 PC 宽屏后台，rpx 会随视口宽度缩放导致大屏失真，沿用 px 单位 */

	/* 页面底色（中性冷灰，衬白卡） + 内容区留白 */
	.uni-container {
		background: #f5f7fa;
		padding: 20px 24px;
	}

	/* 本页卡片行距统一 10px（覆盖全局 15px）：缩小上下卡片间距，纵向更紧凑 */
	.mb-m {
		margin-bottom: 10px;
	}

	/* 统一卡片：白底、8px 圆角、无边框 + 双层柔和阴影（近影定边界、远影拉层次） */
	.uni-stat--x {
		background: #ffffff;
		border: none;
		border-radius: 8px;
		box-shadow:
			0 1px 2px rgba(31, 45, 61, 0.04),
			0 4px 16px rgba(31, 45, 61, 0.06);
	}

	/* 卡片内边距加宽（覆盖全局 p-m 的 15px）：上下留白略大于左右，避免图表贴边 */
	.uni-stat--x.p-m {
		padding: 18px 20px;
	}

	/* 卡片标题：左侧主色竖条与标题同行（::before 作为 flex 首个子项随行居中），
	 * 不再用 absolute+top:50%——那会相对整个标题栏（含底部留白）居中，视觉偏下 */
	.uni-stat-card-header {
		display: flex;
		align-items: center;
		color: #1f2d3d;
		font-size: 15px;
		font-weight: 600;
		line-height: 22px;
		padding: 2px 0 10px 0;
		margin-bottom: 6px;

		&::before {
			content: '';
			width: 3px;
			height: 14px;
			border-radius: 2px;
			background: #2979ff;
			margin-right: 10px;
			flex-shrink: 0;
		}

		/* 标题文字吃掉剩余空间，把右侧徽标/筛选框推到最右 */
		> text {
			margin-right: auto;
		}
	}

	/* 状态徽标：浅蓝底胶囊 */
	.out-chart-total {
		font-size: 12px;
		font-weight: 400;
		line-height: 18px;
		color: #2979ff;
		background: rgba(41, 121, 255, 0.08);
		padding: 2px 12px;
		border-radius: 999px;
	}

	/* 出库曲线（按用户要求竖向加高；右侧客户排名卡仍为 300px，如需齐平可同步调整） */
	.out-chart-box {
		height: 340px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	/* ========== 自绘图例：色点 + 文字，居中排布，上下间距由这里精确控制 ========== */
	.out-legend {
		display: flex;
		justify-content: center;
		gap: 28px;
		/* 图例与标题、图例与曲线的间距各 6px，视觉均衡 */
		padding-bottom: 6px;
	}

	.out-legend-item {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: #606266;
	}

	.out-legend-dot {
		width: 10px;
		height: 10px;
		border-radius: 50%;
	}

	.out-chart-tip {
		font-size: 13px;
		color: #909399;
	}

	.out-chart-tip-err {
		color: #f56c6c;
	}

	/* 排名区：并排布局，flex-basis 控制窄屏自动换行堆叠；min-width:0 防止长品名撑破布局 */
	.rank-row {
		display: flex;
		flex-wrap: wrap;
		gap: 16px;
	}

	.rank-col {
		flex: 1 1 300px;
		min-width: 0;
		/* 卡片纵向 flex：图表盒 flex:1 撑满剩余空间，配合行内等高拉伸，左右图表底边齐平 */
		display: flex;
		flex-direction: column;
	}

	/* 产品排名卡缩窄：固定窄宽、不参与弹性增长（空间让给曲线与环形图）；
	 * 表格内品名列自适应收缩，长名省略号截断 */
	.rank-col.prod-card {
		flex: 0 0 240px;
	}
	/* 销售曲线：精确占上方 KPI 前两格的总宽（calc 基准与 KPI 行同宽同 gap），
	 * 右缘对齐第 2 张 KPI 卡右缘；客户卡吃剩余宽度，左缘自动对齐第 3 张 KPI；
	 * 产品卡固定 240px 不变。basis 超出可视宽时靠 flex-wrap 换行 */
	.rank-col.main-col {
		flex: 0 0 calc((100% - 48px) / 2);
	}
	.rank-col.cust-card {
		flex: 1 1 0;
	}

	/* 并排两卡内图表盒撑满卡片剩余高度（底边齐平）；
	 * min-height 340px 与曲线卡原高度一致，窄屏堆叠时作保底 */
	.rank-col .out-chart-box,
	.rank-col .cust-chart-box {
		flex: 1;
		height: auto;
		min-height: 340px;
	}

	/* 环形图缩环：uCharts ring 半径取画布整体尺寸、不受 padding 影响，
	 * 限制图表容器宽度（居中）让画布变窄，环体随之变小 */
	.rank-col .cust-chart-box {
		width: 100%;
		max-width: 420px;
		align-self: center;
	}

	/* ========== 自绘图例（环形图右侧）：色点 8px + 文字 13px 分离控制 ========== */
	/* 环 + 图例纵向布局：环在上居中，两列图例网格在环下方 */
	.cust-ring-legend-row {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		width: 100%;
		/* 高度用 flex 拉伸取（height:100% 在 auto 高父容器里取不到值，canvas 会塌陷） */
		align-self: stretch;
		min-height: 340px;
		gap: 26px;
	}
	/* 环画布：限宽限高决定环径 */
	.cust-ring-box {
		width: 100%;
		max-width: 280px;
		height: 210px;
		flex-shrink: 0;
	}
	/* 图例区：两行五列网格（10 个客户上排 5 个、下排 5 个），色点在上、客户名在下 */
	.cust-legend-col {
		display: grid;
		grid-template-columns: repeat(5, auto);
		gap: 12px 16px;
		justify-content: center;
	}
	.cust-legend-item {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		max-width: 70px;
	}
	.cust-legend-dot {
		width: 14px;
		height: 14px;
		border-radius: 50%;
		flex-shrink: 0;
	}
	.cust-legend-name {
		font-size: 13px;
		color: #1d2129;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 100%;
	}

	/* 产品排名标题竖条用绿色，与整体配色呼应 */
	.prod-card .uni-stat-card-header::before {
		background: #67c23a;
	}

	/* ========== 产品出库排名表格 ========== */
	.prod-table {
		margin-top: 8px;
	}
	/* 表头：灰底小字 */
	.prod-table-head,
	.prod-table-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 9px 12px;
	}
	.prod-table-head {
		background: #f5f7fa;
		border-radius: 6px;
		font-size: 12px;
		color: #86909c;
	}
	/* 数据行：分隔线 + 偶数行斑马纹 */
	.prod-table-row {
		font-size: 13px;
		color: #1d2129;
		border-bottom: 1px solid #f2f3f5;
	}
	.prod-table-row:nth-child(odd) {
		background: #fafbfc;
	}
	/* 列宽：排名窄列 / 名称弹性 / 条数右对齐 */
	.pt-idx {
		width: 36px;
		flex-shrink: 0;
		text-align: left;
	}
	.pt-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.pt-count {
		flex-shrink: 0;
		width: 72px;
		text-align: right;
		color: #606266;
		font-variant-numeric: tabular-nums;
	}
	/* 前三名序号：彩色加粗文字（原圆形徽章数字居中，与普通序号左对齐位置错位，改为纯文本统一对齐） */
	.pt-badge {
		font-size: 13px;
		font-weight: 600;
	}
	.pt-badge.top1 { color: #d48806; }
	.pt-badge.top2 { color: #909399; }
	.pt-badge.top3 { color: #b87333; }

	/* ========== 最新订单滚动通知 ========== */
	/* 单行滚动窗：高度固定一行（行高 34px），swiper vertical 逐条上滚 */
	.latest-swiper {
		height: 34px;
		margin-top: 4px;
	}
	.latest-empty {
		height: 34px;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.latest-row {
		height: 34px;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 0 4px;
		font-size: 13px;
		color: #1d2129;
		cursor: pointer;
	}
	.latest-status {
		width: 72px;
		flex-shrink: 0;
		display: flex;
		justify-content: flex-start;
	}
	.latest-badge {
		padding: 2px 10px;
		border-radius: 10px;
		font-size: 11px;
		white-space: nowrap;
	}
	/* 状态徽章配色（与出库订单页 st-* 同口径） */
	.st-wait { background: #f2f3f5; color: #86909c; }
	.st-confirm { background: #fdf0e0; color: #b88230; }
	.st-ship { background: #e8f3ff; color: #2979ff; }
	.st-shipped { background: #e8f7e8; color: #529b2e; }
	.st-done { background: #1d8c5d; color: #fff; font-weight: 600; }
	.st-cancel { background: #fef0f0; color: #f56c6c; }
	.st-other { background: #f2f3f5; color: #86909c; }
	.latest-no {
		width: 170px;
		flex-shrink: 0;
		font-family: 'SFMono-Regular', Consolas, monospace;
		font-variant-numeric: tabular-nums;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.latest-cust {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: #4e5969;
	}
	.latest-time {
		flex-shrink: 0;
		font-variant-numeric: tabular-nums;
		color: #86909c;
		font-size: 12px;
	}

	/* 柱状图容器（与左侧曲线图等高，保证并排时两卡齐平） */
	.cust-chart-box {
		height: 300px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	/* 提示条圆角，与卡片风格统一 */
	:deep(.uni-notice-bar) {
		border-radius: 10px;
	}

	/* ========== KPI 统计卡（4 列，窄屏自动换行堆叠） ========== */
	.kpi-row {
		display: flex;
		flex-wrap: wrap;
		gap: 16px;
	}

	.kpi-card {
		flex: 1 1 240px;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 20px 22px;
	}

	/* 图标底：圆角方 + 四种渐变色系 */
	.kpi-icon {
		width: 44px;
		height: 44px;
		border-radius: 10px;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.tone-blue {
		background: linear-gradient(135deg, #2979ff, #6aa1ff);
	}

	.tone-green {
		background: linear-gradient(135deg, #23b25f, #67c23a);
	}

	.tone-orange {
		background: linear-gradient(135deg, #ff9d00, #ffb64d);
	}

	.tone-purple {
		background: linear-gradient(135deg, #7d5fff, #a58bff);
	}

	/* 预警卡（缺货/需补货）：红色渐变图标底，与页面徽章红色体系一致 */
	.tone-red {
		background: linear-gradient(135deg, #f56c6c, #ff8f8f);
	}

	.kpi-meta {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.kpi-label {
		font-size: 12px;
		color: #909399;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.kpi-value-row {
		display: flex;
		align-items: baseline;
		gap: 4px;
		margin-top: 4px;
	}

	.kpi-value {
		font-size: 24px;
		font-weight: 700;
		color: #303133;
		font-family: 'DIN Alternate', 'Segoe UI', Arial, sans-serif;
	}

	.kpi-unit {
		font-size: 12px;
		color: #909399;
	}

	.kpi-delta {
		display: flex;
		align-items: center;
		gap: 2px;
		font-size: 12px;
		margin-top: 4px;
	}

	.kpi-delta.up {
		color: #67c23a;
	}

	.kpi-delta.down {
		color: #f56c6c;
	}

	/* 预警卡数值：红色大数字（与图标底、delta 同色系，整卡一致表达「需要处理」） */
	.kpi-value-warn {
		color: #f56c6c;
	}

	/* ========== 周期筛选下拉：紧凑胶囊、右对齐 ==========
	 * 组件根元素 .uni-stat__select 自带 width:100% + flex:1（即 flex-basis:0%，优先于
	 * width，会撑满标题栏剩余空间），必须用 flex:none 重置后宽度才生效 */
	.out-days-select {
		width: 78px;
		margin-left: auto;
		flex: none !important;
	}

	:deep(.out-days-select .uni-select) {
		height: 30px;
		padding: 0 8px;
		border-radius: 999px;
		border-color: #dcdfe6;
		font-size: 12px;
	}

	:deep(.out-days-select .uni-select__input-text) {
		font-size: 12px;
		color: #2979ff;
		font-weight: 600;
		text-align: center;
	}
</style>
