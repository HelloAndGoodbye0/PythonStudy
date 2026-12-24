<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import { api, req } from '../api'
import type { View } from '../../shared/attendance'
import { profileFor, type PayrollRun, type SalaryProfile } from '../../shared/salary'
import type { AnnualQuotaSummary, LeaveList, LeaveRequest } from '../../shared/leave'
import type { CompLeaveBalance } from '../../shared/overtime'
import type { Directory } from '../../shared/types'
import Icon from './Icon.vue'

const props = defineProps<{ role: string; employeeId?: string; employeeName?: string }>()
const emit = defineEmits<{
  (e: 'navigate', tab: 'home' | 'myattendance' | 'leave' | 'contacts' | 'attendance' | 'payroll' | 'send', runId?:string, subpage?: 'salary' | 'review' | 'mine' | 'apply' | 'import' | 'overtime'): void
}>()
const month = defineModel<string>('month', { required: true })
type TodayInfo = {
  date: string
  workday: boolean
  leave: { type: string; hours: number }[]
  rules: { start: string; lunch: string; resume: string; end: string }
}
const todayInfo = ref<TodayInfo>()
const myRequests = ref<LeaveRequest[]>([])
const annualQuota = ref<AnnualQuotaSummary | null>(null)
const compQuota = ref<CompLeaveBalance | null>(null)
/** 个人假期额度卡片（员工、人事、财务、管理员通用），后续接入其他额度时继续追加 */
const quotaCards = computed(() => {
  const cards: { label: string; main: string; detail: string; icon: string }[] = []
  if (annualQuota.value) {
    const q = annualQuota.value
    cards.push({
      label: `${q.year} 年年假`,
      main: `剩余 ${q.remainingDays} 天`,
      detail: `已用 ${q.usedDays} 天 · 全年 ${q.days} 天`,
      icon: 'calendar',
    })
  }
  if (compQuota.value && (compQuota.value.earnedMinutes > 0 || compQuota.value.usedMinutes > 0)) {
    const c = compQuota.value
    cards.push({
      label: '调休',
      main: `剩余 ${c.remainingHours} 小时`,
      detail: `已折算 ${c.earnedHours} 小时 · 已用 ${c.usedHours} 小时`,
      icon: 'clock',
    })
  }
  return cards
})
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
      req<{ today: TodayInfo }>('/api/leave/my-attendance'),
      req<LeaveList>('/api/leave/requests'),
      req<{ year: string; mine: AnnualQuotaSummary | null; comp: CompLeaveBalance | null }>('/api/leave/quota'),
    ])
    todayInfo.value = m.today
    leaveData.value = r
    myRequests.value = r.requests.filter(item => item.employeeId === props.employeeId)
    annualQuota.value = q.mine
    compQuota.value = q.comp
  } catch (e: any) {
    error.value = e.message || '读取个人数据失败，请刷新重试'
  } finally {
    loading.value = false
  }
}
let requestId = 0
async function load(target = month.value) {
  if (props.role === 'employee') return loadEmployee()
  const id = ++requestId
  loading.value = true
  error.value = ''
  const payrollAccess = props.role === 'admin' || props.role === 'finance'
  const [a, l, dir, p, pr, prof, q] = await Promise.allSettled([
    req<View>('/api/attendance/' + target),
    req<LeaveList>('/api/leave/requests'),
    api.contacts(),
    payrollAccess ? api.payrollRuns(target) : Promise.resolve(null),
    payrollAccess ? api.payrollProgress() : Promise.resolve(null),
    payrollAccess ? api.payrollProfiles() : Promise.resolve(null),
    req<{ year: string; mine: AnnualQuotaSummary | null; comp: CompLeaveBalance | null }>('/api/leave/quota'),
  ])
  if (id !== requestId) return
  if (a.status === 'fulfilled') attendance.value = a.value
  if (l.status === 'fulfilled') leaveData.value = l.value
  if (dir.status === 'fulfilled') directory.value = dir.value
  if (p.status === 'fulfilled' && p.value) runs.value = p.value.runs
  if (pr.status === 'fulfilled' && pr.value) progress.value = pr.value
  if (prof.status === 'fulfilled' && prof.value) profiles.value = prof.value.profiles
  if (q.status === 'fulfilled') {
    annualQuota.value = q.value.mine
    compQuota.value = q.value.comp ?? null
  }
  const failed = [a, l, dir, p, pr, prof, q].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
  if (failed) error.value = failed.reason?.message || '读取本月概览失败，请刷新重试'
  loading.value = false
}
watch(month, m => load(m), { immediate: true })
watch(() => props.role, () => load())

