<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import { api, req } from '../api'
import type { View } from '../../shared/attendance'
import { profileFor, type PayrollRun, type SalaryProfile } from '../../shared/salary'
import type { AnnualQuotaSummary, LeaveList, LeaveRequest } from '../../shared/leave'
import type { Directory } from '../../shared/types'
import Icon from './Icon.vue'

const props = defineProps<{ role: string; employeeId?: string; employeeName?: string }>()
const emit = defineEmits<{
  (e: 'navigate', tab: 'home' | 'myattendance' | 'leave' | 'contacts' | 'attendance' | 'payroll' | 'send', runId?:string, subpage?: 'salary' | 'review'): void
}>()
const month = defineModel<string>('month', { required: true })
type TodayInfo = {
  date: string
  workday: boolean
  leave: { type: string; hours: number }[]
  rules: { start: string; lunch: string; resume: string; end: string }
}
const employeeMonths = ref<string[]>([])
const todayInfo = ref<TodayInfo>()
const myRequests = ref<LeaveRequest[]>([])
const annualQuota = ref<AnnualQuotaSummary | null>(null)
const now = new Date(Date.now() + 8 * 3600000)
const today = now.toISOString().slice(0, 10)
const greeting = computed(() => {
  const h = now.getUTCHours()
  return h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好'
})
const pendingCount = computed(() => myRequests.value.filter(r => r.status === 'pending').length)
const cancelPendingCount = computed(() => myRequests.value.filter(r => r.status === 'cancel_pending').length)
const recentRequests = computed(() =>
  myRequests.value.slice().sort((a, b) =>
    (b.history.at(-1)?.at || b.from).localeCompare(a.history.at(-1)?.at || a.from)).slice(0, 2),
)
const leaveStatus: Record<LeaveRequest['status'], string> = {
  pending: '待审批', approved: '已批准', rejected: '已驳回', withdrawn: '已撤回',
  cancel_pending: '撤销待审批', cancelled: '已撤销',
}
const currentMonth = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)
const loading = ref(true)
const error = ref('')
const attendance = ref<View>()
const runs = ref<PayrollRun[]>([])
const progress = ref<Awaited<ReturnType<typeof api.payrollProgress>>>([])
const leaveData = ref<LeaveList>({ hasApprovalAccess: false, isBackupApprover: false, annualQuota: null, requests: [], historical: [] })
const directory = ref<Directory>()
const profiles = ref<SalaryProfile[]>([])

function changeMonth(e: Event) {
  const m = (e.target as HTMLInputElement).value
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(m)) return
  month.value = m
}
async function loadEmployee() {
  loading.value = true
  error.value = ''
  try {
    const [m, r, q] = await Promise.all([
      req<{ months: string[]; today: TodayInfo }>('/api/leave/my-attendance'),
      req<{ requests: LeaveRequest[] }>('/api/leave/requests'),
      req<{ year: string; mine: AnnualQuotaSummary | null }>('/api/leave/quota'),
    ])
    employeeMonths.value = m.months
    todayInfo.value = m.today
    myRequests.value = r.requests.filter(item => item.employeeId === props.employeeId)
    annualQuota.value = q.mine
  } catch (e: any) {
    error.value = e.message || '读取个人数据失败，请刷新重试'
  } finally {
    loading.value = false
  }
}
async function load(target = month.value) {
  if (props.role === 'employee') return loadEmployee()
  loading.value = true
  error.value = ''
  const payrollAccess = props.role === 'admin' || props.role === 'finance'
  const [a, l, dir, p, pr, prof] = await Promise.allSettled([
    req<View>('/api/attendance/' + target),
    req<LeaveList>('/api/leave/requests'),
    api.contacts(),
    payrollAccess ? api.payrollRuns(target) : Promise.resolve(null),
    payrollAccess ? api.payrollProgress() : Promise.resolve(null),
    payrollAccess ? api.payrollProfiles() : Promise.resolve(null),
  ])
  if (target !== month.value) return
  if (a.status === 'fulfilled') attendance.value = a.value
  if (l.status === 'fulfilled') leaveData.value = l.value
  if (dir.status === 'fulfilled') directory.value = dir.value
  if (p.status === 'fulfilled' && p.value) runs.value = p.value.runs
  if (pr.status === 'fulfilled' && pr.value) progress.value = pr.value
  if (prof.status === 'fulfilled' && prof.value) profiles.value = prof.value.profiles
  const failed = [a, l, dir, p, pr, prof].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
  if (failed) error.value = failed.reason?.message || '读取本月概览失败，请刷新重试'
  loading.value = false
}
watch(month, m => load(m), { immediate: true })
watch(() => props.role, () => load())

