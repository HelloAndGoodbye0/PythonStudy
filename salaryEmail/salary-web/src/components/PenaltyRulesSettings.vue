<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { req } from '../api'
import type { Analysis, View } from '../../shared/attendance'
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

const rules = ref<PenaltyRules>(defaultPenaltyRules('', ''))
const analysis = ref<Analysis>()
const amountText = ref<Record<string, string>>({})
const capText = ref<Record<string, string>>({})
const tierAmountText = ref<Record<string, string[]>>({})
const tierRateText = ref<Record<string, string[]>>({})
const penaltyError = ref('')
const message = ref('')
const busy = ref(false)
const showTrial = ref(false)
const trialHourly = ref('')
const modeOptions = Object.entries(PENALTY_MODE_LABEL) as [PenaltyMode, string][]

function cloneRules(value: PenaltyRules): PenaltyRules {
  return JSON.parse(JSON.stringify(value)) as PenaltyRules
}
function syncPenaltyInputs() {
  amountText.value = Object.fromEntries(rules.value.items.map((i) => [i.key, money(i.amountCents)]))
  capText.value = Object.fromEntries(
    rules.value.items.map((i) => [i.key, i.capCents ? money(i.capCents) : '']),
  )
  tierAmountText.value = Object.fromEntries(
    rules.value.items.map((i) => [i.key, i.tiers.map((t) => money(t.amountCents))]),
  )
  tierRateText.value = Object.fromEntries(
    rules.value.items.map((i) => [i.key, i.tiers.map((t) => ((t.rateCents ?? 0) / 100).toFixed(2))]),
  )
}
syncPenaltyInputs()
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
async function load() {
  busy.value = true
  penaltyError.value = message.value = ''
  const month = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)
  try {
    const [saved, view] = await Promise.all([
      req<PenaltyRules>('/api/attendance/penalty-rules'),
      req<View>('/api/attendance/' + month),
    ])
    rules.value = cloneRules(saved)
    analysis.value = view.analysis
    syncPenaltyInputs()
  } catch (e) {
    penaltyError.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function savePenalties() {
  penaltyError.value = message.value = ''
  try {
    const items = rules.value.items.map((item) => ({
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
    rules.value = await req<PenaltyRules>('/api/attendance/penalty-rules', {
      method: 'POST',
      body: JSON.stringify({ rules: payload }),
    })
    syncPenaltyInputs()
    message.value = '考勤异常扣款规则已保存，所有月份沿用；修改后已生成工资条需重新生成。'
  } catch (e: any) {
    penaltyError.value = e.message
  }
}
const trialHourlyCents = computed(() => {
  try {
    return trialHourly.value ? toCents(trialHourly.value) : 0
  } catch {
    return 0
  }
})
const trial = computed(() =>
  (analysis.value?.summary ?? [])
    .map((s) => ({
      id: s.id,
      name: s.name,
      empNo: s.empNo,
      items: calculateAttendancePenalties(
        { ...s, absenceRate: { cents: trialHourlyCents.value, minutes: 60 } },
        rules.value,
      ),
    }))
    .filter((row) => row.items.length),
)
onMounted(load)
</script>

<template>
  <form class="card" @submit.prevent="savePenalties">
    <div class="panel-head">
      <div>
        <h3>考勤异常扣款规则</h3>
        <small>配置一次后所有月份沿用，无需每月重复设置；月份锁定后仍可修改。迟到默认按分段累计费率计算，超过免扣分钟后按次数追加；旷工按薪资时薪 × 旷工工时计算。规则在锁定考勤时快照，修改后已生成工资条需重新生成。</small>
      </div>
    </div>
    <div class="table-wrap">
      <table class="grid penalty-grid">
        <thead>
          <tr>
            <th>项目</th><th>启用</th><th>扣款方式</th><th>免扣</th><th>每扣一次</th><th>金额（元）</th><th>月上限（元）</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="item in rules.items" :key="item.key">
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
                <td colspan="2" class="muted">时薪 × 当月旷工工时，最终扣款四舍五入到分</td>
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
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <div class="toolbar">
      <button class="btn primary" :disabled="busy">保存扣款规则</button>
      <button type="button" class="btn" @click="showTrial = !showTrial">{{ showTrial ? '隐藏试算' : '试算当前考勤' }}</button>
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
  </form>
</template>

<style scoped>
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
</style>
