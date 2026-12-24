<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { api } from '../api'
import type { LogEntry } from '../../shared/types'
import Icon from './Icon.vue'
import SentMailModal from './SentMailModal.vue'

const emit = defineEmits<{ (e: 'error', message: string): void }>()
type History = Awaited<ReturnType<typeof api.history>>
type Batch = History['batches'][number]
type Detail = Awaited<ReturnType<typeof api.detail>>
const history = ref<History>()
const detail = ref<Detail>()
const selected = ref('')
const tab = ref<'batches' | 'audit'>('batches')
const attempts = ref(false)
const busy = ref(false)
const error = ref('')
const month = ref('')
const kind = ref('')
const stage = ref('')
const keyword = ref('')
const person = ref('')
const result = ref('')
const auditSearch = ref('')
const related = ref('')
const auditDate = ref('')
const page = ref(1)
const batchPage = ref(1)
const mailId = ref('')
const reconciling = ref('')
const reconcileNotice = ref('')
const tableArea = ref<HTMLElement>()
const size = 12
const states = {
  success: '已发送',
  failed: '发送失败',
  unknown: '待核对',
  sending: '发送中',
  none: '无发送记录',
}
const all = computed(() => history.value?.batches ?? [])
const lookup = computed(() => new Map(all.value.map((b) => [b.id, b])))
const current = computed(() => lookup.value.get(selected.value))
const matches = (q: string, value: string) => value.toLowerCase().includes(q.trim().toLowerCase())
const date = (time: string) => (time ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '—')
const period = (b: Batch) => (b.month || '月份未指定') + ' · ' + b.kind + ' · V' + b.version
const code = (id: string) => id?.slice(0, 8) || '—'
function status(b: Batch) {
  if (b.sending) return '发送中'
  if (b.failed + b.uncertain) return '需处理'
  if (b.sent && b.sent === b.count) return '全部已发送'
  if (b.sent) return '部分已发送'
  return b.approved ? '已确认' : '草稿'
}
const batches = computed(() =>
  all.value.filter(
    (b) =>
      (!month.value || month.value === b.month) &&
      (!kind.value || kind.value === b.kind) &&
      (!stage.value || stage.value === status(b)) &&
      matches(keyword.value, [b.source, b.id].join(' ')),
  ),
)
const kinds = computed(() => [...new Set(all.value.map((b) => b.kind))])
function reset() {
  month.value = ''
  kind.value = ''
  stage.value = ''
  keyword.value = ''
}
function employeeKey(e: { empNo?: string; name: string; email: string }) {
  return e.empNo ? 'no:' + e.empNo : JSON.stringify([e.name, e.email])
}
const rows = computed(() => {
  if (!detail.value) return []
  const latest = new Map<string, LogEntry>()
  for (const l of detail.value.logs) {
    const key = employeeKey(l)
    if (!latest.has(key)) latest.set(key, l)
  }
  return detail.value.employees.map((e) => ({ ...e, log: latest.get(employeeKey(e)) }))
})
function include(e: { empNo?: string; name: string; email: string }, log?: LogEntry) {
  return (
    (!result.value || result.value === (log?.status ?? 'none')) &&
    matches(person.value, [e.empNo, e.name, e.email, log?.error, log?.messageId].join(' '))
  )
}
const employees = computed(() => rows.value.filter((e) => include(e, e.log)))
const logs = computed(() => detail.value?.logs.filter((l) => include(l, l)) ?? [])
const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
function amount(text: string) {
  const value = text.replace(/[,\s¥￥]/g, '')
  return value && Number.isFinite(Number(value)) ? money.format(Number(value)) : text || '—'
}
const operations: Record<string, string> = {
  'POST /auth/login': '登录请求',
  'POST /auth/logout': '退出登录',
  'PUT /settings': '保存邮件设置',
  'POST /settings/test': '发送测试邮件',
  'POST /import': '导入工资表',
  'DELETE /employees': '移除当前工资表',
  'DELETE /contacts': '删除员工档案',
  'POST /contacts': '维护员工资料',
  'POST /departments': '维护部门',
  'POST /contacts/import': '导入通讯录',
  'POST /employees/bind': '修改收件邮箱',
  'POST /employees/resolve': '重新匹配邮箱',
  'POST /simulate':'模拟发送',
    'POST /test-slip':'测试单人工资条',
    'POST /send': '提交发送任务',
  'POST /batch': '保存或确认工资批次',
  'POST /reconcile': '核对发送结果',
  'PUT /schedule': '修改预约',
  'POST /schedule/run': '立即执行预约',
}
function describe(raw: string) {
  const match = raw.match(/^([A-Z]+ \/\S+) (\d{3})$/)
  if (!match)
    return raw.replace(
      /^人工核对 (\S+) (success|failed)$/,
      (_, id, s) => '人工核对 ' + code(id) + (s === 'success' ? ' · 已发送' : ' · 未发送'),
    )
  const action = operations[match[1]] || (match[1].endsWith('/cancel') ? '中止发送' : match[1])
  return action + (Number(match[2]) >= 400 ? ' · 请求失败 (' + match[2] + ')' : '')
}
const audits = computed(() =>
  (history.value?.audit ?? [])
    .map((a) => {
      const b = lookup.value.get(a.batch)
      const title = b ? period(b) : ''
      const label = describe(a.action)
      return { ...a, title, label }
    })
    .filter(
      (a) =>
        (!related.value || a.batch === related.value) &&
        (!auditDate.value || new Date(a.time).toLocaleDateString('sv-SE') === auditDate.value) &&
        matches(auditSearch.value, [a.actor, a.action, a.label, a.title, a.batch].join(' ')),
    ),
)
const listMode = computed(() => tab.value === 'batches' && !selected.value)
const total = computed(() =>
  tab.value === 'audit'
    ? audits.value.length
    : listMode.value
      ? batches.value.length
      : attempts.value
        ? logs.value.length
        : employees.value.length,
)
const pages = computed(() => Math.max(1, Math.ceil(total.value / size)))
const number = computed({
  get: () => (listMode.value ? batchPage.value : page.value),
  set: (n: number) => {
    if (listMode.value) batchPage.value = n
    else page.value = n
  },
})
function slice<T>(items: T[]) {
  return items.slice((number.value - 1) * size, number.value * size)
}
watch([number, month, kind, stage, keyword, person, result, attempts, related, auditSearch, auditDate], () => {
  tableArea.value?.scrollTo(0, 0)
})
function filterPeople(status: string) {
  attempts.value = false
  person.value = ''
  result.value = status
}
function showAttempts() {
  attempts.value = true
  result.value = ''
}
watch([month, kind, stage, keyword], () => (batchPage.value = 1))
watch([person, result, attempts, related, auditSearch, auditDate, tab], () => (page.value = 1))
watch(pages, (n) => {
  if (number.value > n) number.value = n
})
let request = 0
async function load(id = selected.value) {
  const token = ++request
  busy.value = true
  error.value = ''
  try {
    const [h, d] = await Promise.all([api.history(), id ? api.detail(id) : undefined])
    if (token !== request) return
    history.value = h
    detail.value = d
  } catch (e: any) {
    if (token === request) {
      error.value = e.message
      emit('error', e.message)
    }
  } finally {
    if (token === request) busy.value = false
  }
}
function view(id = '') {
  reconcileNotice.value = ''
  selected.value = id
  tab.value = 'batches'
  page.value = 1
  person.value = result.value = ''
  attempts.value = false
  detail.value = undefined
  if (id) void load(id)
  else if (busy.value) void load('')
  window.scrollTo(0, 0)
}
async function reconcile(log: LogEntry, status: 'success' | 'failed') {
  const batchId = selected.value
  if (reconciling.value || log.status !== 'unknown' ||
      !confirm(`已核对发件服务器记录？将 ${log.name}（${log.email}）的这次发送标记为${status === 'success' ? '已提交' : '未提交'}。`)) return
  reconciling.value = log.id
  reconcileNotice.value = ''
  try {
    await api.reconcileArchived(batchId, log.id, status)
    if (selected.value === batchId) {
      reconcileNotice.value = '发送结果已核对，操作已记入原批次。'
      await load(batchId)
    }
  } catch (e: any) {
    emit('error', e.message)
  } finally {
    reconciling.value = ''
  }
}
function audit(id = '') {
  related.value = id
  selected.value = ''
  auditSearch.value = auditDate.value = ''
  tab.value = 'audit'
  window.scrollTo(0, 0)
}
onMounted(() => load())
</script>

