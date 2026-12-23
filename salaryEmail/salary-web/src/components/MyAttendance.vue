<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { req } from '../api'
import { dates } from '../../shared/attendance'

type MyDay = {
  date: string
  status: string
  work: boolean
  times: string[]
  worked: number
  late: number
  early: number
  absent: number
  policyAbsent: number
  makeupCount: number
  approvedLeave: string[]
}
type MyAttendance = {
  month: string
  version: number
  locked: string
  rules: { start: string; lunch: string; resume: string; end: string }
  summary?: {
    expected: number
    present: number
    days: number
    worked: number
    late: number
    lateCount: number
    early: number
    earlyCount: number
    absent: number
    makeupCount: number
    leaveCount: number
  }
  daily: MyDay[]
}

const months = ref<string[]>([])
const month = ref('')
const data = ref<MyAttendance>()
const day = ref('')
const busy = ref(false)
const error = ref('')
const hours = (n: number) => Number((n / 60).toFixed(2))
const days = computed(() => dates(month.value || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)))
const firstColumn = computed(() => ((new Date(days.value[0] + 'T00:00:00').getDay() + 6) % 7) + 1)
const rows = computed(() => new Map(data.value?.daily.map((d) => [d.date, d]) ?? []))
const selected = computed(() => (day.value ? rows.value.get(day.value) : undefined))

function statusOf(d: MyDay) {
  if (d.status === '确认出勤') return '正常'
  if (d.status === '确认缺勤') return '缺勤'
  if (d.status === '自定义核对') return d.worked > 0 ? '正常' : d.absent > 0 ? '缺勤' : '自定义核对'
  if (d.status !== '认可打卡') return d.status
  if (!d.work) return '休息'
  const issues = [
    d.late > 0 && '迟到',
    d.early > 0 && '早退',
    d.absent > 0 && '缺勤',
  ].filter(Boolean)
  return issues.join('、') || (d.worked > 0 ? '正常' : d.status)
}
function notesOf(d: MyDay) {
  return [
    ...d.approvedLeave.map((label) => ({ kind: 'leave', label })),
    ...(d.makeupCount
      ? [{ kind: 'makeup', label: d.makeupCount === 1 ? '已补卡' : '已补卡 ×' + d.makeupCount }]
      : []),
    ...(['确认出勤', '确认缺勤', '认可打卡', '自定义核对'].includes(d.status)
      ? [{ kind: 'review', label: '已核对' }]
      : []),
  ]
}