const payrollAccess = computed(() => props.role === 'admin' || props.role === 'finance')
const attendanceAccess = computed(() => props.role === 'admin' || props.role === 'hr')
const latest = computed(() => runs.value[0])
const receipts = computed(() => progress.value.find(item => item.month === month.value && item.version === latest.value?.version)
  ?? { sent: 0, issues: 0, total: 0 })

function runSummary(run: PayrollRun) {
  const cents = run.rows.reduce((sum, row) => sum + Math.round(Number(row.net || 0) * 100), 0)
  const total = (cents / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${run.rows.length} 人 · 实发合计 ¥${total}`
}

type DeskAction = {
  tab: 'attendance' | 'leave' | 'payroll' | 'send' | 'contacts'
  label: string
  runId?: string
  subpage?: 'salary' | 'review' | 'import'
}
type FlowStep = {
  label: string
  status: string
  state: 'done' | 'current' | 'waiting'
  title?: string
  detail?: string
  action?: DeskAction
}

const waitingApprovals = computed(() =>
  leaveData.value.requests.filter(r => r.canReview && ['pending', 'cancel_pending'].includes(r.status)))
const reviewAction = { tab: 'leave', label: '前往审批', subpage: 'review' } as const
const waitingOnAttendance = computed(() => props.role === 'finance'
  ? '由人事或管理员处理后，财务可以继续核算。'
  : '')
const missingProfiles = computed(() => {
  const imported = new Set(attendance.value?.analysis.summary.map(person => person.id))
  return directory.value?.contacts.filter(person => imported.has(person.id) &&
    !profileFor(profiles.value, person.id, month.value)).length ?? 0
})
const steps = computed<FlowStep[]>(() => {
  const info = attendance.value
  if (!info) return []
  const { period, analysis } = info
  const hasImport = !!(period.importFile || period.punches.length || period.locked)
  const importStep: FlowStep = {
    label: '导入打卡记录',
    status: hasImport ? `已导入 ${period.importedPeople ?? period.people.length} 人` : '尚未导入',
    state: hasImport ? 'done' : 'current',
    title: info.hasRoster ? '导入本月打卡记录' : '建立员工档案',
    detail: info.hasRoster ? waitingOnAttendance.value || '选择并预览本月打卡表，确认人员和时间后导入。'
      : props.role === 'finance' ? '请联系人事或管理员建立员工档案并导入本月打卡记录。'
      : '先在员工管理中添加员工，再导入本月打卡记录。',
    action: hasImport || info.hasRoster
      ? { tab: 'attendance', label: hasImport || !attendanceAccess.value ? '查看打卡记录' : '导入打卡记录', subpage: 'import' }
      : { tab: 'contacts', label: '查看员工管理' },
  }
  const sync = info.pendingLeaveSync
  const zeroDays = analysis.summary.filter(person => !person.expected).length
  const lockStep: FlowStep = {
    label: '核对并锁定考勤',
    status: '等待导入打卡',
    state: 'waiting',
  }
  if (hasImport) {
    lockStep.state = 'current'
    lockStep.action = { tab: 'attendance', label: '查看本月考勤' }
    if (sync) {
      lockStep.status = `请假待同步 ${sync} 条`
      lockStep.title = '同步本月请假变更'
      lockStep.detail = `${sync} 条已批准或已撤销的请假有变更。` +
        (waitingOnAttendance.value || '请解锁、核对并重新锁定本月考勤。')
    } else if (period.locked) {
      lockStep.state = 'done'
      lockStep.status = `已锁定 · V${period.version}`
    } else if (analysis.pending || zeroDays) {
      lockStep.status = analysis.pending ? `待核对 ${analysis.pending} 项` : `${zeroDays} 人应出勤为零`
      lockStep.title = analysis.pending ? '核对考勤异常' : '检查应出勤人数'
      lockStep.detail = waitingOnAttendance.value || (analysis.pending
        ? `还有 ${analysis.pending} 项异常，处理完毕后即可核对汇总。`
        : '请检查在岗区间和工作日历，确保参与结算的员工有应出勤日。')
      if (attendanceAccess.value && analysis.pending) lockStep.action.label = '核对异常'
    } else {
      const monthEnded = month.value < currentMonth
      lockStep.status = monthEnded ? '待锁定' : '等待月结'
      lockStep.title = monthEnded ? '核对并锁定本月考勤' : '等待本月结束'
      lockStep.detail = monthEnded ? waitingOnAttendance.value || '异常已处理，核对月度汇总后即可锁定。'
        : '月份结束后，人事或管理员可锁定考勤。'
    }
  }
  if (!payrollAccess.value) return [importStep, lockStep]

  const payrollStep: FlowStep = {
    label: '核算工资',
    status: sync ? '等待同步考勤' : '等待考勤锁定',
    state: 'waiting',
  }
  const sendStep: FlowStep = {
    label: '发送工资条',
    status: '等待工资条锁定',
    state: 'waiting',
  }
  const run = latest.value
  if (lockStep.state === 'done') {
    payrollStep.state = 'current'
    payrollStep.action = { tab:'payroll', label:'打开本月工资核算' }
    if (run?.status === 'locked' && !run.blocked) {
      payrollStep.state = 'done'
      payrollStep.status = `已锁定 · V${run.version}`
    } else if (missingProfiles.value) {
      payrollStep.status = `${missingProfiles.value} 人缺少薪资档案`
      payrollStep.title = '补齐薪资档案'
      payrollStep.detail = `${missingProfiles.value} 名参与本月结算的员工缺少生效的薪资标准。`
      payrollStep.action = { tab:'contacts', label:'前往薪资档案', subpage:'salary' }
    } else if (run?.blocked) {
      payrollStep.status = '需重新核算'
      payrollStep.title = '检查本月工资条'
      payrollStep.detail = run.blocked
    } else if (run) {
      payrollStep.status = `草稿 · V${run.version}`
      payrollStep.title = '核对并锁定工资草稿'
      payrollStep.detail = runSummary(run)
      payrollStep.action.label = '核对工资草稿'
    } else {
      payrollStep.status = '待生成'
      payrollStep.title = '生成本月工资条'
      payrollStep.detail = '考勤已锁定，生成工资草稿后核对金额和人数。'
    }
  }
  if (payrollStep.state === 'done' && run) {
    const { sent, issues } = receipts.value
    const total = run.rows.length
    const remaining = total - sent
    sendStep.state = remaining <= 0 ? 'done' : 'current'
    sendStep.status = remaining <= 0 ? `已提交 ${sent}/${total} 人`
      : issues ? `${issues} 人待处理` : sent ? `剩余 ${remaining} 人` : `待发送 ${total} 人`
    sendStep.title = issues ? '处理工资条发送异常' : sent ? '继续发送工资条' : '核对并发送工资条'
    sendStep.detail = `V${run.version} · 已提交 ${sent}/${total} 人` +
      (issues ? ` · ${issues} 人发送失败或待核对。` : '，请核对收件人后发送。')
    sendStep.action = { tab:'send', runId:run.id, label:remaining <= 0 ? '查看发送状态'
      : issues ? '查看发送异常' : sent ? '继续发送' : '核对收件人' }
  }
  return [importStep, lockStep, payrollStep, sendStep]
})
const nextStep = computed(() => steps.value.find(item => item.state === 'current'))
function openAction(action: DeskAction) {
  emit('navigate', action.tab, action.runId, action.subpage)
}
</script>
<template>
  <section v-if="role === 'employee'" class="desk employee">
    <header class="desk-header">
      <div><h2>{{ greeting }}，{{ employeeName || '同事' }}</h2><p>{{ today }}</p></div>
      <button class="btn sm" :disabled="loading" @click="load()"><Icon name="refresh" :size="15" />刷新</button>
    </header>
    <div class="employee-actions" aria-label="个人快捷操作">
      <button class="btn primary" @click="emit('navigate', 'leave', undefined, 'apply')">提交请假</button>
      <button class="btn" @click="emit('navigate', 'leave', undefined, 'overtime')">提交加班</button>
      <button class="btn" @click="emit('navigate', 'leave', undefined, 'mine')">我的申请</button>
      <button class="btn" @click="emit('navigate', 'myattendance')">我的考勤</button>
    </div>
    <p v-if="loading" class="empty" role="status">正在读取个人工作台…</p>
    <p v-else-if="error" class="alerts" role="alert">{{ error }}</p>
    <template v-else>
      <div class="employee-overview">
        <article v-if="todayInfo" class="personal-card today-card">
          <span class="card-label"><Icon name="clock" />今日考勤</span>
          <h3>{{ todayInfo.workday ? '今日班次' : '今天无需打卡' }}</h3>
          <p v-if="todayInfo.workday" class="shift-times">
            {{ todayInfo.rules.start }}–{{ todayInfo.rules.lunch }} <span aria-hidden="true">/</span>
            {{ todayInfo.rules.resume }}–{{ todayInfo.rules.end }}
          </p>
          <p v-if="todayInfo.leave.length">已批准请假 · {{ todayInfo.leave.map(l => l.type + ' ' + l.hours + ' 小时').join('、') }}</p>
        </article>
        <article v-for="card in quotaCards" :key="card.label" class="personal-card">
          <span class="card-label"><Icon :name="card.icon" />{{ card.label }}</span>
          <h3>{{ card.main }}</h3>
          <p>{{ card.detail }}</p>
        </article>
      </div>

      <section class="work-list" aria-label="请假进度">
        <button v-if="waitingApprovals.length" class="task-row" @click="openAction(reviewAction)">
          <span class="task-icon"><Icon name="inbox" /></span>
          <span class="task-copy"><strong>待我审批 {{ waitingApprovals.length }} 条</strong><small>请假与撤销申请</small></span>
          <span class="task-link">前往审批 <span aria-hidden="true">→</span></span>
        </button>
        <button v-if="pendingCount || cancelPendingCount" class="task-row" @click="emit('navigate', 'leave', undefined, 'mine')">
          <span class="task-icon"><Icon name="calendar" /></span>
          <span class="task-copy"><strong>查看请假进度</strong><small>待审批 {{ pendingCount }} 条<span v-if="cancelPendingCount"> · 撤销待审批 {{ cancelPendingCount }} 条</span></small></span>
          <span class="task-link" aria-hidden="true">→</span>
        </button>
      </section>

      <section v-if="recentRequests.length" class="recent">
        <header><h3>最近请假动态</h3><button class="text-btn" @click="emit('navigate', 'leave', undefined, 'mine')">查看全部</button></header>
        <ul>
          <li v-for="r in recentRequests" :key="r.id">
            <span>{{ r.type }} · {{ r.from }} {{ r.startTime || (r.startHalf === 'pm' ? '下午' : '上午') }} 至
              {{ r.to === r.from ? '' : r.to + ' ' }}{{ r.endTime || (r.endHalf === 'pm' ? '下午' : '上午') }}</span>
            <span class="badge" :class="r.status === 'approved' ? 'success' : ['pending', 'cancel_pending'].includes(r.status) ? 'warn' : ''">{{ leaveStatus[r.status] }}</span>
          </li>
        </ul>
      </section>
    </template>
  </section>
  <section v-else class="desk">
    <header class="desk-header">
      <div>
        <h2>月度工作台</h2>
        <p>{{ role === 'hr' ? '人事 · 月度考勤' : role === 'finance' ? '财务 · 月度核算与工资条发送' : '管理员 · 月度结算' }}</p>
      </div>
      <div class="desk-tools">
        <label>{{ role === 'hr' ? '考勤月份' : '工资月份' }}<input type="month" :value="month" min="2000-01" max="2099-12" @change="changeMonth" /></label>
        <button class="btn sm" :disabled="loading" @click="load()"><Icon name="refresh" :size="15" />刷新</button>
      </div>
    </header>
    <p v-if="loading" class="empty" role="status">正在读取本月进度…</p>
    <p v-else-if="error" class="alerts" role="alert">{{ error }}，请刷新重试。</p>
    <template v-else>
      <ol class="workflow" :class="{ 'attendance-only': !payrollAccess }" aria-label="本月工作进度">
        <li v-for="(item, index) in steps" :key="item.label" :class="item.state"
          :aria-current="item === nextStep ? 'step' : undefined">
          <component :is="item.action ? 'button' : 'div'" class="flow-card"
            @click="item.action && openAction(item.action)">
            <span class="flow-index" aria-hidden="true">
              <Icon v-if="item.state === 'done'" name="check" :size="17" /><template v-else>{{ index + 1 }}</template>
            </span>
            <strong>{{ item.label }}</strong>
            <span class="flow-status">{{ item.status }}</span>
            <span v-if="item.action" class="flow-arrow" aria-hidden="true">↗</span>
          </component>
        </li>
      </ol>

      <section class="next-card" :class="{ 'is-complete': !nextStep }" aria-live="polite">
        <div>
          <span v-if="nextStep" class="next-label">下一步</span>
          <h3>{{ nextStep?.title ?? (payrollAccess ? '本月工资条已提交' : '本月考勤已锁定') }}</h3>
          <p v-if="nextStep?.detail">{{ nextStep.detail }}</p>
          <p v-else-if="!payrollAccess">财务可以使用锁定的考勤核算本月工资。</p>
          <p v-else>已向发件服务器提交 {{ receipts.sent }} 人的工资条。</p>
        </div>
        <button v-if="nextStep?.action" class="btn primary" @click="openAction(nextStep.action)">
          {{ nextStep.action.label }} <span aria-hidden="true">→</span>
        </button>
      </section>

      <section v-if="quotaCards.length" class="employee-overview desk-quota" aria-label="个人年假额度">
        <article v-for="card in quotaCards" :key="card.label" class="personal-card">
          <span class="card-label"><Icon :name="card.icon" />{{ card.label }}</span>
          <h3>{{ card.main }}</h3>
          <p>{{ card.detail }}</p>
        </article>
      </section>

      <section v-if="leaveData.hasApprovalAccess" class="work-list" aria-labelledby="approval-heading">
        <h3 id="approval-heading">请假待办</h3>
        <button v-if="waitingApprovals.length" class="task-row" @click="openAction(reviewAction)">
          <span class="task-icon"><Icon name="inbox" /></span>
          <span class="task-copy"><strong>待我审批 {{ waitingApprovals.length }} 条</strong><small>请假与撤销申请</small></span>
          <span class="task-link">前往审批 <span aria-hidden="true">→</span></span>
        </button>
        <p v-else class="no-approvals">暂无待审批申请</p>
      </section>
    </template>
  </section>
</template>
<style scoped>
.desk{max-width:1120px;margin:auto;color:#203544}
.desk-header,.desk-tools,.desk-tools label,.next-card,.recent header{display:flex;align-items:center;gap:14px}
.desk-header{justify-content:space-between;flex-wrap:wrap;margin-bottom:20px}
.desk-header h2{margin:0;font-size:26px;letter-spacing:-.02em}
p{margin:0;color:#536979;font-size:13px;line-height:1.6}
.desk-header p{margin-top:4px}
.desk-tools{flex-wrap:wrap}
.desk-tools label{gap:8px;color:#536979;font-size:13px}
.desk-tools input{min-width:143px}
.workflow{list-style:none;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:0 0 16px;padding:0}
.workflow.attendance-only{grid-template-columns:repeat(2,minmax(0,1fr))}
.workflow li{position:relative;min-width:0}
.workflow li::before{content:none}
.flow-card{position:relative;display:grid;align-content:start;gap:7px;width:100%;height:100%;min-height:118px;padding:15px 16px;text-align:left;font:inherit;color:inherit;background:#fff;border:1px solid var(--border);border-radius:14px}
button.flow-card{cursor:pointer}
button.flow-card:hover{border-color:#149383;background:#f5fcf9}
.flow-index{display:grid;place-items:center;width:28px;height:28px;margin-bottom:2px;border-radius:50%;background:#eef2f5;color:#526a79;font-size:13px;font-weight:700}
.flow-card strong{font-size:15px}
.flow-status{color:#536979;font-size:13px;line-height:1.4}
.flow-arrow{position:absolute;top:15px;right:13px;color:#42746d}
.done .flow-index{background:#e5f5ee;color:#087360}
.done .flow-status{color:#087360}
.current .flow-card{border-color:#137e71;background:#f1fbf7;box-shadow:inset 0 3px #138270}
.current .flow-index{background:#087567;color:#fff}
.current .flow-status{font-weight:700;color:#075e53}
.waiting .flow-card{background:#f7f9fb}
.next-card{justify-content:space-between;min-height:138px;border:1px solid #bde4db;border-radius:16px;padding:20px 24px;background:linear-gradient(105deg,#e6f6ef,#f8fcfa)}
.next-card.is-complete{background:#f4faf7}
.next-card .btn{flex:none}
.next-label,.card-label{color:#086e62;font-size:13px;font-weight:650}
.next-card h3,.personal-card h3{margin:5px 0;font-size:21px;color:#145047}
.work-list{margin-top:22px}
.work-list h3,.recent h3{margin:0 0 9px;font-size:16px;color:#203544}
.desk-quota{margin-top:22px}
.task-row{width:100%;display:flex;align-items:center;gap:12px;padding:12px 15px;color:inherit;font:inherit;text-align:left;border:1px solid var(--border);border-radius:12px;background:#fff;cursor:pointer}
.task-row + .task-row{margin-top:8px}
.task-row:hover{border-color:#149383;background:#f7fcfa}
.task-icon{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:10px;background:#eaf5f2;color:#0c7466}
.task-copy{display:grid;gap:3px;flex:1;min-width:0}
.task-copy strong{font-size:14px}
.task-copy small{color:#536979;font-size:12px}
.task-link{color:#086e62;font-size:13px}
.no-approvals{padding:11px 14px;border:1px solid var(--border);border-radius:12px;background:#fff}
.employee-actions{display:flex;flex-wrap:wrap;gap:9px;margin-bottom:16px}
.employee-overview{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.personal-card,.recent{border:1px solid var(--border);border-radius:14px;background:#fff;padding:16px 20px}
.today-card{background:#eaf7f2;border-color:#c8e8dc}
.card-label{display:flex;align-items:center;gap:7px}
.shift-times{font-weight:650;color:#294957}
.shift-times span{margin:0 4px;color:#627889}
.recent{margin-top:20px}
.recent header{justify-content:space-between}
.recent h3{margin:0}
.recent ul{list-style:none;padding:0;margin:8px 0 0}
.recent li{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 0;border-top:1px solid var(--border);font-size:13px}
.recent li::before{content:none}
.recent li .badge{flex:none}
@media(max-width:920px){
  .workflow{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:580px){
  .desk-header h2{font-size:22px}
  .desk-header{margin-bottom:14px}
  .flow-card{padding:10px;min-height:105px}
  .flow-card strong{font-size:13px}
  .flow-arrow{top:11px;right:9px}
  .next-card{align-items:flex-start;flex-direction:column;padding:16px}
  .employee-overview{grid-template-columns:1fr}
  .personal-card,.recent{padding:13px 15px}
}
</style>
