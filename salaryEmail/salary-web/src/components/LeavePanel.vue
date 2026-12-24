<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { req } from '../api'
import { leaveTypes, type LeaveList, type LeaveRequest } from '../../shared/leave'
import type { OvertimeList, OvertimeRequest } from '../../shared/overtime'

const props = defineProps<{ kind: 'leave' | 'overtime'; role: string; employeeId: string; initialPage?: 'review' | 'mine' | 'apply' }>()
const emit = defineEmits<{ 'open-attendance': [month: string] }>()
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
const form = ref({ type: '年假', from: today, to: today, reason: '' })
const start = ref({ hour: '', minute: '00' })
const end = ref({ hour: '', minute: '00' })
const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
const minutesList = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'))
watch(() => form.value.from, from => { if (from > form.value.to) form.value.to = from })
const application = computed(() => ({
  ...form.value,
  startTime: start.value.hour ? start.value.hour + ':' + start.value.minute : '',
  endTime: end.value.hour ? end.value.hour + ':' + end.value.minute : '',
}))
const timeSelected = computed(() => {
  const { from, to, startTime, endTime } = application.value
  return !!(from && to && startTime && endTime)
})
const invalidTime = computed(() => {
  const { from, to, startTime, endTime } = application.value
  return timeSelected.value && from + startTime >= to + endTime
})
const durationUrl = computed(() => {
  if (!timeSelected.value || invalidTime.value) return ''
  const { from, to, startTime, endTime } = application.value
  return '/api/leave/duration?' + new URLSearchParams({ from, to, startTime, endTime })
})
const effectiveMinutes = ref<number>()
const checkingDuration = ref(false)
watch(durationUrl, (url, _, onCleanup) => {
  effectiveMinutes.value = undefined
  checkingDuration.value = !!url
  if (!url) return
  const controller = new AbortController()
  const timer = setTimeout(async () => {
    try {
      const result = await req<{ minutes: number }>(url, { signal: controller.signal })
      if (!controller.signal.aborted) effectiveMinutes.value = result.minutes
    } catch {
      // 提交时仍由服务端按最新班次校验，并显示具体错误。
    } finally {
      if (!controller.signal.aborted) checkingDuration.value = false
    }
  }, 250)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
})
function durationLabel(value: number) {
  return Math.floor(value / 60) + ' 小时' + (value % 60 ? ' ' + value % 60 + ' 分钟' : '')
}
function requestTime(request: Pick<LeaveRequest,'from'|'to'|'startTime'|'endTime'|'startHalf'|'endHalf'>) {
  const start = request.startTime ?? (request.startHalf === 'pm' ? '下午' : '上午')
  const end = request.endTime ?? (request.endHalf === 'am' ? '上午' : '下午')
  return request.from + ' ' + start + ' 至 ' + (request.from === request.to ? '' : request.to + ' ') + end
}
const busy = ref(false)
const loading = ref(true)
const error = ref('')
const notice = ref('')
const leave = ref<LeaveList>({ hasApprovalAccess: false, isBackupApprover: false, annualQuota: null, compQuota: null, requests: [], historical: [] })
const overtime = ref<OvertimeList>({ hasApprovalAccess: false, isBackupApprover: false, compQuota: null, requests: [] })
const page = ref<'apply' | 'mine' | 'review' | 'all'>(
  props.initialPage ?? (props.employeeId ? 'apply' : 'all'),
)
const decision = ref<{ id: string; action: string; label: string; note: string }>()
const statuses: Record<LeaveRequest['status'], string> = {
  pending: '待审批', approved: '已批准', rejected: '已驳回', withdrawn: '已撤回',
  cancel_pending: '撤销待审批', cancelled: '已撤销',
}
const otStatuses: Record<OvertimeRequest['status'], string> = {
  pending: '待审批', approved: '已批准', rejected: '已驳回', withdrawn: '已撤回',
}
const leaveWaiting = computed(() => leave.value.requests.filter(r => r.canReview && ['pending', 'cancel_pending'].includes(r.status)))
const otWaiting = computed(() => overtime.value.requests.filter(r => r.canReview && r.status === 'pending'))
const waiting = computed(() => props.kind === 'leave' ? leaveWaiting.value : otWaiting.value)
const hasApprovalAccess = computed(() => props.kind === 'leave' ? leave.value.hasApprovalAccess : overtime.value.hasApprovalAccess)
const isBackupApprover = computed(() => props.kind === 'leave' ? leave.value.isBackupApprover : overtime.value.isBackupApprover)
/** 申请页按所选假别给出轻量额度提示，额度总览统一放在工作台 */
const quotaHint = computed(() => {
  if (props.kind !== 'leave' || page.value !== 'apply') return ''
  if (form.value.type === '年假' && leave.value.annualQuota) {
    const q = leave.value.annualQuota
    return `${q.year} 年度年假：已用 ${q.usedDays} 天，剩余 ${q.remainingDays} 天（${q.hoursPerDay} 小时/天；次年 1 月重置）`
  }
  if (form.value.type === '调休' && leave.value.compQuota) {
    const c = leave.value.compQuota
    return `调休额度：已折算 ${c.earnedHours} 小时，已用 ${c.usedHours} 小时，剩余 ${c.remainingHours} 小时（加班 1:1 折算）`
  }
  return ''
})
const leaveRows = computed(() => {
  if (page.value === 'mine') return leave.value.requests.filter(r => r.employeeId === props.employeeId)
  if (page.value === 'review') return leaveWaiting.value
  return props.role === 'admin' || props.role === 'hr' ? leave.value.requests : leave.value.requests.filter(r => r.canReview)
})
const otRows = computed(() => {
  if (page.value === 'mine') return overtime.value.requests.filter(r => r.employeeId === props.employeeId)
  if (page.value === 'review') return otWaiting.value
  return props.role === 'admin' || props.role === 'hr' ? overtime.value.requests : overtime.value.requests.filter(r => r.canReview)
})
const tabs = computed<{ id: typeof page.value; name: string }[]>(() => [
  ...(props.employeeId ? [
    { id: 'apply' as const, name: props.kind === 'leave' ? '提交请假' : '提交加班' },
    { id: 'mine' as const, name: '我的申请' },
  ] : []),
  ...(hasApprovalAccess.value ? [
    { id: 'review' as const, name: '待我审批' + (waiting.value.length ? '（' + waiting.value.length + '）' : '') },
    { id: 'all' as const, name: props.role === 'admin' || props.role === 'hr' ? '全部记录' : '审批记录' },
  ] : []),
])
function defaultPage() {
  if (props.employeeId) return 'apply'
  return hasApprovalAccess.value ? 'review' : 'all'
}
async function load() {
  const [l, o] = await Promise.all([
    req<LeaveList>('/api/leave/requests'),
    req<OvertimeList>('/api/overtime/requests'),
  ])
  leave.value = l
  overtime.value = o
  const allowed = tabs.value.map(t => t.id)
  if (!allowed.includes(page.value)) page.value = allowed[0] ?? defaultPage()
  if (props.employeeId && !hasApprovalAccess.value && (page.value === 'review' || page.value === 'all')) page.value = 'mine'
}
onMounted(async () => {
  try { await load() }
  catch (e) { error.value = (e as Error).message }
  finally { loading.value = false }
})
async function post(path: string, body: object, feedback: string, after?: () => void) {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try {
    await req(path, { method: 'POST', body: JSON.stringify(body) })
    after?.()
    notice.value = feedback
    await load()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
function submit() {
  if (invalidTime.value || !timeSelected.value || effectiveMinutes.value === 0) return
  return post('/api/leave/requests', application.value, '申请已提交', () => {
    form.value.reason = ''
    start.value = { hour: '', minute: '00' }
    end.value = { hour: '', minute: '00' }
    page.value = 'mine'
  })
}
function updateRequest() {
  if (!decision.value) return
  const { id, action, note } = decision.value
  return post('/api/leave/requests/' + encodeURIComponent(id), { action, note }, '处理结果已保存', () => {
    decision.value = undefined
  })
}

// 加班申请：与请假共用审批人、状态流转与留痕，批准后 1:1 计入调休额度
const otForm = ref({ from: today, to: today, reason: '' })
const otStart = ref({ hour: '', minute: '00' })
const otEnd = ref({ hour: '', minute: '00' })
watch(() => otForm.value.from, from => { if (from > otForm.value.to) otForm.value.to = from })
const otApplication = computed(() => ({
  ...otForm.value,
  startTime: otStart.value.hour ? otStart.value.hour + ':' + otStart.value.minute : '',
  endTime: otEnd.value.hour ? otEnd.value.hour + ':' + otEnd.value.minute : '',
}))
const otTimeSelected = computed(() => {
  const { from, to, startTime, endTime } = otApplication.value
  return !!(from && to && startTime && endTime)
})
const otInvalidTime = computed(() => {
  const { from, to, startTime, endTime } = otApplication.value
  return otTimeSelected.value && from + startTime >= to + endTime
})
const otMinutes = ref<number>()
const otChecking = ref(false)
const otDurationUrl = computed(() => {
  if (!otTimeSelected.value || otInvalidTime.value) return ''
  const { from, to, startTime, endTime } = otApplication.value
  return '/api/overtime/duration?' + new URLSearchParams({ from, to, startTime, endTime })
})
watch(otDurationUrl, (url, _, onCleanup) => {
  otMinutes.value = undefined
  otChecking.value = !!url
  if (!url) return
  const controller = new AbortController()
  const timer = setTimeout(async () => {
    try {
      const result = await req<{ minutes: number }>(url, { signal: controller.signal })
      if (!controller.signal.aborted) otMinutes.value = result.minutes
    } catch {
      // 提交时仍由服务端按最新班次校验，并显示具体错误。
    } finally {
      if (!controller.signal.aborted) otChecking.value = false
    }
  }, 250)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
})
const otHint = computed(() => {
  const c = overtime.value.compQuota
  return c ? `当前调休余额 ${c.remainingHours} 小时（已折算 ${c.earnedHours} 小时 · 已用 ${c.usedHours} 小时）` : ''
})
function otRequestTime(r: OvertimeRequest) {
  return requestTime({ from: r.date, to: r.toDate || r.date, startTime: r.startTime, endTime: r.endTime })
}
function submitOvertime() {
  if (otInvalidTime.value || !otTimeSelected.value || !otMinutes.value) return
  return post('/api/overtime/requests', otApplication.value, '加班申请已提交', () => {
    otForm.value.reason = ''
    otStart.value = { hour: '', minute: '00' }
    otEnd.value = { hour: '', minute: '00' }
    page.value = 'mine'
  })
}
function updateOvertime() {
  if (!decision.value) return
  const { id, action, note } = decision.value
  return post('/api/overtime/requests/' + encodeURIComponent(id), { action, note }, '处理结果已保存', () => {
    decision.value = undefined
  })
}
</script>
<template>
  <section class="card leave-panel">
    <nav v-if="tabs.length" class="payroll-nav" aria-label="审批子导航">
      <button v-for="tab in tabs" :key="tab.id" :aria-current="page===tab.id?'page':undefined"
        :disabled="busy" @click="page=tab.id;decision=undefined;error=notice=''">{{ tab.name }}</button>
    </nav>
    <p v-if="isBackupApprover && (page==='review'||page==='all')" class="setup-note">
      备用审批人：仅在部门负责人本人{{ props.kind==='leave'?'请假':'加班' }}，或负责人未设置 / 停用 / 未开通账号时参与审批。
    </p>
    <p v-if="loading" class="empty">正在读取申请记录…</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="error" class="alerts" role="alert">{{ error }}</p>

    <template v-if="!loading && props.kind === 'leave'">
      <form v-if="page==='apply'" class="card application" @submit.prevent="submit">
        <div class="application-header">
          <h3>提交请假</h3>
          <label class="field leave-type">假别
            <select v-model="form.type"><option v-for="type in leaveTypes" :key="type">{{ type }}</option></select>
          </label>
        </div>
        <p v-if="quotaHint" class="mini muted">{{ quotaHint }}</p>
        <div class="time-range">
          <fieldset class="time-group">
            <legend>开始</legend>
            <label class="field">开始日期<input type="date" required v-model="form.from" min="2000-01-01" max="2099-12-31"/></label>
            <div class="field">
              <span>开始时间</span>
              <div class="clock-picker">
                <select v-model="start.hour" required aria-label="开始小时（24 小时制）">
                  <option value="" disabled>时</option>
                  <option v-for="hour in hours" :key="hour" :value="hour">{{ hour }}</option>
                </select>
                <span aria-hidden="true">:</span>
                <select v-model="start.minute" aria-label="开始分钟">
                  <option v-for="minute in minutesList" :key="minute" :value="minute">{{ minute }}</option>
                </select>
              </div>
            </div>
          </fieldset>
          <fieldset class="time-group">
            <legend>结束</legend>
            <label class="field">结束日期<input type="date" required v-model="form.to" :min="form.from" max="2099-12-31"/></label>
            <div class="field">
              <span>结束时间</span>
              <div class="clock-picker">
                <select v-model="end.hour" required aria-label="结束小时（24 小时制）" :aria-invalid="invalidTime" aria-describedby="leave-time-hint">
                  <option value="" disabled>时</option>
                  <option v-for="hour in hours" :key="hour" :value="hour">{{ hour }}</option>
                </select>
                <span aria-hidden="true">:</span>
                <select v-model="end.minute" aria-label="结束分钟" :aria-invalid="invalidTime" aria-describedby="leave-time-hint">
                  <option v-for="minute in minutesList" :key="minute" :value="minute">{{ minute }}</option>
                </select>
              </div>
            </div>
          </fieldset>
        </div>
        <p id="leave-time-hint" :class="invalidTime?'alerts':'muted mini'" aria-live="polite">
          {{invalidTime?'结束日期和时间必须晚于开始日期和时间。':'时间采用 24 小时制，考勤按所选时段与实际班次的重叠时间计算。'}}
        </p>
        <p v-if="checkingDuration || effectiveMinutes !== undefined" :class="effectiveMinutes===0?'alerts':'mini muted'" role="status">
          {{ checkingDuration ? '正在核对班次…' : effectiveMinutes === 0
            ? '所选时段没有可计入考勤的工作时间，请核对日期和班次。' : '计入考勤 ' + durationLabel(effectiveMinutes!) }}
        </p>
        <label class="field">请假事由（选填）<textarea v-model.trim="form.reason" rows="3" maxlength="400"
          placeholder="简要说明请假原因"/></label>
        <div class="application-actions">
          <span v-if="timeSelected && !invalidTime" class="mini muted">{{requestTime(application)}}</span>
          <button class="btn primary" :disabled="busy||invalidTime||checkingDuration||effectiveMinutes===0">提交申请</button>
        </div>
      </form>
      <template v-else>
        <div v-if="!leaveRows.length" class="empty">{{page==='review'?'目前没有需要你审批的申请':'暂无请假申请'}}</div>
        <article v-for="r in leaveRows" :key="r.id" class="card request">
          <div class="panel-head">
            <div>
              <h3>{{ r.name }} · {{ r.type }}</h3>
              <small>{{ r.department }} · {{ requestTime(r) }}</small>
            </div>
            <span class="spacer"/>
            <span class="badge" :class="r.status==='approved'?'success':r.status.endsWith('pending')?'warn':''">{{ statuses[r.status] }}</span>
          </div>
          <p v-if="r.effectiveMinutes !== undefined" :class="r.effectiveMinutes===0?'alerts':'mini muted'">
            {{ r.effectiveMinutes === 0
              ? (r.employeeId===employeeId
                ? '当前时段无有效请假工时，请撤回申请后重新选择时段。'
                : r.canReview
                  ? '当前时段无有效请假工时，请驳回申请并提醒员工重新选择时段。'
                  : '当前时段无有效请假工时。')
              : '计入考勤 ' + durationLabel(r.effectiveMinutes) }}
          </p>
          <p v-if="r.reason" class="note">{{ r.reason }}</p>
          <div v-if="r.lockedMonths.length" class="alerts sync-months">
            <strong>待同步考勤</strong>
            <span v-if="role==='employee'">{{ r.lockedMonths.join('、') }}</span>
            <template v-else>
              <button v-for="month in r.lockedMonths" :key="month" type="button" class="btn sm"
                @click="emit('open-attendance',month)">查看 {{ month }} 考勤 →</button>
            </template>
          </div>
          <details>
            <summary>申请与审批记录</summary>
            <ul><li v-for="(h,i) in r.history" :key="i">{{ new Date(h.at).toLocaleString('zh-CN') }} · {{ h.actor }} · {{ h.action }}<span v-if="h.note"> · {{ h.note }}</span></li></ul>
          </details>
          <div class="toolbar" v-if="decision?.id!==r.id">
            <template v-if="r.canReview && ['pending','cancel_pending'].includes(r.status)">
              <button class="btn primary" :disabled="busy || r.effectiveMinutes===0" @click="decision={id:r.id,action:'approve',label:r.status==='pending'?'批准请假':'同意撤销',note:''}">{{r.status==='pending'?'批准请假':'同意撤销'}}</button>
              <button class="btn" :disabled="busy" @click="decision={id:r.id,action:'reject',label:r.status==='cancel_pending'?'驳回撤销申请':'驳回请假',note:''}">
                {{ r.status==='cancel_pending' ? '驳回撤销申请' : '驳回请假' }}
              </button>
            </template>
            <button v-if="r.employeeId===employeeId && r.status==='pending'" class="btn" :disabled="busy" @click="decision={id:r.id,action:'withdraw',label:'撤回申请',note:''}">撤回申请</button>
            <button v-if="r.employeeId===employeeId && r.status==='approved'" class="btn" :disabled="busy" @click="decision={id:r.id,action:'requestCancel',label:'申请撤销',note:''}">申请撤销</button>
          </div>
          <form v-else @submit.prevent="updateRequest">
            <p v-if="decision.action==='reject' && r.status==='cancel_pending'" class="setup-note">驳回撤销申请后，原请假仍有效。</p>
            <label v-if="decision.action!=='withdraw'" class="field">
              {{ decision.action==='requestCancel' ? '撤销事由（选填）' : '处理意见（选填）' }}
              <textarea v-model.trim="decision.note" rows="2" maxlength="400"/>
            </label>
            <div class="toolbar"><button class="btn primary" :disabled="busy">确认{{ decision.label }}</button>
              <button type="button" class="btn" :disabled="busy" @click="decision=undefined">取消</button></div>
          </form>
        </article>
        <details v-if="page==='all' && leave.historical.length" class="card">
          <summary>历史人工登记（{{ leave.historical.length }} 条）</summary>
          <ul><li v-for="r in leave.historical" :key="r.id">{{ r.date }} · {{ r.name }} · {{ r.type }} · {{ r.hours }} 小时<span v-if="r.reason"> · {{ r.reason }}</span></li></ul>
        </details>
      </template>
    </template>

    <template v-else-if="!loading">
      <form v-if="page==='apply'" class="card application" @submit.prevent="submitOvertime">
        <div class="application-header">
          <h3>提交加班</h3>
          <span class="mini muted">批准后在岗时长按 1:1 折算调休</span>
        </div>
        <p v-if="otHint" class="mini muted">{{ otHint }}</p>
        <div class="time-range">
          <fieldset class="time-group">
            <legend>开始</legend>
            <label class="field">开始日期<input type="date" required v-model="otForm.from" min="2000-01-01" max="2099-12-31"/></label>
            <div class="field">
              <span>开始时间</span>
              <div class="clock-picker">
                <select v-model="otStart.hour" required aria-label="开始小时（24 小时制）">
                  <option value="" disabled>时</option>
                  <option v-for="hour in hours" :key="hour" :value="hour">{{ hour }}</option>
                </select>
                <span aria-hidden="true">:</span>
                <select v-model="otStart.minute" aria-label="开始分钟">
                  <option v-for="minute in minutesList" :key="minute" :value="minute">{{ minute }}</option>
                </select>
              </div>
            </div>
          </fieldset>
          <fieldset class="time-group">
            <legend>结束</legend>
            <label class="field">结束日期<input type="date" required v-model="otForm.to" :min="otForm.from" max="2099-12-31"/></label>
            <div class="field">
              <span>结束时间</span>
              <div class="clock-picker">
                <select v-model="otEnd.hour" required aria-label="结束小时（24 小时制）" :aria-invalid="otInvalidTime" aria-describedby="ot-time-hint">
                  <option value="" disabled>时</option>
                  <option v-for="hour in hours" :key="hour" :value="hour">{{ hour }}</option>
                </select>
                <span aria-hidden="true">:</span>
                <select v-model="otEnd.minute" aria-label="结束分钟" :aria-invalid="otInvalidTime" aria-describedby="ot-time-hint">
                  <option v-for="minute in minutesList" :key="minute" :value="minute">{{ minute }}</option>
                </select>
              </div>
            </div>
          </fieldset>
        </div>
        <p id="ot-time-hint" :class="otInvalidTime?'alerts':'muted mini'" aria-live="polite">
          {{ otInvalidTime ? '结束日期和时间必须晚于开始日期和时间。' : '时间采用 24 小时制，可跨次日；工作日加班起点与周末不计入时段可在「规则设置 → 加班时长规则」设置，单次最多 12 小时。' }}
        </p>
        <p v-if="otChecking || otMinutes !== undefined" :class="otMinutes===0?'alerts':'mini muted'" role="status">
          {{ otChecking ? '正在核对班次…' : otMinutes === 0
            ? '所选时段没有可计入加班的工时，请核对日期和班次。'
            : '有效加班 ' + durationLabel(otMinutes!) + ' · 折算调休 ' + durationLabel(otMinutes!) }}
        </p>
        <label class="field">加班事由（选填）<textarea v-model.trim="otForm.reason" rows="3" maxlength="400"
          placeholder="简要说明加班原因"/></label>
        <div class="application-actions">
          <span v-if="otTimeSelected && !otInvalidTime" class="mini muted">{{ requestTime(otApplication) }}</span>
          <button class="btn primary" :disabled="busy||otInvalidTime||otChecking||!otMinutes">提交申请</button>
        </div>
      </form>
      <template v-else>
        <div v-if="!otRows.length" class="empty">{{page==='review'?'目前没有需要你审批的加班申请':'暂无加班申请'}}</div>
        <article v-for="r in otRows" :key="r.id" class="card request">
          <div class="panel-head">
            <div>
              <h3>{{ r.name }} · 加班 {{ durationLabel(r.minutes) }}</h3>
              <small>{{ r.department }} · {{ otRequestTime(r) }}</small>
            </div>
            <span class="spacer"/>
            <span class="badge" :class="r.status==='approved'?'success':r.status==='pending'?'warn':''">{{ otStatuses[r.status] }}</span>
          </div>
          <p class="mini muted">按 1:1 折算调休 {{ durationLabel(r.minutes) }}（批准后可申请调休）</p>
          <p v-if="r.reason" class="note">{{ r.reason }}</p>
          <details>
            <summary>申请与审批记录</summary>
            <ul><li v-for="(h,i) in r.history" :key="i">{{ new Date(h.at).toLocaleString('zh-CN') }} · {{ h.actor }} · {{ h.action }}<span v-if="h.note"> · {{ h.note }}</span></li></ul>
          </details>
          <div class="toolbar" v-if="decision?.id!==r.id">
            <template v-if="r.canReview && r.status==='pending'">
              <button class="btn primary" :disabled="busy" @click="decision={id:r.id,action:'approve',label:'批准加班',note:''}">批准加班</button>
              <button class="btn" :disabled="busy" @click="decision={id:r.id,action:'reject',label:'驳回加班',note:''}">驳回加班</button>
            </template>
            <button v-if="r.employeeId===employeeId && r.status==='pending'" class="btn" :disabled="busy" @click="decision={id:r.id,action:'withdraw',label:'撤回申请',note:''}">撤回申请</button>
          </div>
          <form v-else @submit.prevent="updateOvertime">
            <label v-if="decision.action!=='withdraw'" class="field">处理意见（选填）
              <textarea v-model.trim="decision.note" rows="2" maxlength="400"/>
            </label>
            <div class="toolbar"><button class="btn primary" :disabled="busy">确认{{ decision.label }}</button>
              <button type="button" class="btn" :disabled="busy" @click="decision=undefined">取消</button></div>
          </form>
        </article>
      </template>
    </template>
  </section>
</template>

<style scoped>
.leave-panel .payroll-nav{margin-top:0}
.application{max-width:820px;padding:clamp(14px,3vw,26px);border-color:#dbe5ea;border-radius:16px}
.application .field{font-weight:600;color:#254658}
.application .field :is(input,select,textarea){min-height:40px;border-radius:8px;background:#fff;font-weight:400}
.application .field textarea{min-height:88px}
.application-header,.application-actions{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.application-header{padding-bottom:14px;border-bottom:1px solid var(--border)}
.application-header .leave-type{min-width:min(180px,100%);margin-bottom:0}
.time-range{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:16px}
.time-group{min-width:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:0;padding:12px 14px 14px;border:1px solid #dbe5ea;border-radius:12px;background:#f5f8fa}
.time-group legend{padding:1px 8px;border-radius:5px;background:#e5eff3;color:#254658;font-size:13px;font-weight:700}
.time-group .field{min-width:0;margin:0}
.time-group input{min-width:0;width:100%}
.time-group p{grid-column:1/-1;margin:0}
.clock-picker{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:4px}
.clock-picker select{min-width:0;width:100%;padding-inline:5px;font-variant-numeric:tabular-nums}
.clock-picker span{color:var(--muted)}
.application-actions{justify-content:flex-end;border-top:1px solid var(--border);padding-top:12px}
.application-actions span{margin-right:auto;padding:7px 10px;border-radius:7px;background:#edf6f3;color:#22584b;font-weight:600;overflow-wrap:anywhere}
@media(max-width:720px){.time-range{grid-template-columns:1fr}}
@media(max-width:450px){
  .application-header .leave-type,.application-actions .btn{width:100%}
  .application-actions span{width:100%}
}
@media(max-width:340px){.time-group{grid-template-columns:1fr}}
.request{margin-bottom:12px}
.request h3,.application h3{margin:0 0 6px}
.field{margin-bottom:12px}
.note{white-space:pre-wrap;overflow-wrap:anywhere}
details{margin-block:10px}
summary{cursor:pointer}
li{margin:5px 0;overflow-wrap:anywhere}
.sync-months{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-block:10px}
</style>
