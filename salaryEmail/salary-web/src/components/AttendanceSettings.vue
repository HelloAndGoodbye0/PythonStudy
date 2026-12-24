<script setup lang="ts">
import { computed, ref } from 'vue'
import { dates, workday, type Period } from '../../shared/attendance'

const props = defineProps<{ p: Period; busy: boolean }>()
const emit = defineEmits<{ save: [body: Record<string, unknown>] }>()
const rules = ref({ ...props.p.rules, weekdays: [...props.p.rules.weekdays] })
const calendar = ref({ ...props.p.calendar })
const preview = computed(() => ({ ...props.p, rules: rules.value, calendar: calendar.value }))
const days = dates(props.p.month)
const weekday = ['日', '一', '二', '三', '四', '五', '六']
const times = { start: '上班', lunch: '午休开始', resume: '午休结束', end: '下班' }
const person = ref(props.p.people[0]?.id || '')
const from = ref(days[0]),
  to = ref(days.at(-1)!)
function select() {
  const c = props.p.people.find((c) => c.id === person.value)
  from.value = c?.from || days[0]
  to.value = c?.to || days.at(-1)!
}
select()
function toggle(d: string) {
  if (d in calendar.value) delete calendar.value[d]
  else calendar.value[d] = !workday(preview.value, d)
}
function save() {
  if (props.p.resolutions.length && !confirm('保存规则后本月所有异常处理需重新核对，继续吗？')) return
  emit('save', { action: 'settings', rules: rules.value, calendar: calendar.value })
}
</script>
<template>
  <div>
    <fieldset :disabled="!!p.locked || busy">
    <section class="card">
      <h3>当月班次与工作日历</h3>
      <p class="muted">
        仅对 {{ p.month }} 生效。使用同日班次，按北京时间计算。四次打卡按午休中点区分上下午；超过迟到转旷工阈值且有下午打卡记旷工半天，否则记旷工全天。
      </p>
      <p class="muted mini">公司统一的考勤扣款规则在「设置 → 考勤扣款规则」维护。</p>
      <div class="cols">
        <div>
          <div class="inputs">
            <label v-for="(label, k) in times" :key="k"
              >{{ label }}<input type="time" v-model="rules[k]"
            /></label>
            <label
              >迟到宽限（分钟）<input type="number" v-model.number="rules.grace" min="0" max="120"
            /></label>
            <label
              >早退宽限（分钟）<input type="number" v-model.number="rules.early" min="0" max="120"
            /></label>
            <label
              >每日打卡次数<select v-model="rules.punches">
                <option :value="2">2 次</option>
                <option :value="4">4 次</option>
              </select></label
            >
            <label
              >迟到转旷工（分钟）<input
                type="number"
                v-model.number="rules.lateToAbsentAfter"
                min="0"
                max="480"
            /></label>
            <label
              >每月上班补签（次）<input
                type="number"
                v-model.number="rules.makeupOnDutyLimit"
                min="0"
                max="31"
            /></label>
            <label
              >每月下班补签（次）<input
                type="number"
                v-model.number="rules.makeupOffDutyLimit"
                min="0"
                max="31"
            /></label>
          </div>
          <p>每周工作日</p>
          <div class="week">
            <label v-for="(w, i) in weekday" :key="w"
              ><input type="checkbox" v-model="rules.weekdays" :value="i" />{{ w }}</label
            >
          </div>
          <p class="muted">节假日与调休请手动设置。点击日期切换工作或休息，再点一次恢复每周规则。</p>
        </div>
        <div>
          <b>应出勤 {{ days.filter((d) => workday(preview, d)).length }} 天</b>
          <div class="calendar">
            <span v-for="w in weekday" :key="w">{{ w }}</span>
            <button
              v-for="(d, i) in days"
              :key="d"
              :style="i === 0 ? { gridColumnStart: new Date(d + 'T00:00:00Z').getUTCDay() + 1 } : {}"
              :class="{ work: workday(preview, d), custom: d in calendar }"
              @click="toggle(d)"
            >
              {{ i + 1 }} <small>{{ workday(preview, d) ? '班' : '休' }}</small>
            </button>
          </div>
        </div>
      </div>
      <button class="btn primary" @click="save">保存规则并重新计算</button>
    </section>
    </fieldset>
    <fieldset :disabled="!!p.locked || busy">
    <section class="card">
      <h3>本次导入员工</h3>
      <p class="muted">
        仅显示本次导入的员工。同步在职员工可更新导入匹配名单，不会增加本次考勤人数。
      </p>
      <button class="btn" @click="emit('save', { action: 'sync' })">同步在职员工</button>
      <div class="toolbar" v-if="p.people.length">
        <select aria-label="调整员工" v-model="person" @change="select">
          <option v-for="c in p.people" :key="c.id" :value="c.id">{{ c.name }} · {{ c.empNo }}</option>
        </select>
        <label>在岗开始 <input type="date" v-model="from" :min="days[0]" :max="days.at(-1)" /></label>
        <label>在岗结束 <input type="date" v-model="to" :min="days[0]" :max="days.at(-1)" /></label>
        <button class="btn" @click="emit('save', { action: 'range', person, from, to })">
          保存区间并重算
        </button>
      </div>
    </section>
    </fieldset>
  </div>
</template>
<style scoped>
fieldset {
  padding: 0;
  margin: 0;
  min-width: 0;
  border: 0;
}
.cols,
.inputs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.cols {
  gap: 32px;
  margin-bottom: 14px;
}
.inputs label {
  display: grid;
  gap: 6px;
  font-size: 13px;
}
.week,
.calendar {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  text-align: center;
  gap: 5px;
}
.week label {
  font-size: 13px;
}
.calendar {
  margin-top: 12px;
}
.calendar button {
  background: #f1f4f7;
  color: #67758a;
  border: 1px solid transparent;
  padding: 10px 1px;
  border-radius: 7px;
}
.calendar .work {
  background: #e5f6f2;
  color: #086957;
}
.calendar .custom {
  border-color: #d5903a;
}
.toolbar {
  flex-wrap: wrap;
  margin-top: 15px;
}
@media (max-width: 800px) {
  .cols {
    grid-template-columns: 1fr;
  }
  .calendar small {
    display: block;
  }
}
</style>
