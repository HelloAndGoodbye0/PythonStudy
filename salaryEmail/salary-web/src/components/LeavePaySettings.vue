<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { req } from '../api'
import { leaveTypes } from '../../shared/leave'
import type { LeavePayPolicy, LeavePayRule } from '../../shared/leavePay'
const emit = defineEmits<{ saved: [] }>()

type DraftRule = Omit<LeavePayRule, 'mode' | 'percent'> & { mode: LeavePayRule['mode'] | ''; percent: number | '' }
const policy = ref<LeavePayPolicy | null>(null)
const draft = ref<DraftRule[]>([])
const busy = ref(false)
const error = ref('')
const message = ref('')
const complete = computed(() => draft.value.length === leaveTypes.length &&
  draft.value.every(rule => rule.mode && (rule.mode !== 'ratio' || rule.percent !== '')))

function loadDraft() {
  draft.value = leaveTypes.map(type => {
    const rule = policy.value?.rules.find(rule => rule.type === type)
    return rule ? { ...rule } : { type, mode:'', percent:'', affectsFullAttendance:true }
  })
}
onMounted(async () => {
  busy.value = true
  try {
    policy.value = await req<LeavePayPolicy | null>('/api/payroll/leave-pay')
    loadDraft()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
})
async function save() {
  if (busy.value || !complete.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    policy.value = await req<LeavePayPolicy>('/api/payroll/leave-pay', {
      method:'POST',
      body:JSON.stringify({ revision:policy.value?.revision, rules:draft.value }),
    })
    loadDraft()
    message.value = '已保存为公司统一配置，所有月份沿用。若已有含请假且未锁定的工资条，请重新核算。'
    emit('saved')
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
</script>

<template>
  <form class="card leave-pay-settings" @submit.prevent="save">
    <div class="panel-head">
      <div>
        <h3>请假计薪规则</h3>
        <small>公司统一配置，配置一次后所有月份沿用。</small>
      </div>
      <span class="spacer"/>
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
