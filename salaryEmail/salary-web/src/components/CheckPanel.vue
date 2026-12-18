<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import ComparisonTable from './ComparisonTable.vue'
import { api } from '../api'
import type { CheckReport } from '../../shared/types'

const props = defineProps<{ version:number;masked:boolean }>()
const emit = defineEmits<{ (e:'checked', value:CheckReport|null):void; (e: 'error', v: string): void }>()

const report = ref<CheckReport | null>(null)
const loading = ref(false)

let sequence=0
async function load() {
  const id=++sequence
  report.value=null
  emit('checked',null)
  loading.value = true
  try {
    const result=await api.check()
    if(id!==sequence)return
    report.value=result
    emit('checked',result)
  } catch (e: any) {
    if(id===sequence) emit('error', e.message)
  } finally {
    if(id===sequence) loading.value = false
  }
}

onMounted(load)
// 导入/发送/清空后由父组件递增 version 触发重新体检
watch(
  () => props.version,
  () => load(),
)

const errors = computed(() => report.value?.issues.filter((i) => i.level === 'error') ?? [])
const warns = computed(() => report.value?.issues.filter((i) => i.level === 'warn') ?? [])
</script>

<template>
  <div class="check-inline" aria-live="polite">
    <div v-if="loading">正在核对工资表…</div>
    <template v-else-if="report">
      <div class="check-stats">
        <span class="badge" :class="report.ok ? 'success' : 'failed'">
          {{ report.ok ? '工资表检查通过' : '请修正以下问题' }}
        </span>
        <span class="mini muted">共 {{ report.stats.total }} 人</span>
        <span class="mini muted">
          实发合计 <b class="sensitive">{{report.stats.amount.toLocaleString('zh-CN')}}</b>
        </span>
        <span v-if="report.stats.month" class="mini muted">月份 {{ report.stats.month }}</span>
        <span v-if="report.compare" class="mini muted">
          上期（{{ report.compare.prevMonth }}）{{ report.compare.prevCount }} 人
        </span>
      </div>

      <ComparisonTable :report="report" :masked="masked"/>
      <div id="check-errors" v-if="errors.length" class="alerts" style="border-color: #fecaca; background: #fef2f2; color: #b91c1c">
        <b>必须处理（{{ errors.length }}）</b>
        <ul>
          <li v-for="(i, k) in errors" :key="k"><span :class="{sensitive:i.text.includes('金额')}">{{ i.text }}</span></li>
        </ul>
      </div>

      <details v-if="warns.length" class="alerts">
        <summary>有 {{warns.length}} 项提醒，点击查看</summary>
        <ul>
          <li v-for="(i, k) in warns" :key="k"><span :class="{sensitive:i.text.includes('金额')}">{{ i.text }}</span></li>
        </ul>
      </details>
    </template>
    <button v-else class="btn sm" @click="load">检查失败，重新检查</button>
  </div>
</template>
<style scoped>
.check-inline{padding-top:12px;border-top:1px solid var(--border)}
.check-stats{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
</style>
