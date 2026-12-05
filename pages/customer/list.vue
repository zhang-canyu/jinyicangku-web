<template>
	<view class="page">
		<view class="page-container">
			<!-- 筛选卡：单行——搜索靠左弹性，新增客户靠右（与出库/入库订单页同布局） -->
			<view class="uni-stat--x p-m filter-bar">
				<view class="filter-item filter-grow">
					<text class="filter-label">搜索</text>
					<input class="filter-input" type="text" v-model="keyword" @confirm="onSearch"
						placeholder="姓名 / 公司 / 电话 / 地区" />
				</view>
				<view class="filter-item">
					<view class="filter-reset" @click="resetFilter">重置</view>
				</view>
				<view class="filter-item">
					<view class="filter-add" @click="openAdd">＋ 新增客户</view>
				</view>
			</view>

			<!-- 8 列主表（dict-manage 云对象服务端搜索 + 分页） -->
			<view class="uni-stat--x p-m table-card">
				<view v-if="list.length" class="od-table">
					<view class="od-row od-head">
						<text class="od-name">姓名</text>
						<text class="od-company">公司</text>
						<text class="od-phone">电话</text>
						<text class="od-region">地区</text>
						<text class="od-addr">收货地址</text>
						<text class="od-count">订单数</text>
						<text class="od-last">最近下单</text>
						<text class="od-act">操作</text>
					</view>
					<view v-for="c in list" :key="c.id" class="od-row">
						<text class="od-name od-link" @click="openEdit(c)">{{ c.name || '—' }}</text>
						<text class="od-company">{{ c.company || '—' }}</text>
						<text class="od-phone">{{ c.phone || '—' }}</text>
						<text class="od-region">{{ c.region || '—' }}</text>
						<text class="od-addr">{{ c.address || '—' }}</text>
						<text class="od-count" :class="{ 'od-count-active': c.orderCount > 0 }">{{ c.orderCount || 0 }}</text>
						<text class="od-last">{{ c.lastOrder || '—' }}</text>
						<text class="od-act">
							<view class="op-cell">
								<text class="op-btn" @click="openEdit(c)">编辑</text>
								<text class="op-btn op-btn-danger" @click="confirmRemove(c)">删除</text>
							</view>
						</text>
					</view>
				</view>
				<view v-else class="table-empty">
					<text>{{ loading ? '加载中…' : (emptyText || '暂无客户') }}</text>
				</view>
			</view>

			<view class="uni-pagination-box" v-if="pagination.count > pagination.size">
				<uni-pagination show-icon :page-size="pagination.size"
					v-model="pagination.current" :total="pagination.count" @change="onPageChanged" />
			</view>
		</view>

		<!-- 新增 / 编辑客户弹窗（与面料管理页 edit-card 同款交互） -->
		<uni-popup ref="editPopup" type="center" :mask-click="false">
			<view class="edit-card">
				<view class="edit-title">{{ editMode === 'add' ? '新增客户' : '编辑客户' }}</view>
				<view class="edit-sub">姓名必填，其余字段可留空</view>
				<view class="edit-fields">
					<view class="edit-field">
						<text class="edit-field-label">姓名</text>
						<input class="edit-input edit-input-inline" type="text" v-model="editForm.name"
							placeholder="如：张三" :focus="editFocus" @confirm="submitEdit" />
					</view>
					<view class="edit-field">
						<text class="edit-field-label">电话</text>
						<input class="edit-input edit-input-inline" type="text" v-model="editForm.phone"
							placeholder="手机 / 座机" />
					</view>
					<view class="edit-field">
						<text class="edit-field-label">公司</text>
						<input class="edit-input edit-input-inline" type="text" v-model="editForm.company"
							placeholder="公司名称" />
					</view>
					<view class="edit-field">
						<text class="edit-field-label">地区</text>
						<input class="edit-input edit-input-inline" type="text" v-model="editForm.region"
							placeholder="如：广东 广州" />
					</view>
					<view class="edit-field">
						<text class="edit-field-label">收货地址</text>
						<input class="edit-input edit-input-inline" type="text" v-model="editForm.address"
							placeholder="详细收货地址" />
					</view>
					<view class="edit-field edit-field-top">
						<text class="edit-field-label">备注</text>
						<textarea class="edit-textarea" v-model="editForm.remark" placeholder="备注信息（选填）"
							:maxlength="200" auto-height />
					</view>
				</view>
				<view class="edit-ops">
					<button class="btn-plain" @click="closeEdit">取消</button>
					<button class="btn-primary btn-edit-ok" :class="{ disabled: !editForm.name.trim() }"
						@click="submitEdit">确定</button>
				</view>
			</view>
		</uni-popup>
	</view>
</template>