const payrollAccess = computed(() => props.role === 'admin' || props.role === 'finance')
const attendanceAccess = computed(() => props.role === 'admin' || props.role === 'hr')
const latest = computed(() => runs.value[0])
const lockedRun = computed(() => latest.value?.status === 'locked' ? latest.value : undefined)
const draftRun = computed(() => latest.value?.status === 'draft' ? latest.value : undefined)
const receipts = computed(() => progress.value.find(item => item.month === month.value && item.version === lockedRun.value?.version)
  ?? { sent: 0, issues: 0, total: 0 })

function runSummary(run: PayrollRun) {
  const cents = run.rows.reduce((sum, row) => sum + Math.round(Number(row.net || 0) * 100), 0)
  const total = (cents / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${run.rows.length} 人 · 实发合计 ¥${total}`
}

type ManagerTask = {
  id: string
  module: string
  title: string
  detail: string
  badge: string
  cls: 'warn' | 'pending'
  action: string
  tab: 'attendance' | 'leave' | 'payroll' | 'send' | 'contacts'
  runId?: string
  subpage?: 'salary' | 'review'
}

const attendanceState = computed(() => {
  const p = attendance.value?.period
  const a = attendance.value?.analysis
  const punches = p?.punches.filter(v => !v.voidReason).length ?? 0
  if (!attendance.value || !p || !a) return { text: '读取中…', detail: '正在读取本月考勤状态', cls: 'pending', action: '查看月度汇总' }
  if (p.locked) return { text: '已锁定', detail: `名单 ${p.people.length} 人 · 有效打卡 ${punches} 条 · 已可用于算薪`, cls: 'success', action: '查看月度汇总' }
  if (!p.punches.length) return {
    text: '尚未导入',
    detail: attendance.value.hasRoster ? `请导入 ${month.value} 的打卡记录` : '请先在员工管理中建立在职档案',
    cls: 'pending',
    action: '导入打卡记录',
  }
  if (a.pending > 0) return { text: `待核对 ${a.pending} 项`, detail: `有效打卡 ${punches} 条 · 处理完异常后即可锁定`, cls: 'warn', action: '核对异常' }
  if (month.value >= currentMonth) return { text: '待月结', detail: '暂无待核对异常，月份结束后才能锁定考勤', cls: 'pending', action: '查看月度汇总' }
  return { text: '待锁定', detail: `有效打卡 ${punches} 条 · 无待核对异常，可确认并锁定`, cls: 'warn', action: '查看月度汇总' }
})

const waitingApprovals = computed(() =>
  leaveData.value.requests.filter(r => r.canReview && ['pending', 'cancel_pending'].includes(r.status)))
const pendingSync = computed(() => leaveData.value.requests.filter(r => r.lockedMonths.includes(month.value)))
const missingProfiles = computed(() => {
  if (!payrollAccess.value || !directory.value) return 0
  return directory.value.contacts.filter(c => c.active && !profileFor(profiles.value, c.id, month.value)).length
})
const payrollState = computed(() => {
  if (lockedRun.value?.blocked || (!lockedRun.value && draftRun.value?.blocked)) {
    return { text: '需重算', detail: lockedRun.value?.blocked || draftRun.value?.blocked || '来源已变化，请重新核算', cls: 'warn', tab: 'payroll' as const, action: '重新核算' }
  }
  if (lockedRun.value) {
    return { text: `已锁定 · V${lockedRun.value.version}`, detail: `${runSummary(lockedRun.value)} · 可交给工资条发送`, cls: 'success', tab: 'payroll' as const, action: '查看工资条' }
  }
  if (draftRun.value) {
    return { text: `草稿 · V${draftRun.value.version}`, detail: `${runSummary(draftRun.value)} · 核对无误后请锁定`, cls: 'warn', tab: 'payroll' as const, action: '核对工资草稿' }
  }
  if (attendance.value?.period.locked) {
    return { text: '待生成', detail: '考勤已锁定，可前往薪资管理生成工资条', cls: 'pending', tab: 'payroll' as const, action: '前往薪资管理' }
  }
  return { text: '尚未生成', detail: '先锁定本月考勤，再生成工资条', cls: 'pending', tab: 'payroll' as const, action: '前往薪资管理' }
})
const sendState = computed(() => {
  const { sent, issues, total } = receipts.value
  const prefix = lockedRun.value ? `V${lockedRun.value.version} · ` : ''
  if (issues) return { text: '需处理', detail: `${prefix}已发送 ${sent} / ${total} 人 · ${issues} 人失败或待核对`, cls: 'warn', tab: 'send' as const, action: '处理发送异常' }
  if (total && sent === total) return { text: '全部已发送', detail: `${prefix}已发送 ${sent} / ${total} 人`, cls: 'success', tab: 'send' as const, action: '查看发送结果' }
  if (total && sent) return { text: '部分已发送', detail: `${prefix}已发送 ${sent} / ${total} 人`, cls: 'warn', tab: 'send' as const, action: '继续发送' }
  return { text: '待发送', detail: '生成并锁定工资条后，即可选择工资条发送', cls: 'pending', tab: 'send' as const, action: '进入工资条发送' }
})

const tasks = computed<ManagerTask[]>(() => {
  const list: ManagerTask[] = []
  const at = attendanceState.value
  if (attendanceAccess.value && at.cls !== 'success') {
    list.push({
      id: 'attendance', module: '考勤管理', title: at.text.startsWith('待核对') ? '核对考勤异常'
        : at.text === '尚未导入' ? '导入本月打卡记录' : '核对并锁定本月考勤',
      detail: at.detail, badge: at.text, cls: at.cls === 'warn' ? 'warn' : 'pending',
      action: at.action, tab: 'attendance',
    })
  }
  if (leaveData.value.hasApprovalAccess && waitingApprovals.value.length) {
    list.push({
      id: 'approvals', module: '请假管理', title: '处理请假审批',
      detail: `${waitingApprovals.value.length} 条申请待审批或待处理撤销，审批人不能审批自己的申请`,
      badge: `待处理 ${waitingApprovals.value.length} 条`, cls: 'warn', action: '前往审批', tab: 'leave', subpage: 'review',
    })
  }
  if (pendingSync.value.length) {
    list.push({
      id: 'sync', module: '请假管理', title: '同步已锁定考勤',
      detail: `${month.value} 有 ${pendingSync.value.length} 条请假变更待同步。由人事或管理员解锁并重新锁定考勤。`,
      badge: `需同步 ${pendingSync.value.length} 条`, cls: 'warn', action: '查看本月考勤', tab: 'attendance',
    })
  }
  if (payrollAccess.value) {
    if (missingProfiles.value) {
      list.push({
        id: 'profiles', module: '员工管理', title: '补齐本月薪资档案',
        detail: `${missingProfiles.value} 名在职员工缺少 ${month.value} 生效的薪资标准`,
        badge: `待建 ${missingProfiles.value} 人`, cls: 'warn', action: '前往薪资档案', tab: 'contacts', subpage: 'salary',
      })
    }
    const pay = payrollState.value
    if (pay.cls !== 'success') {
      list.push({
        id: 'payroll', module: '薪资管理', title: pay.text === '需重算' ? '重新核算本月工资条'
          : pay.text === '草稿 · V' + draftRun.value?.version ? '核对并锁定工资草稿'
          : pay.text === '待生成' ? '生成本月工资条' : '生成并锁定工资条',
        detail: pay.detail, badge: pay.text, cls: pay.cls === 'warn' ? 'warn' : 'pending',
        action: pay.action, tab: pay.tab, runId: draftRun.value?.id ?? lockedRun.value?.id,
      })
    }
    const send = sendState.value
    if (send.cls === 'warn') {
      list.push({
        id: 'send', module: '工资条发送', title: send.text === '需处理' ? '处理发送异常' : '继续发送工资条',
        detail: send.detail, badge: send.text, cls: 'warn', action: send.action,
        tab: 'send', runId: lockedRun.value?.id,
      })
    }
  }
  return list
})

const statusCards = computed(() => {
  const at = attendanceState.value
  const cards: { label: string; text: string; cls: string; tab: ManagerTask['tab']; runId?: string; subpage?: ManagerTask['subpage'] }[] = [
    { label: '考勤', text: at.text, cls: at.cls, tab: 'attendance' },
    { label: '请假审批', text: leaveData.value.hasApprovalAccess
      ? (waitingApprovals.value.length ? `待审批 ${waitingApprovals.value.length} 条` : '已清空')
      : '无审批权限', cls: waitingApprovals.value.length ? 'warn' : 'success', tab: 'leave', subpage: leaveData.value.hasApprovalAccess ? 'review' : undefined },
  ]
  if (payrollAccess.value) {
    const pay = payrollState.value
    const send = sendState.value
    cards.push({ label: '工资条', text: pay.text, cls: pay.cls, tab: 'payroll', runId: draftRun.value?.id ?? lockedRun.value?.id })
    cards.push({ label: '工资条发送', text: send.text, cls: send.cls, tab: 'send', runId: lockedRun.value?.id })
  }
  return cards
})
function openTask(task: ManagerTask) {
  emit('navigate', task.tab, task.runId, task.subpage)
}
</script>
<template>
  <section v-if="role === 'employee'" class="desk employee">
    <header class="emp-head">
      <h2>{{ greeting }}，{{ employeeName || '同事' }}</h2>
      <span class="muted">{{ today }} · 今日提醒</span>
    </header>
    <p v-if="loading" class="empty">正在读取今日提醒…</p>
    <p v-else-if="error" class="alerts">{{ error }}</p>
    <template v-else>
      <div class="today-card">
        <div>
          <small>{{ todayInfo?.workday ? '今日工作日' : '今日休息' }}</small>
          <h3>
            {{
              todayInfo?.workday
                ? '班次 ' + todayInfo.rules.start + '–' + todayInfo.rules.lunch + ' / ' + todayInfo.rules.resume + '–' + todayInfo.rules.end
                : '今天无需打卡'
            }}
          </h3>
          <p v-if="todayInfo?.leave.length">
            已批准请假：{{ todayInfo.leave.map((l) => l.type + ' ' + l.hours + ' 小时').join('、') }}
          </p>
          <p v-else-if="todayInfo?.workday">今天暂无已批准的请假</p>
        </div>
        <button class="btn primary" @click="emit('navigate', 'leave')">
          {{ pendingCount || cancelPendingCount ? '查看请假进度' : '提交请假申请' }} →
        </button>
      </div>
      <div v-if="annualQuota" class="quota-card">
        <div>
          <small>{{ annualQuota.year }} 年度年假额度</small>
          <h3>剩余 {{ annualQuota.remainingDays }} 天 <span>/ 额度 {{ annualQuota.days }} 天</span></h3>
          <p>已用 {{ annualQuota.usedDays }} 天 · {{ annualQuota.hoursPerDay }} 小时/天 · 自然年 1–12 月计算，次年 1 月重置</p>
        </div>
        <button class="btn" @click="emit('navigate', 'leave')">查看 / 提交年假 →</button>
      </div>
      <h3 class="emp-title">待办与进度</h3>
      <div class="todo-list">
        <button class="todo" @click="emit('navigate', 'leave')">
          <span class="dot" :class="pendingCount || cancelPendingCount ? 'warn' : 'ok'" />
          <span class="copy">
            <strong>请假审批进度</strong>
            <small>
              {{
                pendingCount || cancelPendingCount
                  ? '待审批 ' + pendingCount + ' 条' + (cancelPendingCount ? ' · 撤销待审批 ' + cancelPendingCount + ' 条' : '')
                  : '当前没有待审批的请假申请'
              }}
            </small>
          </span>
          <span class="badge" :class="pendingCount || cancelPendingCount ? 'warn' : 'success'">{{
            pendingCount + cancelPendingCount ? '待处理 ' + (pendingCount + cancelPendingCount) : '已清空'
          }}</span>
          <span class="arrow">→</span>
        </button>
        <button class="todo" @click="emit('navigate', 'myattendance')">
          <span class="dot" :class="employeeMonths.length ? 'ok' : 'idle'" />
          <span class="copy">
            <strong>我的考勤月历</strong>
            <small>{{
              employeeMonths.length
                ? '已锁定 ' + employeeMonths.length + ' 个月，最近 ' + employeeMonths[0]
                : '暂无已锁定月份，锁定后可查看'
            }}</small>
          </span>
          <span class="badge" :class="employeeMonths.length ? 'success' : 'pending'">{{
            employeeMonths.length ? '可查看' : '待锁定'
          }}</span>
          <span class="arrow">→</span>
        </button>
      </div>
      <section v-if="recentRequests.length" class="emp-recent">
        <h3>最近请假动态</h3>
        <ul>
          <li v-for="r in recentRequests" :key="r.id">
            <span>{{ r.type }} · {{ r.from }} {{ r.startTime || (r.startHalf === 'pm' ? '下午' : '上午') }} 至
              {{ r.to === r.from ? '' : r.to + ' ' }}{{ r.endTime || (r.endHalf === 'am' ? '上午' : '下午') }}</span>
            <span class="badge" :class="r.status === 'approved' ? 'success' : ['rejected', 'cancelled'].includes(r.status) ? '' : 'warn'">{{ leaveStatus[r.status] }}</span>
          </li>
        </ul>
      </section>
    </template>
  </section>
  <section v-else class="desk">
    <header>
      <h2>月度待办</h2>
      <input
        type="month"
        aria-label="工资月份"
        :value="month"
        :disabled="loading"
        min="2000-01"
        max="2099-12"
        @change="changeMonth"
      />
      <button class="btn sm" :disabled="loading" @click="load()">
        <Icon name="refresh" :size="15" />刷新
      </button>
    </header>
    <p v-if="loading" class="empty">正在读取本月概览…</p>
    <p v-else-if="error" class="alerts">{{ error }}，请刷新重试。</p>
    <template v-else>
      <div class="guide" aria-live="polite">
        <div>
          <small>{{ month }} · 待处理 {{ tasks.length }} 项</small>
          <h3>{{ tasks.length ? '下一项待办 · ' + tasks[0].title : '本月暂无待处理事项' }}</h3>
          <p>{{ tasks.length ? tasks[0].detail : '各模块状态如下，可随时点击进入。' }}</p>
        </div>
        <button v-if="tasks.length" class="btn primary" @click="openTask(tasks[0])">
          {{ tasks[0].action }} →
        </button>
      </div>
      <h3 class="mgr-title">待办事项</h3>
      <div v-if="tasks.length" class="todo-list">
        <button v-for="t in tasks" :key="t.id" class="todo" @click="openTask(t)">
          <span class="dot" :class="t.cls" />
          <span class="copy">
            <small class="module">{{ t.module }}</small>
            <strong>{{ t.title }}</strong>
            <small>{{ t.detail }}</small>
          </span>
          <span class="badge" :class="t.cls === 'warn' ? 'warn' : ''">{{ t.badge }}</span>
          <span class="arrow">→</span>
        </button>
      </div>
      <p v-else class="empty">本月没有待处理事项。</p>
      <h3 class="mgr-title">本月状态</h3>
      <div class="status-grid">
        <button v-for="c in statusCards" :key="c.label" class="status-card" :class="c.cls"
          @click="emit('navigate', c.tab, c.runId, c.subpage)">
          <small>{{ c.label }}</small>
          <strong>{{ c.text }}</strong>
          <span>点击进入 →</span>
        </button>
      </div>
    </template>
  </section>
</template>
<style scoped>
.desk {
  max-width: 1080px;
  margin: auto;
  color: #203544;
}
header,
.guide {
  display: flex;
  align-items: center;
}
header {
  gap: 14px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
h2 {
  margin: 0 auto 0 0;
  font-size: 21px;
}
.guide {
  background: linear-gradient(110deg, #e1f5ef, #f6fbfa);
  border: 1px solid #bde4db;
  border-radius: 16px;
  padding: 22px 26px;
  justify-content: space-between;
  gap: 16px;
}
.guide small {
  color: #057364;
  font-weight: 600;
}
h3 {
  font-size: 22px;
  margin: 8px 0;
  color: #084f49;
}
p {
  font-size: 13px;
  line-height: 1.6;
  color: #536979;
  margin: 0;
}
.mgr-title {
  font-size: 15px;
  color: #203544;
  margin: 22px 0 10px;
}
.todo .module {
  display: block;
  color: #057364;
  font-weight: 600;
  font-size: 12px;
  margin-bottom: 2px;
}
.status-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
}
.status-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  background: white;
  border: 1px solid var(--border);
  border-left: 3px solid #b6c3cc;
  border-radius: 12px;
  padding: 14px 16px;
  text-align: left;
  cursor: pointer;
  color: inherit;
  font: inherit;
}
.status-card:hover {
  border-color: #11927e;
  background: #f8fffd;
}
.status-card.warn {
  border-left-color: #d97706;
}
.status-card.success {
  border-left-color: #0f8b76;
}
.status-card small {
  color: var(--muted);
  font-size: 12px;
}
.status-card strong {
  font-size: 15px;
  color: #203544;
}
.status-card span {
  font-size: 12px;
  color: #057364;
}
.emp-head {
  justify-content: space-between;
  margin-bottom: 20px;
}
.emp-head h2 {
  font-size: 22px;
}
.today-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  background: linear-gradient(110deg, #e1f5ef, #f6fbfa);
  border: 1px solid #bde4db;
  border-radius: 16px;
  padding: 20px 24px;
  flex-wrap: wrap;
}
.today-card small {
  color: #057364;
  font-weight: 600;
}
.today-card h3 {
  margin: 8px 0 6px;
  font-size: 20px;
  color: #084f49;
}
.today-card p {
  font-size: 13px;
  color: #536979;
  margin: 0;
}
.quota-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  background: white;
  border: 1px solid var(--border);
  border-left: 3px solid #0f8b76;
  border-radius: 14px;
  padding: 16px 20px;
  margin-top: 12px;
  flex-wrap: wrap;
}
.quota-card small {
  color: #057364;
  font-weight: 600;
}
.quota-card h3 {
  font-size: 20px;
  margin: 4px 0;
}
.quota-card h3 span {
  font-size: 14px;
  color: var(--muted);
  font-weight: 400;
}
.emp-title {
  margin: 22px 0 10px;
  font-size: 15px;
}
.todo-list {
  display: grid;
  gap: 10px;
}
.todo {
  display: flex;
  align-items: center;
  gap: 14px;
  background: white;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 18px;
  text-align: left;
  cursor: pointer;
  color: inherit;
  font: inherit;
}
.todo:hover {
  border-color: #11927e;
  background: #f8fffd;
}
.todo .dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
}
.todo .dot.warn {
  background: #d97706;
}
.todo .dot.ok {
  background: #0f8b76;
}
.todo .dot.idle {
  background: #b6c3cc;
}
.todo .copy {
  flex: 1;
  min-width: 0;
}
.todo .copy strong {
  display: block;
  font-size: 14px;
}
.todo .copy small {
  display: block;
  margin-top: 3px;
  font-size: 12px;
  color: var(--muted);
}
.todo .arrow {
  color: #057364;
  font-weight: 600;
}
.emp-recent {
  margin-top: 24px;
  background: white;
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 16px 20px;
}
.emp-recent h3 {
  font-size: 15px;
  margin: 0 0 10px;
}
.emp-recent ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.emp-recent li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
  font-size: 13px;
}
.emp-recent li:first-child {
  border-top: 0;
}
.emp-recent li:not(:last-child):before {
  content: none;
}
@media (max-width: 760px) {
  .guide {
    align-items: flex-start;
    flex-direction: column;
    padding: 16px;
  }
  h3 {
    font-size: 18px;
  }
  .todo {
    flex-wrap: wrap;
    gap: 8px 12px;
    padding: 12px 14px;
  }
  .todo .copy {
    flex: 1 1 100%;
    order: 2;
  }
  .todo .badge {
    order: 3;
  }
  .todo .arrow {
    order: 4;
    margin-left: auto;
  }
}
</style>
