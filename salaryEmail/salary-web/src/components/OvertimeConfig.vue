<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { req } from '../api'
import {
  defaultOvertimeConfig,
  validateOvertimeConfig,
  type OvertimeConfig,
  type OvertimeExcludedRange,
} from '../../shared/overtime'

const props = defineProps<{ role: string }>()
const readonly = computed(() => props.role !== 'admin' && props.role !== 'hr')
const config = ref<OvertimeConfig>({ ...defaultOvertimeConfig })
const workdayStart = ref('')
const ranges = ref<OvertimeExcludedRange[]>([])
const busy = ref(false)
const error = ref('')
const message = ref('')
const valid = computed(() => {
  try {
    validateOvertimeConfig({ workdayStart: workdayStart.value, excludedRanges: ranges.value })
    return true
  } catch {
    return false
  }
})
function loadDrafts() {
  workdayStart.value = config.value.workdayStart
  ranges.value = config.value.excludedRanges.map(r => ({ ...r }))
}
async function load() {
  busy.value = true
  error.value = message.value = ''
  try {
    config.value = await req<OvertimeConfig>('/api/attendance/overtime-config')
    loadDrafts()
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
function addRange() {
  ranges.value.push({ start: '12:00', end: '13:00' })
}
function removeRange(index: number) {
  ranges.value.splice(index, 1)
}
async function save() {
  if (busy.value || readonly.value || !valid.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    const payload = validateOvertimeConfig({ workdayStart: workdayStart.value, excludedRanges: ranges.value })
    config.value = await req<OvertimeConfig>('/api/attendance/overtime-config', {
      method: 'POST',
      body: JSON.stringify({ ...payload, revision: config.value.revision }),
    })
    loadDrafts()
    message.value = '加班时长配置已保存，之后提交的加班申请将按新规则计算。'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
onMounted(load)
</script>

<template>
  <form class="card overtime-config" @submit.prevent="save">
    <div class="panel-head">
      <div>
        <h3>加班时长配置</h3>
        <small>公司统一配置，影响新提交加班申请的有效时长与 1:1 折算调休；已提交 / 已批准记录保留原时长。</small>
      </div>
    </div>
    <p class="muted mini">工作日加班从「制度下班时间」与下方设置时间中较晚者开始计算；周末（休息日）加班按每天钟点扣除下方不计入时段。</p>
    <div class="toolbar">
      <label class="field">工作日加班开始时间
        <input type="time" v-model="workdayStart" :disabled="busy||readonly" aria-label="工作日加班开始时间" />
      </label>
      <button v-if="!readonly" type="button" class="btn sm" :disabled="busy||!workdayStart" @click="workdayStart=''">按制度下班时间</button>
      <span class="muted mini">留空或早于制度下班时间（默认 18:00）时，按制度下班时间起算。</span>
    </div>
    <div class="table-wrap">
      <table class="grid ranges-grid">
        <thead><tr><th>周末加班不计入时段（开始）</th><th>不计入时段（结束）</th><th v-if="!readonly">操作</th></tr></thead>
        <tbody>
          <tr v-if="!ranges.length"><td :colspan="readonly?2:3" class="muted mini">暂无不计入时段，周末加班时长全部计入。</td></tr>
          <tr v-for="(r, i) in ranges" :key="i">
            <td><input type="time" v-model="r.start" :disabled="busy||readonly" :aria-label="'第'+(i+1)+'段开始时间'" required /></td>
            <td><input type="time" v-model="r.end" :disabled="busy||readonly" :aria-label="'第'+(i+1)+'段结束时间'" required /></td>
            <td v-if="!readonly"><button type="button" class="btn sm remove" :disabled="busy" @click="removeRange(i)">删除</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="muted mini">例如 12:00–13:00、18:00–19:00：周末加班按自然日分别扣除落在时段内的分钟，跨次日也按各天钟点扣除。</p>
    <div class="toolbar" v-if="!readonly">
      <button type="button" class="btn" :disabled="busy||ranges.length>=20" @click="addRange">＋ 新增不计入时段</button>
      <span class="spacer"/>
      <button class="btn primary" :disabled="busy||!valid">保存配置</button>
    </div>
    <p v-if="error" class="alerts" role="alert">{{ error }}</p>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
  </form>
</template>

<style scoped>
.overtime-config .panel-head{margin-bottom:12px}
.overtime-config .toolbar{margin-block:12px;gap:10px;flex-wrap:wrap;align-items:center}
.overtime-config .field{margin:0;display:flex;flex-direction:row;align-items:center;gap:8px}
.table-wrap{overflow-x:auto;margin-block:12px}
.ranges-grid{min-width:0;max-width:560px}
.ranges-grid input[type=time]{width:100%;min-width:120px}
.remove{color:var(--danger)}
</style>
