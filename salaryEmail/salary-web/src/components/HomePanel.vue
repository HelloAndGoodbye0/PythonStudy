<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import { api, req } from '../api'
import type { View } from '../../shared/attendance'
import type { PayrollRun } from '../../shared/salary'
import type { LeaveRequest } from '../../shared/leave'
import Icon from './Icon.vue'

const props = defineProps<{ role: string; employeeId?: string; employeeName?: string }>()
const emit = defineEmits<{
  (e: 'navigate', tab: 'home' | 'myattendance' | 'leave' | 'contacts' | 'attendance' | 'payroll' | 'send', runId?:string): void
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
const progress=ref<Awaited<ReturnType<typeof api.payrollProgress>>>([])

function changeMonth(e: Event) {
  const m = (e.target as HTMLInputElement).value
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(m)) return
  month.value = m
}
async function loadEmployee() {
  loading.value = true
  error.value = ''
  try {
    const [m, r] = await Promise.all([
      req<{ months: string[]; today: TodayInfo }>('/api/leave/my-attendance'),
      req<{ requests: LeaveRequest[] }>('/api/leave/requests'),
    ])
    employeeMonths.value = m.months
    todayInfo.value = m.today
    myRequests.value = r.requests.filter(item => item.employeeId === props.employeeId)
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
  const [a, p, l] = await Promise.allSettled([
    req<View>('/api/attendance/' + target),
    api.payrollRuns(target),
    api.payrollProgress(),
  ])
  if(target!==month.value)return
  if (a.status === 'fulfilled') attendance.value = a.value
  if (p.status === 'fulfilled') runs.value = p.value.runs
  if (l.status === 'fulfilled') progress.value=l.value
  const failed = [a, p, l].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
  if (failed) error.value = failed.reason?.message || '读取本月进度失败，请刷新重试'
  loading.value = false
}
watch(month,m=>load(m),{immediate:true})
watch(() => props.role, () => load())

const latest=computed(()=>runs.value[0])
const lockedRun=computed(()=>latest.value?.status==='locked'?latest.value:undefined)
const draftRun=computed(()=>latest.value?.status==='draft'?latest.value:undefined)
const receipts=computed(()=>progress.value.find(item=>item.month===month.value&&item.version===lockedRun.value?.version)
  ?? {sent:0,issues:0,total:0})
function runSummary(run: PayrollRun) {
  const cents = run.rows.reduce((sum, row) => sum + Math.round(Number(row.net || 0) * 100), 0)
  const total = (cents / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${run.rows.length} 人 · 实发合计 ¥${total}`
}

const steps = computed(() => {
  const p = attendance.value?.period
  const a = attendance.value?.analysis
  const punches = p?.punches.filter((v) => !v.voidReason).length ?? 0

  let att = { status: '读取中…', cls: 'pending', tone: 'todo' }
  let attDetail = '正在读取本月考勤状态'
  if (attendance.value && p && a) {
    if (p.locked) {
      att = { status: '已锁定', cls: 'success', tone: 'ok' }
      attDetail = `名单 ${p.people.length} 人 · 有效打卡 ${punches} 条 · 已可用于算薪`
    } else if (!p.punches.length) {
      att = { status: '尚未导入', cls: 'pending', tone: 'todo' }
      attDetail = attendance.value.hasRoster
        ? `请导入 ${month.value} 的打卡记录`
        : '请先在员工管理中建立在职档案'
    } else if (a.pending > 0) {
      att = { status: `待核对 ${a.pending} 项`, cls: 'warn', tone: 'warn' }
      attDetail = `有效打卡 ${punches} 条 · 处理完异常后即可锁定`
    } else {
      att = { status: '待锁定', cls: 'warn', tone: 'warn' }
      attDetail = `有效打卡 ${punches} 条 · 无待核对异常，可确认并锁定`
    }
  }

  if (p && !p.locked && p.punches.length && month.value >= currentMonth && !a?.pending) {
    att.status = '待月结'
    attDetail = '暂无待核对异常，月份结束后才能锁定考勤'
  }
  let pay = { status: '尚未生成', cls: 'pending', tone: 'todo' }
  let payDetail = '先锁定本月考勤，再生成工资条'
  if (lockedRun.value?.blocked || (!lockedRun.value && draftRun.value?.blocked)) {
    pay = { status: '需重算', cls: 'warn', tone: 'warn' }
    payDetail = lockedRun.value?.blocked || draftRun.value?.blocked || ''
  } else if (lockedRun.value) {
    pay = { status: `已锁定 · V${lockedRun.value.version}`, cls: 'success', tone: 'ok' }
    payDetail = `${runSummary(lockedRun.value)} · 可交给工资条发送`
  } else if (draftRun.value) {
    pay = { status: `草稿 · V${draftRun.value.version}`, cls: 'warn', tone: 'warn' }
    payDetail = `${runSummary(draftRun.value)} · 核对无误后请锁定`
  } else if (p?.locked) {
    pay = { status: '待生成', cls: 'warn', tone: 'warn' }
    payDetail = '考勤已锁定，可前往薪资管理生成工资条'
  }

  let send = { status: '待准备', cls: 'pending', tone: 'todo' }
  let sendDetail = '生成并锁定工资条后，即可选择工资条发送'
  const { sent, issues, total } = receipts.value
  if (pay.tone === 'ok' && total) {
    const done = sent === total
    send = {
      status: done ? '全部已发送' : issues ? '需处理' : sent ? '部分已发送' : '待发送',
      cls: done ? 'success' : 'warn',
      tone: done ? 'ok' : 'warn',
    }
    sendDetail =
      'V' +
      lockedRun.value?.version +
      ' · 已发送 ' +
      sent +
      ' / ' +
      total +
      ' 人' +
      (issues ? ' · ' + issues + ' 人失败或待核对' : '')
  }

  return [
    {
      title: '导入并锁定考勤',
      icon: 'clock',
      tab: 'attendance' as const,
      action: p?.locked ? '查看月度汇总' : !p?.punches.length ? '导入打卡记录' : a?.pending ? '核对异常' : '查看月度汇总',
      detail: attDetail,
      ...att,
    },
    {
      title: '生成并锁定工资条',
      icon: 'wallet',
      tab: 'payroll' as const,
      action: draftRun.value ? '核对工资草稿' : lockedRun.value ? '查看工资条' : '前往薪资管理',
      detail: payDetail,
      ...pay,
    },
    {
      title: '审核并发送工资条',
      icon: 'send',
      tab: ('send' as const),
      action: '进入工资条发送',
      detail: sendDetail,
      ...send,
    },
  ]
})

const next = computed(() => steps.value.findIndex((s) => s.tone !== 'ok'))
const done = computed(() => steps.value.filter((s) => s.tone === 'ok').length)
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
      <h2>工资发放流程</h2>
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
    <p v-if="loading" class="empty">正在读取流程进度…</p>
    <p v-else-if="error" class="alerts">{{ error }}，请刷新重试。</p>
    <template v-else>
      <div class="guide" aria-live="polite">
        <div>
          <small>{{ month }} · 已完成 {{ done }} / 3 步</small>
          <progress :value="done" max="3" aria-label="本月完成进度"/>
          <h3>
            {{ next === -1 ? '本期工资条已全部提交' : '第 ' + (next + 1) + ' 步 · ' + steps[next].title }}
          </h3>
          <p>{{ next === -1 ? '可在发送日志中查看提交结果。' : steps[next].detail }}</p>
        </div>
        <button class="btn primary" @click="emit('navigate', steps[next < 0 ? 2 : next].tab,lockedRun?.id)">
          {{ steps[next < 0 ? 2 : next].action }} →
        </button>
      </div>
      <ol aria-label="工资发放三步流程">
        <li v-for="(s, i) in steps" :key="s.tab" :class="{ current: i === next, done: s.tone === 'ok' }">
          <span class="num">{{ i + 1 }}</span>
          <button
            class="row"
            :aria-current="i === next ? 'step' : undefined"
            @click="emit('navigate', s.tab,lockedRun?.id)"
          >
            <span class="symbol"><Icon :name="s.icon" :size="22" /></span>
            <span class="text"
              ><strong>{{ s.title }}</strong
              ><small>{{ s.detail }}</small></span
            >
            <span class="badge" :class="s.cls">{{ s.tone === 'ok' ? '✓ ' : '' }}{{ s.status }}</span>
            <span class="link">{{ s.action }} →</span>
          </button>
        </li>
      </ol>
    </template>
  </section>
</template>
<style scoped>
progress{display:block;margin:9px 0;width:min(280px,100%);height:6px;accent-color:var(--primary)}

.desk {
  max-width: 1080px;
  margin: auto;
  color: #203544;
}
header,
.guide,
li,
.row,
.symbol,
.num {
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
.guide small,
.link {
  color: #057364;
  font-weight: 600;
}
h3 {
  font-size: 22px;
  margin: 8px 0;
  color: #084f49;
}
p,
.text small {
  font-size: 13px;
  line-height: 1.6;
  color: #536979;
  margin: 0;
}
ol {
  list-style: none;
  padding: 0;
  margin: 20px 0;
}
li {
  gap: 20px;
  position: relative;
  padding: 6px 0;
}
li:not(:last-child):before {
  content: '';
  position: absolute;
  left: 20px;
  top: 50%;
  height: 100%;
  width: 2px;
  background: #d2dfe4;
}
li.done:before {
  background: #6bc4ae;
}
.num,
.symbol {
  justify-content: center;
  width: 42px;
  height: 42px;
  flex: none;
}
.num {
  position: relative;
  border-radius: 50%;
  background: #edf2f6;
  color: #586d7b;
  font-size: 18px;
  font-weight: 700;
  border: 2px solid #d2dfe4;
  box-sizing: border-box;
}
.current .num,
.done .num {
  background: #087c6e;
  color: white;
  border-color: #087c6e;
}
.current .num {
  box-shadow: 0 0 0 5px #d9f2ec;
}
.row {
  flex: 1;
  gap: 18px;
  background: white;
  border: 1px solid #dbe4e9;
  border-radius: 14px;
  padding: 18px 22px;
  text-align: left;
  cursor: pointer;
  color: inherit;
  font: inherit;
  min-width: 0;
}
.row:hover,
.current .row {
  border-color: #11927e;
  background: #f8fffd;
  box-shadow: 0 3px 12px #087c6e10;
}
.symbol {
  border-radius: 12px;
  color: #087c6e;
  background: #e8f7f3;
}
.text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.text small {
  display: block;
  margin-top: 5px;
}
.link {
  min-width: 110px;
  text-align: right;
  font-size: 13px;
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
  li {
    gap: 10px;
  }
  .num {
    width: 30px;
    height: 30px;
    font-size: 15px;
  }
  li:not(:last-child):before {
    left: 14px;
  }
  .symbol {
    display: none;
  }
  .row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 9px;
    padding: 14px;
  }
  .text {
    grid-column: 1/-1;
  }
  .link {
    min-width: 0;
  }
  .badge {
    justify-self: start;
  }
  h3 {
    font-size: 18px;
  }
}
</style>