<template>
  <section class="card archive">
    <div class="bar">
      <div class="switch">
        <button :class="{ chosen: tab === 'batches' }" @click="view()">
          <Icon name="history" />工资历史
        </button>
        <button :class="{ chosen: tab === 'audit' }" @click="audit()"><Icon name="logs" />操作记录</button>
      </div>
      <button class="btn sm" :disabled="busy" @click="load()">
        <Icon name="refresh" :size="15" />{{ busy ? '加载中…' : '刷新' }}
      </button>
    </div>
    <p v-if="error" class="alerts" role="alert">{{ error }}，请刷新重试。</p>
    <div v-else-if="busy" class="empty" role="status">正在读取记录…</div>
    <template v-else-if="history">
      <template v-if="listMode">
        <div class="toolbar">
          <label class="search"
            ><Icon name="search" :size="16" /><input
              v-model="keyword"
              type="text"
              placeholder="搜索文件名或批次编号"
          /></label>
          <input type="month" aria-label="工资月份" v-model="month" />
          <select v-model="kind" aria-label="工资类型">
            <option value="">全部类型</option>
            <option v-for="k in kinds" :key="k">{{ k }}</option>
          </select>
          <select v-model="stage" aria-label="批次状态">
            <option value="">全部状态</option>
            <option v-for="s in ['需处理', '全部已发送', '部分已发送', '发送中', '已确认', '草稿']" :key="s">
              {{ s }}
            </option>
          </select>
          <button class="text-btn" @click="reset">重置筛选</button>
          <span class="spacer" /><span class="muted">共 {{ batches.length }} 个批次</span>
        </div>
        <p class="note">
          每份工资条独立保存；同一工资条重复载入会复用原批次。发送进度按本批次内每人的最近一次结果统计，不包含其他批次的发送记录。
        </p>
        <div v-if="batches.length" class="table-wrap" ref="tableArea">
          <table class="grid">
            <thead>
              <tr>
                <th>工资月份 / 类型</th>
                <th>来源文件 / 导入时间</th>
                <th>员工人数</th>
                <th>已发送人数</th>
                <th>批次状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="b in slice(batches)" :key="b.id">
                <td>
                  <b>{{ b.month || '未指定月份' }}</b
                  ><small>{{ b.kind }} · V{{ b.version }}</small>
                </td>
                <td>
                  <span class="file" :title="b.source">{{ b.source || '—' }}</span
                  ><small>{{ date(b.time) }} · {{ code(b.id) }}</small>
                </td>
                <td>{{ b.count }} 人</td>
                <td>
                  <b>{{ b.sent }}</b> / {{ b.count }}
                  <div class="meter">
                    <span :style="{ width: (b.count ? (100 * b.sent) / b.count : 0) + '%' }" />
                  </div>
                </td>
                <td>
                  <span
                    class="badge"
                    :class="
                      b.failed + b.uncertain
                        ? 'failed'
                        : b.sending
                          ? 'warn'
                          : b.sent === b.count && b.sent
                            ? 'success'
                            : 'pending'
                    "
                    >{{ status(b) }}</span
                  >
                  <small v-if="b.failed + b.uncertain">{{ b.failed }} 失败 · {{ b.uncertain }} 待核对</small>
                </td>
                <td><button class="btn sm" @click="view(b.id)">查看明细</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="empty">
          <Icon name="inbox" :size="38" />{{
            all.length
              ? '没有符合条件的批次，请调整筛选条件'
              : '暂无工资历史。发送工资条后，批次会自动保存在这里。'
          }}
        </div>
      </template>
      <template v-else-if="tab === 'audit'">
        <div class="toolbar">
          <label class="search"
            ><Icon name="search" :size="16" /><input
              v-model="auditSearch"
              type="text"
              placeholder="搜索操作、来源或批次"
          /></label>
          <input type="date" aria-label="操作日期" v-model="auditDate" />
          <select v-model="related" aria-label="关联批次">
            <option value="">全部批次</option>
            <option v-for="b in all" :key="b.id" :value="b.id">{{ period(b) }} · {{ code(b.id) }}</option>
          </select>
          <button class="text-btn" @click="audit()">重置筛选</button>
        </div>
        <p class="note">显示最近 500 条操作。来源为请求地址或定时任务。点击操作名称可查看原始记录。</p>
        <div v-if="audits.length" class="table-wrap" ref="tableArea">
          <table class="grid">
            <thead>
              <tr>
                <th>操作时间</th>
                <th>操作内容</th>
                <th>来源</th>
                <th>关联批次</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(a, i) in slice(audits)" :key="number + '-' + i + '-' + a.time">
                <td>{{ date(a.time) }}</td>
                <td class="wrap">
                  <details>
                    <summary>{{ a.label }}</summary>
                    <code>{{ a.action }}</code>
                  </details>
                </td>
                <td>{{ a.actor === 'scheduler' ? '定时任务' : a.actor }}</td>
                <td>
                  <button v-if="a.title" class="text-btn" @click="view(a.batch)">
                    {{ a.title }} · {{ code(a.batch) }}</button
                  ><span v-else>{{ code(a.batch) }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="empty">未找到操作记录</div>
      </template>
      <template v-else-if="current && detail">
        <div class="bar">
          <button class="text-btn" @click="view()">← 返回工资历史</button>
          <button class="text-btn" @click="audit(current.id)">查看本批次操作记录 →</button>
        </div>
        <div class="overview">
          <h3>{{ period(current) }}</h3>
          <div class="muted">
            {{ current.source }} · {{ date(current.time) }} 导入 · 编号 {{ code(current.id) }}
          </div>
          <div class="counts">
            <b>共 {{ current.count }} 人</b><span>已发送 {{ current.sent }}</span
            ><button v-if="current.failed" class="badge failed" @click="filterPeople('failed')">查看失败 {{ current.failed }} 人</button
            ><button v-if="current.uncertain" class="badge warn" @click="filterPeople('unknown')">查看待核对 {{ current.uncertain }} 人</button
            ><span v-if="current.sending">发送中 {{ current.sending }}</span>
          </div>
        </div>
        <div class="toolbar">
          <div class="switch">
            <button :class="{ chosen: !attempts }" @click="attempts = false">员工明细</button>
            <button
              :class="{ chosen: attempts }"
              @click="showAttempts"
            >
              发送记录 ({{ detail.logs.length }})
            </button>
          </div>
          <span class="spacer" />
          <label class="search"
            ><Icon name="search" :size="16" /><input
              type="text"
              v-model="person"
              placeholder="搜索工号、姓名或邮箱"
          /></label>
          <button v-if="person || result" class="text-btn" @click="person = result = ''">重置筛选</button>
          <select aria-label="发送结果" v-model="result">
            <option value="">全部结果</option>
            <template v-for="(label, key) in states" :key="key"
              ><option v-if="key !== 'none' || !attempts" :value="key">{{ label }}</option></template
            >
          </select>
        </div>
        <p class="note">
          {{
            attempts ? '保留每一次发送尝试，包括重发。' : '每人显示本批次最近一次发送结果。'
          }}已发送表示邮件服务器已接受，仍可能退信。
        </p>
        <p v-if="reconcileNotice" class="note" role="status">{{ reconcileNotice }}</p>
        <div v-if="total" class="table-wrap" ref="tableArea">
          <table class="grid detail">
            <thead>
              <tr>
                <th>员工 / 工号 / 邮箱</th>
                <th v-if="!attempts" style="width: 110px">实发金额（元）</th>
                <th style="width: 130px">结果</th>
                <th>原因 / 邮件编号</th>
                <th style="width: 170px">操作 / 已发送内容</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(e, i) in attempts
                  ? slice(logs).map((l) => ({ ...l, log: l, total: '' }))
                  : slice(employees)"
                :key="i"
              >
                <td data-label="员工">
                  <b>{{ e.name }}</b
                  ><small>{{ e.empNo || '—' }} · {{ e.email || '未填写邮箱' }}</small>
                </td>
                <td v-if="!attempts" data-label="实发金额" class="num">
                  {{ amount(e.total) }}
                </td>
                <td data-label="结果">
                  <span
                    class="badge"
                    :class="
                      e.log?.status === 'success'
                        ? 'success'
                        : e.log?.status === 'failed'
                          ? 'failed'
                          : e.log
                            ? 'warn'
                            : 'pending'
                    "
                    >{{ states[e.log?.status ?? 'none'] }}</span
                  >
                  <small v-if="e.log">{{ date(e.log.time) }}</small>
                </td>
                <td data-label="原因 / 邮件编号" class="wrap">{{ e.log?.error || e.log?.messageId || '—' }}</td>
                <td data-label="操作 / 已发送内容" class="mail-cell">
                  <template v-if="e.log?.status === 'unknown'">
                    <button class="text-btn" :disabled="!!reconciling || busy" @click="reconcile(e.log, 'success')">已核实提交</button>
                    <button class="text-btn" :disabled="!!reconciling || busy" @click="reconcile(e.log, 'failed')">已核实未提交</button>
                  </template>
                  <button v-else-if="e.log?.hasMail" class="btn sm mail-btn" @click="mailId = e.log.id">
                    查看已发内容
                  </button>
                  <small v-else-if="e.log?.status === 'success'">未保存邮件快照</small>
                  <span v-else class="muted">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="empty">
          {{ attempts && !detail.logs.length ? '本批次暂无发送记录' : '没有符合条件的人员或记录' }}
        </div>
      </template>
      <div class="bar footer">
        <span class="mini muted" :title="history.backup"
          >最近备份 {{ history.backup.replace('salary-', '').replace('.sqlite', '') }} · 保留最近 14 份</span
        >
        <div v-if="total" class="pager">
          <span>共 {{ total }} 条</span
          ><button class="btn sm" :disabled="number <= 1" @click="number--">上一页</button>
          <span>{{ number }} / {{ pages }}</span
          ><button class="btn sm" :disabled="number >= pages" @click="number++">下一页</button>
        </div>
      </div>
    </template>
    <SentMailModal v-if="mailId" :log-id="mailId" @close="mailId = ''" />
  </section>
</template>
<style scoped>
.bar,
.pager,
.switch,
.switch button,
.counts {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.bar {
  justify-content: space-between;
  margin-bottom: 20px;
}
.switch {
  background: #eff4f6;
  border-radius: 10px;
  padding: 4px;
  gap: 2px;
}
.switch button {
  background: none;
  border: none;
  padding: 8px 15px;
  color: var(--muted);
  border-radius: 7px;
  gap: 6px;
  font-size: 14px;
}
.switch .chosen {
  color: var(--primary);
  background: white;
  box-shadow: 0 1px 4px #152f4714;
  font-weight: 600;
}
.archive .text-btn {
  color: var(--primary);
}
.archive .mail-btn {
  color: var(--primary);
  border-color: #bfe3dc;
  background: #f2fbf9;
}
.archive .mail-btn:hover {
  background: #e4f7f2;
}
.archive td small {
  overflow-wrap: anywhere;
}
.note,
small,
.pager,
.muted {
  color: var(--muted);
  font-size: 12px;
}
small {
  display: block;
  margin-top: 4px;
}
input[type='date'] {
  border: 1px solid var(--border);
  padding: 7px 9px;
  font: inherit;
  border-radius: 8px;
}
.meter {
  width: 105px;
  height: 5px;
  background: #e7eef0;
  border-radius: 6px;
  margin-top: 6px;
  overflow: hidden;
}
.meter span {
  display: block;
  height: 100%;
  background: var(--primary);
}
.file {
  display: block;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.archive td.wrap {
  min-width: 130px;
  max-width: 320px;
  overflow-wrap: anywhere;
  white-space: normal;
}
.archive .detail th,
.archive .detail td {
  padding: 10px 8px;
}
.archive .detail td.mail-cell small {
  margin-top: 0;
}
.wrap summary {
  color: var(--text);
}
.wrap code {
  color: var(--muted);
  font-size: 12px;
}
.overview {
  background: #f2faf8;
  padding: 18px 20px;
  margin-bottom: 20px;
  border-radius: 10px;
  overflow-wrap: anywhere;
}
.overview h3 {
  margin: 0 0 6px;
}
.counts button { border: none }
.counts {
  margin-top: 14px;
  gap: 16px;
  font-size: 13px;
}
.footer {
  margin: 18px 0 0;
}
@media (max-width: 860px) {
  .archive .detail thead {
    display: none;
  }
  .archive .detail,
  .archive .detail tbody,
  .archive .detail tr,
  .archive .detail td {
    display: block;
    width: 100%;
  }
  .archive .detail tr {
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
  }
  .archive .detail td {
    border: 0;
    padding: 4px 0;
    white-space: normal;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px 10px;
  }
  .archive .detail td::before {
    content: attr(data-label);
    flex: none;
    width: 104px;
    color: var(--muted);
    font-size: 12px;
  }
  .archive .detail td.wrap {
    min-width: 0;
    max-width: none;
  }
  .archive .detail td.mail-cell .mail-btn {
    margin-top: 0;
  }
}
@media (max-width: 600px) {
  .switch button {
    padding: 7px 9px;
    font-size: 13px;
  }
  .archive .toolbar .spacer {
    display: none;
  }
  .archive .table-wrap {
    max-height: 56vh;
  }
  .archive table tr > *:last-child:has(.btn) {
    position: sticky;
    right: 0;
    background: white;
  }
}
</style>
