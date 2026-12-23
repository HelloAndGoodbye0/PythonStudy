<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { req } from '../api'
import type { LeaveQuotaConfig, LeaveQuotaTier } from '../../shared/leaveQuota'

type EmployeeQuota = {
  id: string
  name: string
  empNo: string
  department: string
  hireDate: string
  days: number
  usedDays: number
  remainingDays: number
}
type Overview = { year: string; config: LeaveQuotaConfig; employees: EmployeeQuota[] }

const props = defineProps<{ role: string }>()
const readonly = computed(() => props.role !== 'admin' && props.role !== 'hr')
const currentYear = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4)
const year = ref(currentYear)
const years = Array.from({ length: 7 }, (_, i) => String(Number(currentYear) - 3 + i))
const overview = ref<Overview>()
type DraftTier = Omit<LeaveQuotaTier, 'maxYears'> & { maxYears: number | null | '' }
const tiers = ref<DraftTier[]>([])
const hoursPerDay = ref(8)
const hireDrafts = reactive<Record<string, string>>({})
const adjustDrafts = reactive<Record<string, number>>({})
const busy = ref(false)
const error = ref('')
const message = ref('')
const complete = computed(() => tiers.value.length > 0 && tiers.value.every(t =>
  Number.isInteger(t.minYears) && t.minYears >= 1 &&
  (t.maxYears === null || t.maxYears === '' ||
    (Number.isInteger(t.maxYears) && Number(t.maxYears) > t.minYears)) &&
  Number.isFinite(t.days) && t.days >= 0))

