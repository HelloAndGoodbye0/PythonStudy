<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { req } from '../api'
import type { LeaveQuotaConfig, LeaveQuotaTier } from '../../shared/leaveQuota'

const props = defineProps<{ role: string }>()
const readonly = computed(() => props.role !== 'admin' && props.role !== 'hr')
const config = ref<LeaveQuotaConfig>()
type DraftTier = Omit<LeaveQuotaTier, 'maxYears'> & { maxYears: number | null | '' }
const tiers = ref<DraftTier[]>([])
const hoursPerDay = ref(8)
const busy = ref(false)
const error = ref('')
const message = ref('')
const complete = computed(() => tiers.value.length > 0 && tiers.value.every(t =>
  Number.isInteger(t.minYears) && t.minYears >= 1 &&
  (t.maxYears === null || t.maxYears === '' ||
    (Number.isInteger(t.maxYears) && Number(t.maxYears) > t.minYears)) &&
  Number.isFinite(t.days) && t.days >= 0))

function loadDrafts() {
  tiers.value = config.value ? config.value.tiers.map(t => ({ ...t })) : []
  hoursPerDay.value = config.value?.hoursPerDay ?? 8
}
async function load() {
  busy.value = true
  error.value = message.value = ''
  try {
    config.value = await req<LeaveQuotaConfig>('/api/leave/quota-config')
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
  if (busy.value || readonly.value || !complete.value || !config.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    config.value = await req<LeaveQuotaConfig>('/api/leave/quota-config', {
      method: 'POST',
      body: JSON.stringify({
        revision: config.value.revision, hoursPerDay: hoursPerDay.value,
        tiers: tiers.value.map(t => ({ ...t, maxYears: t.maxYears === '' ? null : t.maxYears })),
        adjustments: config.value.adjustments,
      }),
    })
    loadDrafts()
    message.value = '年假额度规则已保存，所有年份沿用（次年 1 月按新司龄重置）。'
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
          <small>公司统一配置，按自然年 1–12 月计算，次年 1 月按新司龄重置；满 1 年才享受年假。全员年假 / 调休额度与入职日期维护请到「员工管理 → 假期额度」。</small>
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
        <button class="btn primary" :disabled="busy||!complete">保存规则</button>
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
.tiers-grid{min-width:0}
.tiers-grid th{white-space:normal;font-size:12px}
.tiers-grid input[type=number]{min-width:0}
.remove{color:var(--danger)}
</style>
