<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { req } from '../api'
import { leaveTypes } from '../../shared/leave'
import { leavePayPolicyFor, type LeavePayPolicy, type LeavePayRule } from '../../shared/leavePay'

const props = defineProps<{ initialMonth?: string }>()
type DraftRule = Omit<LeavePayRule, 'mode' | 'percent'> & { mode: LeavePayRule['mode'] | ''; percent: number | '' }
const month = ref(props.initialMonth || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7))
const policies = ref<LeavePayPolicy[]>([])
const draft = ref<DraftRule[]>([])
const busy = ref(false)
const error = ref('')
const message = ref('')
const effective = computed(() => leavePayPolicyFor(policies.value, month.value))
const savedForMonth = computed(() => policies.value.find(policy => policy.month === month.value))
const complete = computed(() => !!month.value && draft.value.length === leaveTypes.length &&
  draft.value.every(rule => rule.mode && (rule.mode !== 'ratio' || rule.percent !== '')))

function loadDraft() {
  draft.value = leaveTypes.map(type => {
    const rule = effective.value?.rules.find(rule => rule.type === type)
    return rule ? { ...rule } : { type, mode:'', percent:'', affectsFullAttendance:true }
  })
}
watch(month, () => {
  message.value = error.value = ''
  loadDraft()
})
onMounted(async () => {
  busy.value = true
  try {
    policies.value = await req<LeavePayPolicy[]>('/api/payroll/leave-pay')
    loadDraft()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
})
async function save() {
  if (busy.value || !complete.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    const policy = await req<LeavePayPolicy>('/api/payroll/leave-pay', {
      method:'POST',
      body:JSON.stringify({ month:month.value, revision:savedForMonth.value?.revision, rules:draft.value }),
    })
    policies.value = [...policies.value.filter(p => p.month !== policy.month), policy]
    loadDraft()
    message.value = policy.month + ' 起执行。若当月已有含请假的工资条，请重新核算。'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
</script>

<template>
  <form class="card leave-pay-settings" @submit.prevent="save">
    <div class="panel-head">
      <div>
        <h3>请假计薪规则</h3>
        <small v-if="effective">{{ effective.month }} 起执行{{ savedForMonth ? '' : '，本月沿用该标准' }}</small>
        <small v-else>请为各假别选择计薪方式。保存前，当月沿用原有算法。</small>
      </div>
      <span class="spacer"/>
      <label class="field">生效月份<input type="month" v-model="month" required min="2000-01" max="2099-12" :disabled="busy" /></label>
    </div>
    <div v-if="draft.length" class="table-wrap">
      <table class="grid">
        <thead><tr><th scope="col">假别</th><th scope="col">计薪方式</th><th scope="col">计薪比例</th><th scope="col">全勤奖</th></tr></thead>
        <tbody>
          <tr v-for="rule in draft" :key="rule.type">
            <td><strong>{{ rule.type }}</strong></td>
            <td><select v-model="rule.mode" :aria-label="rule.type+'计薪方式'" :disabled="busy" required>
              <option value="" disabled>请选择</option><option value="paid">带薪</option>
              <option value="unpaid">无薪</option><option value="ratio">按比例计薪</option>
            </select></td>
            <td><template v-if="rule.mode==='ratio'">
              <input type="number" min="0" max="100" step="0.01" required v-model.number="rule.percent"
                :aria-label="rule.type+'计薪比例（%）'" :disabled="busy" placeholder="请输入比例"/> %
            </template><span v-else>{{rule.mode==='paid'?'100%':rule.mode==='unpaid'?'0%':'—'}}</span></td>
            <td><label class="full-attendance"><input type="checkbox" v-model="rule.affectsFullAttendance"
              :aria-label="rule.type+'影响全勤奖'" :disabled="busy"/> 影响全勤奖</label></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="error" class="alerts" role="alert">{{error}}</p>
    <p v-if="message" class="notice" role="status">{{message}}</p>
    <div class="toolbar settings-actions">
      <small class="muted">不影响全勤奖的假别，仍需满足其他发奖条件。请假扣款会在工资条单列。</small>
      <span class="spacer"/>
      <button class="btn primary" :disabled="busy||!complete">{{busy?'处理中…':'保存计薪规则'}}</button>
    </div>
  </form>
</template>

<style scoped>
h3{margin:0 0 5px}
.field{margin:0}
.table-wrap{overflow-x:auto;margin-block:14px}
.grid{min-width:430px}
.grid input[type=number]{width:8em}
.full-attendance{display:flex;align-items:center;gap:6px;white-space:nowrap}
.settings-actions{align-items:center}
</style>
