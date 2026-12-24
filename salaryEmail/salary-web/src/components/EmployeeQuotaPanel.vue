<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { req } from '../api'
import type { LeaveQuotaConfig } from '../../shared/leaveQuota'
import type { CompLeaveBalance } from '../../shared/overtime'

type EmployeeQuota = {
  id: string
  name: string
  empNo: string
  department: string
  hireDate: string
  days: number
  usedDays: number
  remainingDays: number
  comp: CompLeaveBalance
}
type Overview = { year: string; config: LeaveQuotaConfig; employees: EmployeeQuota[] }

const props = defineProps<{ role: string }>()
const readonly = computed(() => props.role !== 'admin' && props.role !== 'hr')
const currentYear = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4)
const year = ref(currentYear)
const years = Array.from({ length: 7 }, (_, i) => String(Number(currentYear) - 3 + i))
const overview = ref<Overview>()
const hireDrafts = reactive<Record<string, string>>({})
const adjustDrafts = reactive<Record<string, number>>({})
const busy = ref(false)
const error = ref('')
const message = ref('')

function loadDrafts() {
  for (const e of overview.value?.employees ?? []) {
    hireDrafts[e.id] = e.hireDate
    adjustDrafts[e.id] = overview.value?.config.adjustments
      .find(a => a.employeeId === e.id && a.year === year.value)?.days ?? 0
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
async function saveAdjustments() {
  if (busy.value || readonly.value || !overview.value) return
  const config = overview.value.config
  const adjustments = [
    ...config.adjustments.filter(a => a.year !== year.value),
    ...Object.entries(adjustDrafts).filter(([, days]) => Number(days) !== 0)
      .map(([employeeId, days]) => ({ employeeId, year: year.value, days: Number(days) })),
  ]
  if (JSON.stringify(adjustments) === JSON.stringify(config.adjustments)) return
  busy.value = true
  error.value = message.value = ''
  try {
    await req('/api/leave/quota-config', {
      method: 'POST',
      body: JSON.stringify({
        revision: config.revision, hoursPerDay: config.hoursPerDay,
        tiers: config.tiers, adjustments,
      }),
    })
    message.value = `${year.value} 年年假额度调整已保存。`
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
    <form class="card" @submit.prevent="saveAdjustments">
      <div class="panel-head">
        <div>
          <h3>员工假期额度</h3>
          <small>按自然年查看全员年假额度，并汇总加班 1:1 折算的调休余额；已批准、待审批、撤销待审批的请假占用额度。</small>
        </div>
        <label class="field">查看年份
          <select v-model="year" :disabled="busy" @change="load"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select>
        </label>
      </div>
      <p class="muted mini">年假按「考勤管理 → 年假额度配置」的分档与每天折算小时数（当前 {{ overview?.config.hoursPerDay ?? 8 }} 小时/天）计算；入职日期新增员工时自动记录创建当天，历史员工可在此补录。</p>
      <div class="table-wrap">
        <table class="grid overview-grid">
          <thead>
            <tr>
              <th>工号</th><th>姓名</th><th>部门</th><th>入职日期</th>
              <th>年假年度（天）</th><th>年假已用（天）</th><th>年假剩余（天）</th>
              <th>调休已折算（小时）</th><th>调休已用（小时）</th><th>调休剩余（小时）</th>
              <th>年假额度调整（天）</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in overview?.employees ?? []" :key="e.id">
              <td>{{ e.empNo }}</td>
              <td>{{ e.name }}</td>
              <td>{{ e.department }}</td>
              <td><input type="date" v-model="hireDrafts[e.id]" :disabled="busy||readonly" :aria-label="e.name + '入职日期'" /></td>
              <td>{{ e.days }}</td>
              <td>{{ e.usedDays }}</td>
              <td>{{ e.remainingDays }}</td>
              <td>{{ e.comp?.earnedHours ?? 0 }}</td>
              <td>{{ e.comp?.usedHours ?? 0 }}</td>
              <td>{{ e.comp?.remainingHours ?? 0 }}</td>
              <td><input type="number" step="0.01" v-model.number="adjustDrafts[e.id]" :disabled="busy||readonly" :aria-label="e.name + '额度调整'" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="toolbar" v-if="!readonly">
        <span class="muted mini">额度调整与入职日期分别保存；调整可补录旧系统已休或特批天数。</span>
        <span class="spacer"/>
        <button type="button" class="btn" :disabled="busy" @click="saveHireDates">保存入职日期</button>
        <button class="btn primary" :disabled="busy">保存额度调整</button>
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
.table-wrap{overflow-x:auto;margin-block:12px}
.overview-grid{min-width:980px}
.grid input[type=number],.grid input[type=date]{width:100%;min-width:110px}
</style>
