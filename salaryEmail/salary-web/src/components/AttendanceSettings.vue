<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { dates, workday, type Analysis, type Period } from '../../shared/attendance'
import {
  basisFor,
  calculateAttendancePenalties,
  defaultPenaltyRules,
  defaultTiers,
  modesFor,
  normalizePenaltyRules,
  PENALTY_MODE_LABEL,
  type PenaltyMode,
  type PenaltyRule,
  type PenaltyRules,
} from '../../shared/attendancePenalty'
import { money, toCents } from '../../shared/salary'

const props = defineProps<{ p: Period; analysis?: Analysis; busy: boolean }>()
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

function cloneRules(value: PenaltyRules): PenaltyRules {
  return JSON.parse(JSON.stringify(value)) as PenaltyRules
}
const penalties = ref<PenaltyRules>(cloneRules(props.p.penaltyRules ?? defaultPenaltyRules('', '')))
const amountText = ref<Record<string, string>>({})
const capText = ref<Record<string, string>>({})
const tierAmountText = ref<Record<string, string[]>>({})
const tierRateText = ref<Record<string, string[]>>({})
const penaltyError = ref('')
const showTrial = ref(false)
const trialHourly = ref('')
const modeOptions = Object.entries(PENALTY_MODE_LABEL) as [PenaltyMode, string][]
function syncPenaltyInputs() {
  amountText.value = Object.fromEntries(penalties.value.items.map((i) => [i.key, money(i.amountCents)]))
  capText.value = Object.fromEntries(
    penalties.value.items.map((i) => [i.key, i.capCents ? money(i.capCents) : '']),
  )
  tierAmountText.value = Object.fromEntries(
    penalties.value.items.map((i) => [i.key, i.tiers.map((t) => money(t.amountCents))]),
  )
  tierRateText.value = Object.fromEntries(
    penalties.value.items.map((i) => [i.key, i.tiers.map((t) => ((t.rateCents ?? 0) / 100).toFixed(2))]),
  )
}
syncPenaltyInputs()
watch(
  () => props.p.penaltyRules,
  (value) => {
    penalties.value = cloneRules(value ?? defaultPenaltyRules('', ''))
    syncPenaltyInputs()
  },
)
function modesOf(key: PenaltyRule['key']) {
  return modesFor(key).map((mode) => ({ value: mode, label: PENALTY_MODE_LABEL[mode] }))
}
function unitOf(item: PenaltyRule) {
  return item.basis.endsWith('Minutes') ? '分钟' : '次'
}
function freeUnitOf(item: PenaltyRule) {
  return item.key === '迟到次数附加扣款' ? '分钟' : unitOf(item)
}
function hasTiers(item: PenaltyRule) {
  return ['tiered', 'progressiveRate', 'eventCount'].includes(item.mode)
}
function changeMode(item: PenaltyRule) {
  item.basis = basisFor(item.key, item.mode)
  if (hasTiers(item) && !item.tiers.length) item.tiers = JSON.parse(JSON.stringify(defaultTiers(item.key)))
  syncPenaltyInputs()
}
function addTier(item: PenaltyRule) {
  const last = item.tiers.at(-1)
  const step = item.mode === 'eventCount' ? 1 : 30
  item.tiers.push({
    from: last ? last.from + step : item.mode === 'eventCount' ? 1 : 0,
    amountCents: 0,
    ...(item.mode === 'progressiveRate' ? { rateCents: 0 } : {}),
  })
  tierAmountText.value[item.key] = [...(tierAmountText.value[item.key] ?? []), '0.00']
  tierRateText.value[item.key] = [...(tierRateText.value[item.key] ?? []), '0.00']
}
function removeTier(item: PenaltyRule, index: number) {
  item.tiers.splice(index, 1)
  tierAmountText.value[item.key]?.splice(index, 1)
  tierRateText.value[item.key]?.splice(index, 1)
}
function savePenalties() {
  penaltyError.value = ''
  try {
    const items = penalties.value.items.map((item) => ({
      ...item,
      amountCents: toCents(amountText.value[item.key] || 0),
      capCents: capText.value[item.key] ? toCents(capText.value[item.key]) : 0,
      tiers: item.tiers.map((tier, index) => ({
        ...tier,
        amountCents: toCents(tierAmountText.value[item.key]?.[index] ?? 0),
        ...(item.mode === 'progressiveRate'
          ? { rateCents: toCents(tierRateText.value[item.key]?.[index] ?? 0) }
          : {}),
      })),
    }))
    const payload = normalizePenaltyRules({ items }, '', '')
    emit('save', { action: 'penaltyRules', rules: payload })
  } catch (e: any) {
    penaltyError.value = e.message
  }
}
const trialMinuteRate = computed(() => {
  try {
    return trialHourly.value ? Math.round(toCents(trialHourly.value) / 60) : 0
  } catch {
    return 0
  }
})
const trial = computed(() =>
  (props.analysis?.summary ?? [])
    .map((s) => ({
      id: s.id,
      name: s.name,
      empNo: s.empNo,
      items: calculateAttendancePenalties(
        { ...s, minuteRateCents: trialMinuteRate.value },
        penalties.value,
      ),
    }))
    .filter((row) => row.items.length),
)
</script>
<template>
  <div>
    <fieldset :disabled="!!p.locked || busy">
    <section class="card">
      <h3>当月班次与工作日历</h3>
      <p class="muted">
        仅对 {{ p.month }} 生效。使用同日班次，按北京时间计算。四次打卡按午休中点区分上下午；超过迟到转旷工阈值且有下午打卡记旷工半天，否则记旷工全天。
      </p>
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
    <fieldset :disabled="busy">
    <section class="card">
      <h3>考勤扣款规则（公司统一）</h3>
      <p class="muted">
        配置一次后所有月份沿用，无需每月重复设置；月份锁定后仍可修改。迟到默认按分段累计费率计算，超过免扣分钟后按次数追加；旷工按薪资时薪 × 旷工工时计算。规则在锁定考勤时快照，修改后已生成工资条需重新生成。
      </p>
      <div class="table-wrap">
        <table class="grid penalty-grid">
          <thead>
            <tr>
              <th>项目</th><th>启用</th><th>扣款方式</th><th>免扣</th><th>每扣一次</th><th>金额（元）</th><th>月上限（元）</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="item in penalties.items" :key="item.key">
              <tr>
                <td><b>{{ item.key }}</b></td>
                <td><input type="checkbox" v-model="item.enabled" :aria-label="`启用${item.key}`" /></td>
                <td>
                  <select v-model="item.mode" @change="changeMode(item)">
                    <option v-for="opt in modesOf(item.key)" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                  </select>
                </td>
                <td v-if="['progressiveRate', 'hourly'].includes(item.mode)" class="muted">按档位</td>
                <td v-else><input type="number" min="0" step="1" v-model.number="item.free" /> {{ freeUnitOf(item) }}</td>
                <template v-if="hasTiers(item)">
                  <td colspan="2" class="muted">按下方档位计算</td>
                  <td><input type="text" inputmode="decimal" v-model="capText[item.key]" placeholder="不限" /></td>
                </template>
                <template v-else-if="item.mode === 'hourly'">
                  <td colspan="2" class="muted">按薪资时薪 × 旷工工时</td>
                  <td><input type="text" inputmode="decimal" v-model="capText[item.key]" placeholder="不限" /></td>
                </template>
                <template v-else>
                  <td><input type="number" min="1" step="1" v-model.number="item.step" /> {{ unitOf(item) }}</td>
                  <td><input type="text" inputmode="decimal" v-model="amountText[item.key]" /></td>
                  <td><input type="text" inputmode="decimal" v-model="capText[item.key]" placeholder="不限" /></td>
                </template>
              </tr>
              <tr v-if="hasTiers(item)" class="tier-row-wrap">
                <td colspan="7">
                  <div class="tiers">
                    <div v-for="(tier, index) in item.tiers" :key="index" class="tier-row">
                      <label v-if="item.mode === 'eventCount'"
                        >第几次<input type="number" min="1" step="1" v-model.number="tier.from"
                      /></label>
                      <label v-else
                        >起点（{{ unitOf(item) }}）<input type="number" min="0" step="1" v-model.number="tier.from"
                      /></label>
                      <label v-if="item.mode === 'progressiveRate'"
                        >每分钟扣款（元）<input type="text" inputmode="decimal" v-model="tierRateText[item.key][index]"
                      /></label>
                      <label v-else
                        >扣款（元）<input type="text" inputmode="decimal" v-model="tierAmountText[item.key][index]"
                      /></label>
                      <button type="button" class="text-btn" @click="removeTier(item, index)">删除</button>
                    </div>
                    <button type="button" class="btn sm" @click="addTier(item)">＋ 添加档位</button>
                    <small v-if="item.mode === 'progressiveRate'" class="muted">按累计迟到分钟落入各区间，逐段乘每分钟费率后累加。</small>
                    <small v-else-if="item.mode === 'eventCount'" class="muted">累计迟到超过免扣分钟后的每次迟到，按第几次落入档位累加。</small>
                    <small v-else class="muted">按扣除免扣后的{{ unitOf(item) }}数落入最高档位，只扣该档固定金额。</small>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <p v-if="penaltyError" class="alerts" role="alert">{{ penaltyError }}</p>
      <div class="toolbar">
        <button class="btn primary" :disabled="busy" @click="savePenalties">保存扣款规则</button>
        <button class="btn" @click="showTrial = !showTrial">{{ showTrial ? '隐藏试算' : '试算当前考勤' }}</button>
      </div>
      <template v-if="showTrial">
        <div class="bar">
          <p class="muted">按当前已核对考勤试算，未保存的规则不会写入工资条。</p>
          <span class="spacer" />
          <label
            >试算时薪（元/小时）<input
              type="text"
              inputmode="decimal"
              v-model="trialHourly"
              placeholder="旷工试算用"
            />
          </label>
        </div>
        <p v-if="!trial.length" class="empty">当前没有产生扣款的异常。</p>
        <div v-for="row in trial" :key="row.id" class="trial-row">
          <b>{{ row.name }} · {{ row.empNo }}</b>
          <span v-for="item in row.items" :key="item.key">{{ item.key }} {{ money(item.cents) }} 元 · {{ item.note }}</span>
        </div>
      </template>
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
.penalty-grid input[type='number'] {
  width: 74px;
}
.penalty-grid input[type='text'] {
  width: 96px;
}
.tier-row-wrap td {
  background: #f8fafb;
}
.tiers {
  display: grid;
  gap: 8px;
}
.tier-row {
  display: flex;
  align-items: end;
  gap: 10px;
  flex-wrap: wrap;
}
.tier-row label {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
}
.tier-row input[type='number'] {
  width: 96px;
}
.tier-row input[type='text'] {
  width: 110px;
}
.trial-row {
  display: grid;
  gap: 4px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.bar label {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
}
.bar input {
  width: 140px;
}
.trial-row span {
  color: var(--muted);
  font-size: 13px;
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
