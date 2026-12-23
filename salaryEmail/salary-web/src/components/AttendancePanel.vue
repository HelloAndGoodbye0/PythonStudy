<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted } from 'vue'
import { req } from '../api'
import { dates, minutes, makeupSlot, type View, type Daily } from '../../shared/attendance'
import AttendanceImport from './AttendanceImport.vue'
import AttendanceSettings from './AttendanceSettings.vue'
import Icon from './Icon.vue'

const props = defineProps<{ readonly?: boolean; initialMonth?: string; guided?:boolean; canPay?:boolean }>()
const emit=defineEmits<{month:[string];payroll:[]}>()
const pages = ['导入打卡记录', '考勤概览', '员工月历', '异常处理', '月度汇总', '考勤设置', '请假记录']
const page = ref(0)
const now = new Date(Date.now() + 8 * 3600000)
const month = ref(props.initialMonth || now.toISOString().slice(0, 7))
watch(month,m=>{if(m)emit('month',m)})
const url = computed(() => '/api/attendance/' + month.value)
const state = ref<View>()
const p = computed(() => state.value?.period)
const a = computed(() => state.value?.analysis)
const busy = ref(false),
  message = ref(''),
  error = ref('')
const query = ref(''),
  day = ref(''),
  current = ref(1)
const importKey = ref(0)
const days = computed(() => dates(month.value))
const people = computed(() => new Map(p.value?.people.map((c) => [c.id, c])))
const employee = ref('')
const employeeDays = computed(() => a.value?.daily.filter((d) => d.person === employee.value) || [])
function calendarStatus(day: Daily) {
  if (day.status === '确认出勤') return '正常'
  if (day.status === '确认缺勤') return '缺勤'
  if (day.status !== '认可打卡') return day.status
  if (!day.work) return '休息'
  const issues = [
    day.late > 0 && '迟到',
    day.early > 0 && '早退',
    day.missedCount > 0 && '缺卡',
    day.absent > 0 && '缺勤',
  ].filter(Boolean)
  return issues.join('、') || (day.worked > 0 ? '正常' : day.status)
}
function calendarNotes(day: Daily) {
  const notes: { kind: 'makeup' | 'review'; label: string }[] = []
  if (day.makeupCount > 0) {
    notes.push({ kind: 'makeup', label: day.makeupCount === 1 ? '已补卡' : '已补卡 ×' + day.makeupCount })
  }
  if (['确认出勤', '确认缺勤', '认可打卡'].includes(day.status)) {
    notes.push({ kind: 'review', label: '已核对' })
  }
  return notes
}
const firstColumn = computed(() => ((new Date(days.value[0] + 'T00:00:00').getDay() + 6) % 7) + 1)
watch(people, (list) => {
  if (list.size && !list.has(employee.value)) employee.value = list.keys().next().value || ''
})
watch(employee, () => {
  day.value = ''
  current.value = 1
})
function showMonth(id: string) {
  go(2)
  employee.value = id
}
const unresolved = computed(() => a.value?.daily.filter((d) => d.pending) || [])
const hours = (n: number) => Number((n / 60).toFixed(2))
function who(id: string) {
  const c = people.value.get(id)
  return c ? c.name + ' · ' + c.empNo : ''
}
function hit(id: string) {
  return (who(id) + ' ' + people.value.get(id)?.department)
    .toLowerCase()
    .includes(query.value.trim().toLowerCase())
}
const daily = computed(() =>
  (page.value === 3 ? unresolved.value : a.value?.daily || []).filter(
    (d) =>
      (!day.value || d.date === day.value) &&
      (page.value === 2 ? d.person === employee.value : hit(d.person)),
  ),
)
const punches = computed(
  () =>
    p.value?.punches
      .filter((v) => (!day.value || day.value === v.date) && hit(v.person))
      .slice()
      .reverse() || [],
)
const summary = computed(() => a.value?.summary.filter((v) => hit(v.id)) || [])
const count = computed(
  () =>
    [punches.value.length, 0, daily.value.length, daily.value.length, summary.value.length, 0, p.value?.leaves?.length ?? 0][page.value],
)
const size = 31
function slice<T>(rows: T[]) {
  return rows.slice((current.value - 1) * size, current.value * size)
}
watch([page, day, query], () => (current.value = 1))
const metrics = computed(() => [
  { name: '本次导入员工', n: p.value?.importedPeople ?? 0, target: 0, icon: 'users' },
  {
    name: '有效打卡',
    n: p.value?.punches.filter((v) => !v.voidReason).length || 0,
    target: 0,
    icon: 'clock',
  },
  { name: '待核对人次', n: unresolved.value.length, target: 3, icon: 'alert' },
  { name: '已核对人次', n: p.value?.resolutions.length || 0, target: 2, icon: 'logs' },
])
function go(n: number) {
  page.value = n
  day.value = query.value = message.value = error.value = ''
  current.value = 1
}
function finishImport(value: View) {
  importKey.value++
  day.value = query.value = ''
  go(value.analysis.pending ? 3 : 4)
  apply(value)
  message.value='已导入 '+value.period.importedPeople+' 人 · '+validPunches.value+' 条有效打卡，'+(value.analysis.pending?'请逐项核对异常':'请核对月度汇总')
}
function apply(value: View) {
  if (value.period.month !== month.value) return
  state.value = value
  current.value = 1
  message.value = value.period.events[0]?.action || ''
}
async function load() {
  const path = url.value
  if (!/^20\d\d-\d\d$/.test(month.value)) return
  busy.value = true
  error.value = message.value = ''
  state.value = undefined
  try {
    const res = await req<View>(path)
    if (url.value === path) state.value = res
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
async function switchImportMonth(target: string) {
  const path = '/api/attendance/' + target
  const next = await req<View>(path)
  if (next.period.locked) throw Error(target + ' 已锁定，无法导入。')
  month.value = target
  state.value = next
  day.value = query.value = message.value = error.value = ''
  current.value = 1
  await nextTick()
}
onMounted(async()=>{
  await load()
  if(props.guided && (p.value?.locked || p.value?.punches.length))go(!p.value.locked && a.value?.pending ? 3 : 4)
})
async function save(body: Record<string, unknown>,advance=false) {
  if (!p.value || busy.value) return
  busy.value = true
  message.value = error.value = ''
  try {
    const value = await req<View>(url.value, {
      method: 'POST',
      body: JSON.stringify({ ...body, version: p.value.version, revision: p.value.revision ?? null }),
    })
    apply(value)
    dialog.value?.close()
    if(advance && action.value==='resolve' && page.value===3){
      const next=daily.value[0]
      if(next)await open('resolve','核对异常',next.person,next.date)
      else if(unresolved.value.length)go(3)
      else go(4)
    }
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
const dialog = ref<HTMLDialogElement>()
const action = ref(''),
  heading = ref('')
const form = ref({
  id: '',
  person: '',
  date: '',
  time: '',
  reason: '',
  kind: '',
  hours: 8,
  leaveType: '事假',
})
const selected = ref<Daily>()
function makeupTypeOf(time: string) {
  const r = p.value!.rules
  const midday = (minutes(r.lunch) + minutes(r.resume)) / 2
  return minutes(time.slice(0, 5)) < midday ? 'onDuty' : 'offDuty'
}
const makeupType = computed(() => p.value && form.value.time ? makeupTypeOf(form.value.time) : null)
function makeupUsed(type: 'onDuty' | 'offDuty') {
  return p.value?.punches.filter((v) => v.person === form.value.person && !v.voidReason && v.makeupType === type).length ?? 0
}
function makeupLimit(type: 'onDuty' | 'offDuty') {
  return type === 'onDuty'
    ? (p.value?.rules.makeupOnDutyLimit ?? 1)
    : (p.value?.rules.makeupOffDutyLimit ?? 3)
}
const existingMakeup = computed(() => {
  const period = p.value
  const { person, date, time } = form.value
  if (action.value !== 'punch' || !period || !time) return undefined
  return period.punches.find(record =>
    !record.voidReason && record.makeupType && record.person === person && record.date === date &&
    makeupSlot(period.rules, record.time) === makeupSlot(period.rules, time),
  )
})
const onDutyLate = computed(() => action.value === 'punch' &&
  a.value?.daily.some(row => row.person === form.value.person && row.date === form.value.date && row.onDutyLate),
)
const wrongMakeupType = computed(() => onDutyLate.value && makeupType.value === 'offDuty')
const quotaExhausted = computed(() => action.value === 'punch' && makeupType.value &&
  makeupUsed(makeupType.value) >= makeupLimit(makeupType.value),
)
const makeupPresets = computed(() => {
  const rules = p.value?.rules
  if (!rules) return []
  const start = { label: '上班', time: rules.start }
  const end = { label: '下班', time: rules.end }
  return rules.punches === 4
    ? [start, { label: '午休', time: rules.lunch }, { label: '返岗', time: rules.resume }, end]
    : [start, end]
})
const leaveRows = computed(() => [...(p.value?.leaves ?? [])].sort((a, b) => b.date.localeCompare(a.date)))
async function open(op: string, title: string, person = '', date = '', time = '', id = '') {
  error.value = message.value = ''
  selected.value = a.value?.daily.find((d) => d.person === person && d.date === date)
  heading.value = title
  action.value = op
  const d = date || days.value[0]
  const r = p.value!.rules
  const clock = time || (op === 'punch' ? '' : r.start)
  form.value = {
    id,
    person: person || p.value!.people[0]?.id || '',
    date: d,
    time: clock,
    reason: '',
    kind:
      op === 'resolve'
        ? !selected.value?.work || (selected.value?.worked && !selected.value?.status.includes('缺卡'))
          ? '认可打卡'
          : '确认出勤'
        : '',
    hours: 8,
    leaveType: '事假',
  }
  await nextTick()
  dialog.value?.showModal()
}
function submitBody() {
  if (action.value === 'leaveRemove')
    return {
      action: 'leave',
      remove: true,
      id: form.value.id,
      person: form.value.person,
      date: form.value.date,
      reason: form.value.reason,
    }
  if (action.value === 'leave')
    return {
      action: 'leave',
      person: form.value.person,
      date: form.value.date,
      hours: form.value.hours,
      type: form.value.leaveType,
      reason: form.value.reason,
    }
  if (action.value === 'punch')
    return { ...form.value, action: action.value, makeupType: makeupTypeOf(form.value.time) }
  return { ...form.value, action: action.value }
}
const editable = computed(() => !props.readonly && !p.value?.locked)
const validPunches = computed(() => p.value?.punches.filter((v) => !v.voidReason).length || 0)
const zeroDays = computed(() => a.value?.summary.filter((s) => !s.expected).length || 0)
const statusText = computed(() => {
  if (p.value?.locked) return '已锁定'
  if (!p.value?.people.length) return '待导入'
  if (a.value?.pending) return '待核对'
  if (zeroDays.value) return '待检查'
  return month.value >= now.toISOString().slice(0, 7) ? '待月结' : '可锁定'
})
const guidance = computed(() => {
  if (p.value?.locked)
    return (
      '版本 V' +
      p.value.version +
      ' · ' +
      new Date(p.value.locked).toLocaleString('zh-CN') +
      ' 锁定，可用于算薪。'
    )
  if (!state.value?.hasRoster) return '请先建立员工档案，并在考勤设置中同步名单。'
  if (!p.value?.people.length) return '请核对班次和工作日历，再导入整月打卡表。'
  if (a.value?.pending) return '还有 ' + a.value.pending + ' 项异常待核对，处理完毕后再锁定。'
  if (zeroDays.value) return zeroDays.value + ' 人应出勤为零，请检查工作日历和在岗区间。'
  if (statusText.value === '待月结') return '暂无待核对异常，月份结束后才能锁定。'
  return '异常已处理完毕，请核对当月名单和汇总后锁定。'
})
</script>
<template>
  <section class="attendance">
    <section class="month-head">
      <div class="bar controls">
        <label class="month-picker"
          >考勤月份
          <input
            type="month"
            aria-label="考勤月份"
            min="2000-01"
            max="2099-12"
            :value="month"
            :disabled="busy"
            @change="
              (e) => {
                const v = (e.target as HTMLInputElement).value
                if (/^20\d\d-\d\d$/.test(v)) {
                  month = v
                  go(0)
                  load()
                }
              }
            "
          />
        </label>
        <span v-if="p" class="badge" :class="p.locked ? 'success' : 'warn'">{{ statusText }}</span>
        <span v-if="readonly" class="muted">只读</span>
        <span class="spacer" />
        <button class="text-btn" :disabled="busy" @click="load">
          <Icon name="refresh" :size="15" />刷新
        </button>
        <template v-if="p && a">
          <button v-if="canPay && p.locked" class="btn primary sm" :disabled="busy" @click="emit('payroll')">前往薪资管理 →</button>
          <a v-if="p.people.length" class="btn sm" :href="url + '/export'">{{
            p.locked ? '导出 Excel' : '导出草稿'
          }}</a>
          <button
            v-if="!readonly && p.locked"
            class="btn sm unlock"
            :disabled="busy"
            @click="open('unlock', '解锁本月考勤')"
          >
            解锁月份
          </button>
          <button v-else-if="editable && a.pending && page !== 3" class="btn primary sm" @click="go(3)">
            核对异常（{{ a.pending }}）
          </button>
          <button v-else-if="editable && zeroDays && !a.pending && page !== 5" class="btn sm" @click="go(5)">
            检查考勤设置
          </button>
          <button
            v-else-if="editable && statusText === '可锁定'"
            class="btn primary sm"
            :disabled="busy"
            @click="open('lock', '锁定本月考勤')"
          >
            锁定月份
          </button>
          <button
            v-else-if="editable && !p.people.length && page !== 0 && state?.hasRoster"
            class="btn primary sm"
            @click="go(0)"
          >
            导入打卡记录
          </button>
        </template>
      </div>
      <template v-if="p">
        <div class="month-summary">
          <strong v-if="p.people.length">{{ p.people.length }} 人 · {{ validPunches }} 条有效打卡</strong>
          <span>{{ guidance }}</span>
        </div>
        <div v-if="p.importFile || p.punches.length" class="current-file" role="status">
          <span>当前导入文件</span>
          <template v-if="p.importFile">
            <strong>{{ p.importFile.name }}</strong>
            <span v-if="!p.importFile.name.toLowerCase().endsWith('.csv')"
              >工作表 · {{ p.importFile.sheet }}</span
            >
          </template>
          <span v-else>{{ p.punches.length ? '历史记录未保存文件名' : '本月尚未导入' }}</span>
        </div>
      </template>
    </section>
    <nav aria-label="考勤管理子导航" class="att-tabs">
      <button
        v-for="(label, i) in pages"
        :key="label"
        :disabled="busy"
        :aria-current="page === i ? 'page' : undefined"
        @click="go(i)"
      >
        {{ i === 0 && p && !editable ? '打卡记录' : label }}
      </button>
    </nav>
    <p v-if="error && !dialog?.open" class="alerts" role="alert">{{ error }}</p>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <div v-if="busy && !p" class="empty">正在读取考勤…</div>
    <template v-if="p && a">
      <p class="alerts" v-if="state?.rosterChanged">
        当前在职档案与本月名单有差异。请先核对人员，确需加入本月时到「考勤设置」同步。
      </p>
      <template v-if="page === 1">
        <div class="stats">
          <button v-for="m in metrics" :key="m.name" @click="go(m.target)">
            <span><Icon :name="m.icon" :size="22" /></span>
            <div>
              {{ m.name }}<strong>{{ m.n }}</strong>
            </div>
          </button>
        </div>
        <div class="overview">
          <section class="card">
            <h3>异常处理</h3>
            <p class="muted">缺卡和无打卡需人工核实，不直接认定为旷工。</p>
            <button
              class="task"
              v-for="d in unresolved.slice(0, 5)"
              :key="d.person + d.date"
              @click="
                () => {
                  go(3)
                  day = d.date
                  query = people.get(d.person)?.empNo || ''
                }
              "
            >
              <b>{{ who(d.person) }}</b> {{ d.date.slice(5) }} <span class="badge warn">{{ d.status }}</span>
            </button>
            <div v-if="!unresolved.length" class="empty">没有待核对日期</div>
          </section>
          <section class="card">
            <h3>本次操作记录</h3>
            <div v-for="(e, i) in p.events.slice(0, 6)" :key="i" class="event">
              {{ e.action }}<small>{{ new Date(e.time).toLocaleString('zh-CN') }}</small>
            </div>
            <div v-if="!p.events.length" class="empty">暂无操作记录</div>
            <details v-if="p.events.length > 6">
              <summary>查看更早记录</summary>
              <div class="event" v-for="(e, i) in p.events.slice(6)" :key="i">
                {{ e.action }}<small>{{ new Date(e.time).toLocaleString('zh-CN') }}</small>
              </div>
            </details>
          </section>
        </div>
      </template>
      <AttendanceSettings
        v-else-if="page === 5"
        :key="p.version"
        :p="p"
        :analysis="a"
        :busy="busy || !!readonly"
        @save="save"
      />
      <section v-else-if="page === 6" class="card records">
        <div class="panel-head">
          <h3>请假记录</h3>
          <span class="spacer" />
          <button
            v-if="editable && p.people.length"
            class="btn primary"
            :disabled="busy"
            @click="open('leave', '新增请假记录')"
          >
            新增请假
          </button>
        </div>
        <p class="muted">
          请假按月记录，只用于全勤奖排除；请假扣款仍按薪资档案或财务调整处理。补签需向行政报备，上班每月 {{ makeupLimit('onDuty') }} 次、下班每月 {{ makeupLimit('offDuty') }} 次。
        </p>
        <div v-if="!leaveRows.length" class="empty">本月暂无请假记录</div>
        <div v-else class="table-wrap">
          <table class="grid">
            <thead>
              <tr>
                <th>员工 / 工号</th>
                <th>日期</th>
                <th>类型</th>
                <th>时长</th>
                <th>原因</th>
                <th v-if="editable">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="leave in leaveRows" :key="leave.id">
                <td>{{ who(leave.person) }}</td>
                <td>{{ leave.date }}</td>
                <td>{{ leave.type }}</td>
                <td>{{ leave.hours }} 小时</td>
                <td class="reason">{{ leave.reason }}</td>
                <td v-if="editable">
                  <button
                    class="text-btn"
                    @click="open('leaveRemove', '删除请假记录', leave.person, leave.date, '', leave.id)"
                  >
                    删除
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section v-else class="card records">
        <div class="panel-head">
          <h3>{{ page === 0 && !editable ? '打卡记录' : pages[page] }}</h3>
          <span class="spacer" />
          <template v-if="page === 0 && !readonly && !p.locked">
            <button class="btn" :disabled="busy || !p.people.length" @click="open('punch', '手动添加打卡')">
              手动补卡
            </button>
          </template>
        </div>
        <AttendanceImport
          v-if="page === 0 && !readonly && !p.locked"
          :key="importKey"
          :period="p"
          :url="url"
          :switch-month="switchImportMonth"
          @done="finishImport"
          @loading="busy = $event"
        />
        <p class="muted" v-if="page === 0 && editable">
          请上传完整的月度打卡表。导入会替换原始打卡并清空异常核对，同月有效补卡会保留。
        </p>
        <p class="muted" v-if="page === 2 || page === 3">
          仅统计班次内的工时，扣除午休。宽限仅影响迟到、早退判定。
        </p>
        <template v-if="page === 4">
          <p class="muted">到岗天数按有正常工时的日期计数，折算天数按正常工时除以标准日工时计算。</p>
        </template>
        <template v-if="page === 2 && p.people.length">
          <div class="bar">
            <label
              >选择员工
              <select v-model="employee" aria-label="选择员工">
                <option v-for="c in p.people" :key="c.id" :value="c.id">
                  {{ who(c.id) }} · {{ c.department }}
                </option>
              </select></label
            >
            <strong>{{ p.month }}</strong>
            <span>到岗 {{ employeeDays.filter((d) => d.worked > 0).length }} 天</span>
            <span class="pending-count">待核对 {{ employeeDays.filter((d) => d.pending).length }} 天</span>
          </div>
          <p class="muted">点击日期查看下方明细，再次点击显示整月。橙色标出待核对日期。</p>
          <div class="month-grid">
            <strong v-for="w in '一二三四五六日'" :key="w">周{{ w }}</strong>
            <button
              v-for="(d, i) in employeeDays"
              :key="d.date"
              :style="i === 0 ? { gridColumnStart: firstColumn } : {}"
              :class="{ rest: !d.work, pending: d.pending }"
              :aria-pressed="day === d.date"
              @click="day = day === d.date ? '' : d.date"
            >
              <div class="calendar-day-head">
                <b>{{ Number(d.date.slice(-2)) }}</b>
                <span v-if="calendarNotes(d).length" class="calendar-notes">
                  <span v-for="note in calendarNotes(d)" :key="note.kind" class="calendar-note"
                    :class="note.kind">{{ note.label }}</span>
                </span>
              </div>
              <span :class="{ 'calendar-normal': calendarStatus(d) === '正常' }">{{ calendarStatus(d) }}</span>
              <small v-if="d.times.length">{{ d.times.map((t) => t.slice(0, 5)).join(' · ') }}</small>
              <small v-if="d.worked">{{ hours(d.worked) }} h</small>
            </button>
          </div>
        </template>
        <div class="bar">
          <input
            v-if="page !== 2"
            type="text"
            v-model="query"
            aria-label="查找员工"
            placeholder="姓名、工号或部门"
          />
          <select v-if="page <= 3" v-model="day" aria-label="按日筛选">
            <option value="">全部日期</option>
            <option v-for="d in days" :key="d">{{ d }}</option>
          </select>
          <span class="muted">共 {{ count }} 条</span>
          <button class="text-btn" v-if="day || query" @click="day = query = ''">清空筛选</button>
        </div>
        <div v-if="!count" class="empty">{{ page === 3 ? '没有待处理的异常' : '暂无符合条件的记录' }}</div>
        <div v-else class="table-wrap">
          <table class="grid" v-if="page === 0">
            <thead>
              <tr>
                <th>员工 / 工号</th>
                <th>日期</th>
                <th>时间</th>
                <th>打卡类型 / 设备</th>
                <th>来源</th>
                <th>{{ editable ? '操作' : '状态' }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(v, i) in slice(punches)" :key="i">
                <td>{{ who(v.person) }}</td>
                <td>{{ v.date }}</td>
                <td>{{ v.time }}</td>
                <td>
                  {{ v.punchType || '—' }}<small>{{ v.device }}</small>
                </td>
                <td class="reason">
                  {{ v.source }}<small>{{ v.note }}</small>
                </td>
                <td>
                  <span v-if="v.voidReason">已作废 · {{ v.voidReason }}</span
                  ><button
                    v-else-if="!readonly && !p.locked"
                    class="text-btn"
                    @click="open('void', '作废打卡', v.person, v.date, v.time)"
                  >
                    作废</button
                  ><span v-else class="badge success">有效</span>
                </td>
              </tr>
            </tbody>
          </table>
          <table v-else-if="page <= 3" class="grid">
            <thead>
              <tr>
                <th>员工 / 工号</th>
                <th>日期</th>
                <th>打卡时间</th>
                <th>状态</th>
                <th>正常工时</th>
                <th>迟到 / 早退（分）</th>
                <th v-if="editable">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="v in slice(daily)" :key="v.person + v.date">
                <td>
                  <button v-if="page === 3" class="text-btn" @click="showMonth(v.person)">
                    {{ who(v.person) }}</button
                  ><template v-else>{{ who(v.person) }}</template>
                </td>
                <td>{{ v.date }}</td>
                <td>{{ v.times.join('　') || '—' }}</td>
                <td>
                  <template v-if="page === 2">
                    <span class="badge" :class="v.pending || calendarStatus(v) === '缺勤' ? 'warn' : calendarStatus(v) === '正常' ? 'success' : ''">{{ calendarStatus(v) }}</span>
                    <span v-if="calendarNotes(v).length" class="calendar-notes">
                      <span v-for="note in calendarNotes(v)" :key="note.kind" class="calendar-note"
                        :class="note.kind">{{ note.label }}</span>
                    </span>
                  </template>
                  <span v-else class="badge" :class="v.pending ? 'warn' : 'success'">{{ v.status }}</span>
                </td>
                <td>{{ hours(v.worked) }} h</td>
                <td>{{ v.late }} / {{ v.early }}</td>
                <td v-if="editable">
                  <div class="buttons">
                    <button class="text-btn" @click="open('punch', '手动补卡', v.person, v.date)">
                      补卡
                    </button>
                    <button
                      v-if="v.pending"
                      class="text-btn"
                      @click="open('resolve', '核对异常', v.person, v.date)"
                    >
                      核对
                    </button>
                    <button
                      v-if="p.resolutions.some((r) => r.date === v.date && r.person === v.person)"
                      class="text-btn"
                      @click="open('undo', '撤回核对', v.person, v.date)"
                    >
                      撤回核对
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <table v-else class="grid">
            <thead>
              <tr>
                <th>员工 / 工号</th>
                <th>应出勤</th>
                <th>到岗</th>
                <th>折算天数</th>
                <th>工时</th>
                <th>迟到 / 早退</th>
                <th>补签 / 请假</th>
                <th>缺勤</th>
                <th>待核对</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in slice(summary)" :key="s.id">
                <td>
                  <button class="text-btn" @click="showMonth(s.id)">
                    {{ who(s.id) }}</button
                  ><small>{{ s.department }}</small>
                </td>
                <td>{{ s.expected }}</td>
                <td>{{ s.present }}</td>
                <td>{{ s.days }}</td>
                <td>{{ hours(s.worked) }} h</td>
                <td>
                  {{ s.lateCount }} 次 / {{ s.earlyCount }} 次<small
                    >{{ s.late }} 分 / {{ s.early }} 分</small
                  >
                </td>
                <td>{{ s.makeupCount }} 次 / {{ s.leaveCount }} 次</td>
                <td>{{ hours(s.absent) }} h</td>
                <td>{{ s.pending }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="bar" v-if="count > size">
          <span class="spacer" />第 {{ current }} / {{ Math.ceil(count / size) }} 页
          <button class="btn sm" :disabled="current === 1" @click="current--">上一页</button>
          <button class="btn sm" :disabled="current * size >= count" @click="current++">下一页</button>
        </div>
      </section>
      <dialog
        ref="dialog"
        :aria-label="heading"
        @cancel="busy && $event.preventDefault()"
        @close="error = ''"
      >
        <form @submit.prevent="save(action === 'lock' ? { action, confirmed: true } : submitBody(),($event.submitter as HTMLButtonElement)?.value==='next')">
          <h3>{{ heading }} · {{ month }}</h3>
          <div v-if="action === 'lock'">
            <p>{{ p.people.length }} 名员工 · {{ validPunches }} 条有效打卡 · {{ a.pending }} 项待核对</p>
            <p>请确认已核实当月名单、工作日历和考勤汇总。锁定后可生成工资条，重新锁定时，考勤内容相同会沿用原版本。</p>
          </div>
          <div v-else class="inputs">
            <label class="wide" v-if="action === 'punch' || action === 'leave'"
              >员工
              <select required v-model="form.person">
                <option v-for="c in p.people" :key="c.id" :value="c.id">{{ who(c.id) }}</option>
              </select>
            </label>
            <b v-else-if="action !== 'unlock'" class="wide"
              >{{ who(form.person) }} {{ form.date }} {{ action === 'void' ? form.time : '' }}</b
            >
            <template v-if="action === 'punch'">
              <label
                >日期<input type="date" required v-model="form.date" :min="days[0]" :max="days.at(-1)"
              /></label>
              <label>打卡时间<input type="time" required step="1" v-model="form.time" /></label>
              <div class="wide toolbar">
                <button v-for="preset in makeupPresets" :key="preset.label" type="button" class="btn sm"
                  :disabled="onDutyLate && makeupTypeOf(preset.time)==='offDuty'"
                  @click="form.time=preset.time">{{ preset.label }} {{ preset.time }}</button>
              </div>
              <p class="wide mini muted" aria-live="polite">
                <template v-if="makeupType">根据所填时间判定为{{ makeupType==='onDuty'?'上班补签':'下班补签' }}。</template>
                <template v-else>选择班次时间，或填写实际打卡时间。</template>
                该员工本月已用上班 {{ makeupUsed('onDuty') }}/{{ makeupLimit('onDuty') }} 次，
                下班 {{ makeupUsed('offDuty') }}/{{ makeupLimit('offDuty') }} 次。
              </p>
              <p v-if="onDutyLate" class="wide alerts" role="status">当天有上班迟到待处理，只能使用上班补签额度。</p>
              <p v-if="existingMakeup" class="wide alerts" role="status">此时段已补卡（{{ existingMakeup.time }}）。如需更正，请在打卡记录中作废原补卡。</p>
              <p v-else-if="quotaExhausted" class="wide alerts" role="status">该员工本月{{ makeupType==='onDuty'?'上班':'下班' }}补签次数已用完。</p>
            </template>
            <template v-if="action === 'leave'">
              <label
                >日期<input type="date" required v-model="form.date" :min="days[0]" :max="days.at(-1)"
              /></label>
              <label
                >时长（小时）<input type="number" required min="0.5" max="24" step="0.5" v-model.number="form.hours"
              /></label>
              <label
                >类型<select v-model="form.leaveType">
                  <option>事假</option><option>病假</option><option>年假</option><option>调休</option><option>婚假</option><option>其他</option>
                </select>
              </label>
              <small class="wide">请假会取消本月全勤奖；请假扣款请在薪资档案或财务调整中处理。</small>
            </template>
            <template v-if="action === 'resolve' && selected">
              <div class="wide">{{ selected.status }} · {{ selected.times.join('、') || '无打卡' }}</div>
              <label class="wide"
                >核对结果<select v-model="form.kind">
                  <option v-if="selected.work">确认出勤</option>
                  <option v-if="selected.work">确认缺勤</option>
                  <option v-if="!selected.work || (selected.worked && !selected.status.includes('缺卡'))">
                    认可打卡
                  </option>
                </select></label
              >
              <div class="kind-help wide">
                <small v-if="selected.work"><b>确认出勤：</b>按整段班次计入工时，清除迟到早退。</small>
                <small v-if="selected.work"><b>确认缺勤：</b>按缺勤处理，工时为 0。</small>
                <small
                  v-if="!selected.work || (selected.worked && !selected.status.includes('缺卡'))"
                ><b>认可打卡：</b>接受现有打卡计算结果，不新增打卡。</small>
                <small class="help-foot">仅缺一次卡建议先补卡；核对错了可撤回。</small>
              </div>
            </template>
            <p v-if="action === 'unlock'" class="alerts wide">
              解锁后，本月已生成的工资条将暂停发送，预约发送也会受影响。重新锁定后，考勤内容相同可沿用原工资条，内容变化需重新核算。已发送邮件不会撤回。
            </p>
            <p v-if="action === 'leaveRemove'" class="alerts wide">
              删除该请假记录后，本月全勤奖判断会立即重算。
            </p>
            <label class="wide"
              >原因<textarea required maxlength="400" rows="3" v-model.trim="form.reason" />
            </label>
            <div v-if="action==='punch'" class="wide toolbar">
              <button v-for="reason in ['忘记打卡','外勤未打卡','出差未打卡','打卡设备故障','已向行政报备']" type="button" class="btn sm" :key="reason" @click="form.reason=reason">{{ reason }}</button>
            </div>
            <div v-if="action==='resolve'" class="wide toolbar">
              <button v-for="reason in ['已与员工核实','已与部门负责人核实','已核对外勤记录']" type="button" class="btn sm" :key="reason" @click="form.reason=reason">{{ reason }}</button>
            </div>
          </div>
          <div v-if="error" class="alerts" role="alert">{{ error }}</div>
          <div class="bar">
            <span class="spacer" /><button
              type="button"
              class="btn"
              :disabled="busy"
              @click="dialog?.close()"
            >
              取消
            </button>
            <button class="btn" :class="{primary:action!=='resolve'||page!==3||daily.length<=1}" :disabled="busy || !!existingMakeup || !!quotaExhausted || wrongMakeupType">确认{{ heading }}</button>
            <button v-if="page===3 && action==='resolve' && daily.length>1" class="btn primary" value="next" :disabled="busy">保存并核对下一条（剩 {{ daily.length-1 }} 条）</button>
          </div>
        </form>
      </dialog>
    </template>
  </section>
</template>
<style scoped>
.attendance {
  min-width: 0;
}
.bar,
.buttons,
.att-tabs,
.stats button,
.task {
  display: flex;
  align-items: center;
  gap: 12px;
}
.bar {
  margin: 16px 0;
  flex-wrap: wrap;
}
.bar input,
.bar select {
  max-width: 100%;
}
.controls {
  margin: 0;
}
.att-tabs {
  order: initial;
  width: 100%;
  margin: 16px 0;
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  padding: 5px;
  background: white;
  gap: 4px;
  border: 1px solid var(--border);
  border-radius: 12px;
}
.att-tabs button {
  height: 40px;
  border-radius: 8px;
  justify-content: center;
  font-size: 14px;
}
.att-tabs [aria-current] {
  background: #e1f5f0;
  color: #076e60;
  font-weight: 650;
}
.stats,
.overview,
.inputs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin-bottom: 18px;
}
.stats button,
.task {
  border: 1px solid var(--border);
  background: white;
  text-align: left;
}
.stats button {
  border-radius: 14px;
  padding: 18px;
  gap: 16px;
  color: var(--muted);
  font-size: 13px;
}
.stats button:hover,
.task:hover {
  background: #f7fcfb;
}
.stats button > span {
  background: #e1f5f0;
  color: #087763;
  padding: 13px;
  border-radius: 14px;
  display: flex;
}
.stats button:nth-child(3) > span {
  background: #fff3db;
  color: #a55a05;
}
.stats button:nth-child(4) > span {
  background: #edf0ff;
  color: #4868a4;
}
.stats strong {
  display: block;
  font-size: 25px;
  color: var(--text);
  margin-top: 6px;
}
.overview,
.inputs {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.task {
  padding: 12px 0;
  width: 100%;
  border-width: 0 0 1px;
  justify-content: space-between;
  color: #526477;
  flex-wrap: wrap;
}
.event {
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
  overflow-wrap: anywhere;
}
small {
  display: block;
  color: var(--muted);
}
.notice {
  background: #e4f6f1;
  color: #105c50;
  border-radius: 10px;
  padding: 12px 16px;
  overflow-wrap: anywhere;
}
a {
  text-decoration: none;
}
.records .reason {
  max-width: 250px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.records .panel-head {
  flex-wrap: wrap;
}
dialog {
  border: 0;
  padding: 22px;
  border-radius: 16px;
  color: var(--text);
  width: min(94vw, 590px);
}
dialog::backdrop {
  background: #11243b70;
}
dialog h3 {
  margin-top: 0;
}
.inputs label {
  display: grid;
  gap: 5px;
  min-width: 0;
  font-size: 13px;
}
.inputs input,
.inputs select,
.inputs textarea {
  width: 100%;
  min-width: 0;
  border: 1px solid #cbd8e1;
  border-radius: 8px;
  padding: 9px;
  background: white;
  font: inherit;
  box-sizing: border-box;
}
.wide {
  grid-column: 1/-1;
}
.kind-help {
  display: grid;
  gap: 5px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #f6f9fb;
}
.kind-help small {
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.kind-help b {
  color: var(--text);
}
@media (max-width: 900px) {
  .att-tabs {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .overview,
  .inputs {
    grid-template-columns: 1fr;
  }
  .stats {
    gap: 8px;
  }
  .stats button {
    padding: 12px;
    gap: 9px;
  }
  .stats button > span {
    padding: 7px;
  }
  .att-tabs button {
    font-size: 12px;
  }
  .controls {
    gap: 8px;
  }
  .bar .spacer {
    display: none;
  }
  .guide-line {
    flex-wrap: wrap;
  }
  .panel-head {
    gap: 7px;
  }
}

.month-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  margin: 14px 0;
}
.month-grid strong {
  text-align: center;
  font-size: 13px;
  color: #536777;
}
.month-grid button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-height: 94px;
  padding: 9px;
  border: 1px solid #dbe5e6;
  border-radius: 9px;
  background: white;
  color: #12665e;
  cursor: pointer;
  font-size: 13px;
  overflow-wrap: anywhere;
  white-space: normal;
}
.calendar-normal {
  color: #12665e;
  font-weight: 600;
}
.calendar-day-head {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 5px;
}
.calendar-day-head b {
  min-width: 1.3em;
  padding-top: 2px;
}
.calendar-notes {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
td .calendar-notes {
  margin-top: 6px;
}
.calendar-note {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 5px;
  color: white;
  font-size: 12px;
  font-weight: 650;
  line-height: 1.4;
  white-space: nowrap;
}
.calendar-note.makeup {
  background: #164d95;
}
.calendar-note.review {
  background: #633789;
}
.month-grid small {
  color: #536777;
  text-align: left;
}
.month-grid .rest {
  background: #f3f6f8;
  color: #657685;
}
.month-grid .pending,
.pending-count {
  color: #a14409;
}
.month-grid .pending {
  background: #fff4e4;
  border-color: #f3bf84;
}
.month-grid button:hover,
.month-grid button[aria-pressed='true'] {
  outline: 2px solid #008478;
}
@media (max-width: 760px) {
  .month-grid {
    gap: 3px;
  }
  .month-grid button {
    padding: 4px 2px;
    font-size: 11px;
    min-height: 62px;
  }
  .calendar-day-head {
    flex-direction: column;
    gap: 3px;
    width: 100%;
  }
  .month-grid .calendar-note {
    padding-inline: 3px;
    font-size: 10px;
    white-space: normal;
  }
  .month-grid small {
    display: none;
  }
  .month-grid strong {
    font-size: 11px;
  }
}
.month-head {
  background: white;
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 16px 20px;
}
.month-picker,
.month-summary,
.current-file {
  display: flex;
  align-items: center;
  gap: 8px 14px;
  flex-wrap: wrap;
}
.month-picker {
  font-weight: 600;
  font-size: 14px;
}
.month-summary,
.current-file {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.month-summary {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.month-summary strong {
  color: #146758;
}
.current-file {
  margin-top: 5px;
}
.current-file strong {
  color: #344956;
  overflow-wrap: anywhere;
  min-width: 0;
}
.unlock {
  color: #994810;
  border-color: #e9bc98;
  background: #fff9f2;
}
@media (max-width: 620px) {
  .month-head {
    padding: 12px;
  }
  .controls {
    gap: 9px;
  }
  .month-picker {
    gap: 6px;
  }
  .controls .spacer {
    display: none;
  }
  .month-summary,
  .current-file {
    gap: 4px 8px;
  }
}
</style>