<script>
/* 客户管理：搜索 + 分页列表 + 新增/编辑/删除
 * 数据全部走 dict-manage 云对象（customer 集合；schema 客户端直连权限已全关）：
 *   customerList / customerAdd / customerUpdate / customerRemove
 * 权限（后端校验）：管理员增删改；营业员可增改、不可删；仓管只读
 * customerList 返回 { list, total, hasMore }，分页显示真实总数 */
const dictCo = uniCloud.importObject('dict-manage', { customUI: true })

const PAGE_SIZE = 20

export default {
	data() {
		return {
			list: [],
			loading: false,
			emptyText: '',
			hasLoaded: false,
			keyword: '',
			pagination: { current: 1, size: PAGE_SIZE, count: 0 },
			/* ── 新增/编辑弹窗 ── */
			editMode: '',            // '' | 'add' | 'edit'
			editId: '',
			editForm: { name: '', phone: '', company: '', region: '', address: '', remark: '' },
			editFocus: false,
			editSaving: false,
		}
	},
	onLoad(options = {}) {
		if (options.keyword) {
			this.keyword = String(options.keyword)
		}
		this.load(true)
	},
	onShow() {
		// 从其他页面返回时静默刷新（如出库单新建客户后回来）
		if (this.hasLoaded) this.load(false)
	},
	methods: {
		async load(reset = true) {
			if (reset) this.pagination.current = 1
			this.loading = true
			if (!this.hasLoaded) this.emptyText = '加载中…'
			try {
				const res = await dictCo.customerList({
					keyword: this.keyword.trim(),
					page: this.pagination.current,
					pageSize: this.pagination.size,
				})
				if (res && res.code === 0) {
					const data = res.data || {}
					this.list = data.list || []
					/* 云端返回符合当前筛选条件的真实总数（含未翻到的页） */
					this.pagination.count = data.total || 0
					this.emptyText = this.list.length === 0 ? '暂无客户' : ''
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
		onSearch() { this.load(true) },
		resetFilter() {
			this.keyword = ''
			this.load(true)
		},
		onPageChanged(e) {
			this.pagination.current = e.current || 1
			this.load(false)
		},

		/* ── 新增 / 编辑弹窗 ── */
		openAdd() {
			this.editMode = 'add'
			this.editId = ''
			this.editForm = { name: '', phone: '', company: '', region: '', address: '', remark: '' }
			this.openPopup()
		},
		openEdit(c) {
			this.editMode = 'edit'
			this.editId = c.id
			this.editForm = {
				name: c.name || '',
				phone: c.phone || '',
				company: c.company || '',
				region: c.region || '',
				address: c.address || '',
				remark: c.remark || '',
			}
			this.openPopup()
		},
		openPopup() {
			this.$refs.editPopup.open()
			// 等弹窗渲染完成再聚焦（uni-popup 动画期间 focus 会失效）
			this.editFocus = false
			setTimeout(() => { this.editFocus = true }, 250)
		},
		closeEdit() {
			this.$refs.editPopup.close()
			this.editMode = ''
		},
		async submitEdit() {
			const name = String(this.editForm.name || '').trim()
			if (!name) {
				uni.showToast({ title: '请填写客户姓名', icon: 'none' })
				return
			}
			if (this.editSaving) return
			this.editSaving = true
			try {
				const res = this.editMode === 'add'
					? await dictCo.customerAdd({ ...this.editForm, name })
					: await dictCo.customerUpdate({ id: this.editId, ...this.editForm, name })
				if (res && res.code === 0) {
					this.closeEdit()
					uni.showToast({ title: this.editMode === 'add' ? '已新增' : '已保存', icon: 'success' })
					this.load(this.editMode === 'add')
				} else {
					uni.showToast({ title: (res && res.message) || '保存失败', icon: 'none' })
				}
			} catch (e) {
				uni.showToast({ title: (e && e.message) || '保存失败', icon: 'none' })
			} finally {
				this.editSaving = false
			}
		},

		/* ── 删除（后端校验：有出库单引用时拒绝；非管理员直接拒绝） ── */
		confirmRemove(c) {
			uni.showModal({
				title: '删除客户',
				content: `确认删除客户「${c.name}」？删除后不可恢复。`,
				confirmText: '删除',
				success: async (m) => {
					if (!m.confirm) return
					try {
						const res = await dictCo.customerRemove({ id: c.id })
						if (res && res.code === 0) {
							uni.showToast({ title: '已删除', icon: 'success' })
							this.load(false)
						} else {
							uni.showToast({ title: (res && res.message) || '删除失败', icon: 'none' })
						}
					} catch (e) {
						uni.showToast({ title: (e && e.message) || '删除失败', icon: 'none' })
					}
				},
			})
		},
	},
}
</script>

<style lang="scss" scoped>
/* ========== 客户管理页（与出库/入库订单页同款设计体系） ========== */
.page-container {
	padding: 16px;
}

/* ── 筛选卡：单行——搜索弹性靠左，重置/新增靠右 ── */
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
.filter-grow {
	flex: 1;
	max-width: 360px;
	min-width: 220px;
}
.filter-label {
	font-size: 13px;
	color: #4e5969;
	flex-shrink: 0;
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
.filter-reset {
	height: 32px;
	line-height: 32px;
	padding: 0 16px;
	font-size: 13px;
	color: #4e5969;
	background: #f5f7fa;
	border-radius: 4px;
	cursor: pointer;
	transition: background 0.15s ease;
}
.filter-reset:hover { background: #eceff3; }
/* 新增客户：主色实底（页面上唯一的主动作） */
.filter-add {
	height: 32px;
	line-height: 32px;
	padding: 0 16px;
	font-size: 13px;
	font-weight: 600;
	color: #fff;
	background: #2979ff;
	border-radius: 4px;
	cursor: pointer;
	transition: background 0.15s ease;
}
.filter-add:hover { background: #1a6ae8; }

/* ── 8 列自绘表格（订单页同款：灰底圆角表头 + 斑马纹 + 等宽数字列） ── */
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
.od-name {
	width: 110px;
	flex-shrink: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.od-link {
	color: #2979ff;
	cursor: pointer;
}
.od-company {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: #4e5969;
}
.od-phone {
	width: 130px;
	flex-shrink: 0;
	font-variant-numeric: tabular-nums;
	color: #4e5969;
}
.od-region {
	width: 110px;
	flex-shrink: 0;
	color: #4e5969;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.od-addr {
	flex: 1.4;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: #4e5969;
}
.od-count {
	width: 80px;
	flex-shrink: 0;
	text-align: right;
	font-variant-numeric: tabular-nums;
	color: #606266;
}
/* 有订单的客户：数字加粗深色，一眼识别活跃客户 */
.od-count-active {
	font-weight: 600;
	color: #1d2129;
}
.od-last {
	width: 100px;
	flex-shrink: 0;
	text-align: center;
	font-variant-numeric: tabular-nums;
	color: #4e5969;
}
.od-act {
	width: 120px;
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
/* 删除：红色描边（危险动作与查看/编辑色彩区分） */
.op-btn-danger {
	border-color: #f56c6c;
	color: #f56c6c;
}
.op-btn-danger:hover {
	color: #fff;
	background: #f56c6c;
}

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

/* ── 新增/编辑弹窗（与面料管理页 edit-card 同款） ── */
.edit-card {
	width: 460px;
	max-width: 88vw;
	background: #fff;
	border-radius: 10px;
	box-shadow: 0 8px 40px rgba(0, 0, 0, 0.14);
	padding: 24px 24px 20px;
}
.edit-title {
	font-size: 16px;
	font-weight: 600;
	color: #303133;
}
.edit-sub {
	margin-top: 6px;
	font-size: 12px;
	color: #909399;
}
.edit-fields {
	display: flex;
	flex-direction: column;
	gap: 12px;
	margin: 16px 0 20px;
}
.edit-field {
	display: flex;
	align-items: center;
	gap: 12px;
}
/* 备注行：textarea 顶部对齐 */
.edit-field-top {
	align-items: flex-start;
}
.edit-field-label {
	flex-shrink: 0;
	width: 62px;
	font-size: 13px;
	color: #606266;
	text-align: right;
}
.edit-input {
	width: auto;
	height: 38px;
	padding: 0 12px;
	border: 1px solid #dcdfe6;
	border-radius: 6px;
	font-size: 14px;
	color: #303133;
	transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.edit-input:focus {
	border-color: #2979ff;
}
.edit-input-inline {
	flex: 1;
	min-width: 0;
}
.edit-textarea {
	flex: 1;
	min-height: 60px;
	padding: 8px 12px;
	border: 1px solid #dcdfe6;
	border-radius: 6px;
	font-size: 14px;
	color: #303133;
	line-height: 1.5;
	transition: border-color 0.15s ease;
}
.edit-textarea:focus {
	border-color: #2979ff;
}
.edit-ops {
	display: flex;
	justify-content: flex-end;
	gap: 10px;
}
.btn-primary {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	height: 36px;
	padding: 0 18px;
	background: #2979ff;
	color: #fff;
	font-size: 14px;
	font-weight: 500;
	border: none;
	border-radius: 6px;
	cursor: pointer;
	transition: background 0.15s ease;
	line-height: 36px;
	margin: 0;
}
.btn-primary.disabled {
	opacity: 0.5;
	pointer-events: none;
}
.btn-plain {
	height: 36px;
	padding: 0 18px;
	background: #fff;
	color: #606266;
	font-size: 14px;
	border: 1px solid #dcdfe6;
	border-radius: 6px;
	cursor: pointer;
	transition: all 0.15s ease;
	line-height: 34px;
	margin: 0;
}
.btn-plain:hover { color: #2979ff; border-color: #2979ff; }
.btn-edit-ok {
	height: 36px;
	line-height: 36px;
	font-size: 14px;
	padding: 0 18px;
}
</style>