function loadDrafts() {
  const config = overview.value?.config
  tiers.value = config ? config.tiers.map(t => ({ ...t })) : []
  hoursPerDay.value = config?.hoursPerDay ?? 8
  for (const e of overview.value?.employees ?? []) {
    hireDrafts[e.id] = e.hireDate
    adjustDrafts[e.id] = config?.adjustments.find(a => a.employeeId === e.id && a.year === year.value)?.days ?? 0
  }
}
async function load() {
  busy.value = true
  error.value = message.value = ''
  try {
    overview.value = await req<Overview>('/api/leave/quota/overview?year=' + encodeURIComponent(year.value))
    loadDrafts()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
function addTier() {
  const last = tiers.value[tiers.value.length - 1]
  const min = last?.maxYears === '' || last?.maxYears === null || last?.maxYears === undefined ? 1 : last.maxYears
  tiers.value.push({ minYears: min, maxYears: null, days: 0 })
  if (last) last.maxYears = min
}
function removeTier(index: number) {
  const removed = tiers.value[index]
  tiers.value.splice(index, 1)
  const prev = tiers.value[index - 1]
  if (prev && removed) prev.maxYears = removed.maxYears === '' ? null : removed.maxYears
}
async function saveRules() {
  if (busy.value || readonly.value || !complete.value || !overview.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    const current = overview.value.config
    const adjustments = [
      ...current.adjustments.filter(a => a.year !== year.value),
      ...Object.entries(adjustDrafts).filter(([, days]) => Number(days) !== 0)
        .map(([employeeId, days]) => ({ employeeId, year: year.value, days: Number(days) })),
    ]
    await req('/api/leave/quota-config', {
      method: 'POST',
      body: JSON.stringify({
        revision: current.revision, hoursPerDay: hoursPerDay.value,
        tiers: tiers.value.map(t => ({ ...t, maxYears: t.maxYears === '' ? null : t.maxYears })),
        adjustments,
      }),
    })
    message.value = '年假额度规则已保存，所有年份沿用（次年 1 月按新司龄重置）。'
    await load()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
async function saveHireDates() {
  if (busy.value || readonly.value || !overview.value) return
  const dirty = overview.value.employees.filter(e => (hireDrafts[e.id] ?? '') !== e.hireDate)
  if (!dirty.length) return
  busy.value = true
  error.value = message.value = ''
  try {
    for (const e of dirty) {
      await req('/api/leave/quota/hire-date', {
        method: 'POST', body: JSON.stringify({ employeeId: e.id, hireDate: hireDrafts[e.id] }),
      })
    }
    message.value = '入职日期已更新，年假额度已重新计算。'
    await load()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
onMounted(load)
</script>

<template>
  <div class="quota-panel">
    <form class="card" @submit.prevent="saveRules">
      <div class="panel-head">
        <div>
          <h3>年假额度规则</h3>
          <small>公司统一配置，按自然年 1–12 月计算，次年 1 月按新司龄重置；满 1 年才享受年假。</small>
        </div>
      </div>
      <div class="toolbar">
        <label class="field">每天折算小时数
          <input type="number" min="1" max="24" step="0.5" v-model.number="hoursPerDay" :disabled="busy||readonly" required />
        </label>
        <span class="muted mini">用于把年假天数折算为分钟并校验额度</span>
      </div>
      <div class="table-wrap">
        <table class="grid tiers-grid">
          <thead><tr><th>司龄下限（年）</th><th>司龄上限（年，空为不限）</th><th>年假天数</th><th v-if="!readonly">操作</th></tr></thead>
          <tbody>
            <tr v-for="(t, i) in tiers" :key="i">
              <td><input type="number" min="1" max="50" step="1" v-model.number="t.minYears" :disabled="busy||readonly" required /></td>
              <td><input type="number" min="2" max="60" step="1" v-model.number="t.maxYears" :disabled="busy||readonly" placeholder="不限" /></td>
              <td><input type="number" min="0" max="60" step="0.01" v-model.number="t.days" :disabled="busy||readonly" required /></td>
              <td v-if="!readonly"><button type="button" class="btn sm remove" :disabled="busy||tiers.length<=1" @click="removeTier(i)">删除</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted mini">新员工满一年当年按「档位天数 × 剩余月数 ÷ 12」折算；档位按当年 1 月 1 日司龄判定。</p>
      <div class="toolbar" v-if="!readonly">
        <button type="button" class="btn" :disabled="busy" @click="addTier">＋ 新增档位</button>
        <span class="spacer"/>
        <button class="btn primary" :disabled="busy||!complete">保存规则与额度调整</button>
      </div>
    </form>

    <form class="card" @submit.prevent="saveHireDates">
      <div class="panel-head">
        <div>
          <h3>{{ year }} 年员工年假额度</h3>
          <small>入职日期新增员工时自动记录当天；历史员工请在此补录。「额度调整」可补录旧系统已休或特批天数。</small>
        </div>
        <label class="field">查看年份<select v-model="year" :disabled="busy" @change="load"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select></label>
      </div>
      <div class="table-wrap">
        <table class="grid overview-grid">
          <thead><tr><th>工号</th><th>姓名</th><th>部门</th><th>入职日期</th><th>年度额度（天）</th><th>已用（天）</th><th>剩余（天）</th><th>额度调整（天）</th></tr></thead>
          <tbody>
            <tr v-for="e in overview?.employees ?? []" :key="e.id">
              <td>{{ e.empNo }}</td>
              <td>{{ e.name }}</td>
              <td>{{ e.department }}</td>
              <td><input type="date" v-model="hireDrafts[e.id]" :disabled="busy||readonly" :aria-label="e.name + '入职日期'" /></td>
              <td>{{ e.days }}</td>
              <td>{{ e.usedDays }}</td>
              <td>{{ e.remainingDays }}</td>
              <td><input type="number" step="0.01" v-model.number="adjustDrafts[e.id]" :disabled="busy||readonly" :aria-label="e.name + '额度调整'" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="toolbar" v-if="!readonly">
        <span class="muted mini">额度调整与上方规则一起保存；入职日期单独保存并即时重算额度。</span>
        <span class="spacer"/>
        <button class="btn" :disabled="busy">保存入职日期</button>
      </div>
    </form>
    <p v-if="error" class="alerts" role="alert">{{ error }}</p>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
  </div>
</template>

<style scoped>
.quota-panel .card{margin-bottom:16px}
.toolbar{margin-block:12px;gap:10px;flex-wrap:wrap;align-items:center}
.field{margin:0;display:flex;align-items:center;gap:8px}
.field input[type=number]{width:6em}
.table-wrap{overflow-x:auto;margin-block:12px}
.overview-grid{min-width:720px}
.grid input[type=number],.grid input[type=date]{width:100%;min-width:90px}
.tiers-grid{min-width:0}
.tiers-grid th{white-space:normal;font-size:12px}
.tiers-grid input[type=number]{min-width:0}
.remove{color:var(--danger)}
</style>