async function loadMonth() {
  data.value = undefined
  day.value = ''
  error.value = ''
  if (!month.value) return
  busy.value = true
  try {
    data.value = await req<MyAttendance>('/api/leave/my-attendance/' + month.value)
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
async function load() {
  busy.value = true
  error.value = ''
  try {
    const res = await req<{ months: string[] }>('/api/leave/my-attendance')
    months.value = res.months
    month.value = res.months.includes(month.value) ? month.value : res.months[0] || ''
    await loadMonth()
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
onMounted(load)
</script>

<template>
  <section class="card my-attendance">
    <div class="head">
      <h3>我的考勤</h3>
      <span class="spacer" />
      <label v-if="months.length"
        >考勤月份
        <select v-model="month" :disabled="busy" @change="loadMonth">
          <option v-for="m in months" :key="m" :value="m">{{ m }}</option>
        </select>
      </label>
    </div>
    <p class="muted">仅展示已锁定月份的本人考勤数据，按工作日统计；请假与扣款结果以工资条为准。</p>
    <p v-if="error" class="alerts" role="alert">{{ error }}</p>
    <p v-if="busy && !data" class="empty">正在读取考勤…</p>
    <p v-else-if="!months.length" class="empty">暂无已锁定的出勤记录</p>
    <template v-else-if="data">
      <p v-if="data.summary" class="meta">
        考勤版本 V{{ data.version }} · {{ new Date(data.locked).toLocaleString('zh-CN') }} 锁定 ·
        班次 {{ data.rules.start }}–{{ data.rules.lunch }} / {{ data.rules.resume }}–{{ data.rules.end }}
      </p>
      <div v-if="data.summary" class="stats">
        <div><span>应出勤</span><strong>{{ data.summary.expected }} 天</strong></div>
        <div><span>到岗</span><strong>{{ data.summary.present }} 天</strong></div>
        <div><span>折算天数</span><strong>{{ data.summary.days }} 天</strong></div>
        <div><span>正常工时</span><strong>{{ hours(data.summary.worked) }} h</strong></div>
        <div><span>迟到</span><strong>{{ data.summary.lateCount }} 次 / {{ data.summary.late }} 分</strong></div>
        <div><span>早退</span><strong>{{ data.summary.earlyCount }} 次 / {{ data.summary.early }} 分</strong></div>
        <div><span>补签 / 请假</span><strong>{{ data.summary.makeupCount }} 次 / {{ data.summary.leaveCount }} 次</strong></div>
        <div><span>缺勤</span><strong>{{ hours(data.summary.absent) }} h</strong></div>
      </div>
      <div class="month-grid">
        <strong v-for="w in '一二三四五六日'" :key="w">周{{ w }}</strong>
        <button
          v-for="(d, i) in days"
          :key="d"
          :style="i === 0 ? { gridColumnStart: firstColumn } : {}"
          :class="{
            rest: !rows.get(d)?.work,
            picked: day === d,
            issue: rows.get(d) && statusOf(rows.get(d)!) !== '正常' && statusOf(rows.get(d)!) !== '休息',
          }"
          :aria-pressed="day === d"
          @click="day = day === d ? '' : d"
        >
          <div class="calendar-day-head">
            <b>{{ Number(d.slice(-2)) }}</b>
            <span v-if="rows.get(d) && notesOf(rows.get(d)!).length" class="calendar-notes">
              <span v-for="note in notesOf(rows.get(d)!)" :key="note.kind" class="calendar-note" :class="note.kind">{{
                note.label
              }}</span>
            </span>
          </div>
          <span class="status">{{ rows.get(d) ? statusOf(rows.get(d)!) : '—' }}</span>
          <small v-if="rows.get(d)?.times.length">{{ rows.get(d)!.times.map((t) => t.slice(0, 5)).join(' · ') }}</small>
          <small v-if="rows.get(d)?.worked">{{ hours(rows.get(d)!.worked) }} h</small>
        </button>
      </div>
      <p class="muted">点击日期查看当天明细，再次点击收起。</p>
      <div v-if="selected" class="detail">
        <h4>{{ selected.date }} · {{ statusOf(selected) }}</h4>
        <div class="detail-grid">
          <span>打卡时间：{{ selected.times.map((t) => t.slice(0, 5)).join('、') || '无' }}</span>
          <span>正常工时：{{ hours(selected.worked) }} 小时</span>
          <span>迟到：{{ selected.late }} 分</span>
          <span>早退：{{ selected.early }} 分</span>
          <span>缺勤：{{ selected.absent }} 分</span>
          <span>补卡：{{ selected.makeupCount }} 次</span>
          <span v-if="selected.approvedLeave.length">已批准请假：{{ selected.approvedLeave.join('、') }}</span>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.head h3 {
  margin: 0;
}
.spacer {
  flex: 1;
}
.head label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.meta {
  color: var(--muted);
  font-size: 13px;
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin: 14px 0;
}
.stats > div {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  background: #f8fbfb;
}
.stats span {
  display: block;
  font-size: 12px;
  color: var(--muted);
}
.stats strong {
  display: block;
  margin-top: 4px;
  font-size: 15px;
}
.month-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  margin: 14px 0;
}
.month-grid > strong {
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
.month-grid button:hover,
.month-grid button.picked {
  outline: 2px solid #008478;
}
.month-grid .rest {
  background: #f3f6f8;
  color: #657685;
}
.month-grid .issue {
  background: #fff4e4;
  border-color: #f3bf84;
  color: #a14409;
}
.calendar-day-head {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 5px;
}
.calendar-day-head b {
  min-width: 1.3em;
}
.calendar-notes {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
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
.calendar-note.leave {
  background: #186252;
}
.month-grid small {
  color: #536777;
  text-align: left;
}
.detail {
  margin-top: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #f8fbfb;
}
.detail h4 {
  margin: 0 0 8px;
}
.detail-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  font-size: 13px;
  color: #405466;
}
@media (max-width: 900px) {
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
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
  .calendar-note {
    padding-inline: 3px;
    font-size: 10px;
    white-space: normal;
  }
  .month-grid small {
    display: none;
  }
}
</style>
