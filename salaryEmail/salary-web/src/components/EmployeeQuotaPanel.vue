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
const adjustDrafts = reactive<Record<string, number>>({})
const busy = ref(false)
const error = ref('')
const message = ref('')

const savedDays = (id: string) =>
  overview.value?.config.adjustments.find(a => a.employeeId === id && a.year === year.value)?.days ?? 0
const dirty = (e: EmployeeQuota) => Number(adjustDrafts[e.id] ?? 0) !== savedDays(e.id)
function loadDrafts() {
  for (const e of overview.value?.employees ?? []) adjustDrafts[e.id] = savedDays(e.id)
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
async function saveOne(e: EmployeeQuota) {
  if (busy.value || readonly.value || !overview.value || !dirty(e)) return
  const config = overview.value.config
  const days = Number(adjustDrafts[e.id] ?? 0)
  const adjustments = [
    ...config.adjustments.filter(a => !(a.year === year.value && a.employeeId === e.id)),
    ...(days !== 0 ? [{ employeeId: e.id, year: year.value, days }] : []),
  ]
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
    await load()
    message.value = `${e.name} ${year.value} 年额度调整已保存。`
  } catch (err) { error.value = (err as Error).message }
  finally { busy.value = false }
}
onMounted(load)
</script>

<template>
  <div class="quota-panel">
    <section class="card">
      <div class="panel-head">
        <div>
          <h3>员工假期额度</h3>
          <small>按自然年查看全员年假额度，并汇总加班 1:1 折算的调休余额；已批准、待审批、撤销待审批的请假占用额度。</small>
        </div>
        <label class="field">查看年份
          <select v-model="year" :disabled="busy" @change="load"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select>
        </label>
      </div>
      <p class="muted mini">年假按「规则设置 → 年假额度规则」的分档与每天折算小时数（当前 {{ overview?.config.hoursPerDay ?? 8 }} 小时/天）计算；入职日期在「员工档案」维护，可在员工管理中补录或更正历史员工。</p>
      <div class="table-wrap">
        <table class="grid overview-grid">
          <thead>
            <tr>
              <th>工号</th><th>姓名</th><th>部门</th><th>入职日期</th>
              <th>年假年度（天）</th><th>年假已用（天）</th><th>年假剩余（天）</th>
              <th>调休已折算（小时）</th><th>调休已用（小时）</th><th>调休剩余（小时）</th>
              <th>年假额度调整（天）</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in overview?.employees ?? []" :key="e.id">
              <td>{{ e.empNo }}</td>
              <td>{{ e.name }}</td>
              <td>{{ e.department }}</td>
              <td>{{ e.hireDate || '—' }}</td>
              <td>{{ e.days }}</td>
              <td>{{ e.usedDays }}</td>
              <td>{{ e.remainingDays }}</td>
              <td>{{ e.comp?.earnedHours ?? 0 }}</td>
              <td>{{ e.comp?.usedHours ?? 0 }}</td>
              <td>{{ e.comp?.remainingHours ?? 0 }}</td>
              <td><input type="number" step="0.01" v-model.number="adjustDrafts[e.id]" :disabled="busy||readonly" :aria-label="e.name + '额度调整'" /></td>
              <td class="row-actions">
                <button v-if="!readonly && dirty(e)" type="button" class="btn sm primary" :disabled="busy" @click="saveOne(e)" :aria-label="'保存' + e.name + '额度调整'">保存</button>
                <span v-else class="muted mini">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!readonly" class="muted mini">修改「年假额度调整」后，点该行「保存」即可生效；调整可补录旧系统已休或特批天数。</p>
    </section>
    <p v-if="error" class="alerts" role="alert">{{ error }}</p>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
  </div>
</template>

<style scoped>
.quota-panel .card{margin-bottom:16px}
.field{margin:0;display:flex;align-items:center;gap:8px}
.table-wrap{overflow-x:auto;margin-block:12px}
.overview-grid{min-width:1040px}
.grid input[type=number]{width:100%;min-width:110px}
.row-actions{white-space:nowrap;width:80px}
.row-actions .btn.sm{padding:4px 10px}
</style>
