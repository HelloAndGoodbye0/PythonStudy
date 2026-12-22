<script setup lang="ts">
import JobReport from './JobReport.vue'
import SentMailModal from './SentMailModal.vue'
import { computed, ref, onMounted } from 'vue'
import { api, exportLogUrl } from '../api'
import type { LogEntry } from '../../shared/types'

const props = defineProps<{ logs: LogEntry[]; batchId?: string }>()
const emit = defineEmits<{
  (e: 'retry', ids: string[], batchId?: string): void
  (e: 'refresh'): void
  (e: 'error', v: string): void
}>()

const reports = ref<Awaited<ReturnType<typeof api.reports>>>([])
const report = ref<Awaited<ReturnType<typeof api.job>>>()
async function load(id?: string) {
  try {
    if (id) report.value = await api.job(id)
    else reports.value = await api.reports()
  } catch (e: any) {
    emit('error', e.message)
  }
}
onMounted(() => load())
const keyword = ref('')
const status = ref<'all' | 'success' | 'failed' | 'unknown'>('all')

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return props.logs.filter((l) => {
    if (status.value !== 'all' && l.status !== status.value) return false
    if (kw && !`${l.name} ${l.email}`.toLowerCase().includes(kw)) return false
    return true
  })
})

const okCount = computed(() => props.logs.filter((l) => l.status === 'success').length)
const failCount = computed(() => props.logs.filter((l) => l.status === 'failed').length)
const mailId = ref('')
</script>

<template>
  <details class="card">
    <summary>发送报告 · 最近 {{ reports.length }} 次任务</summary>
    <div class="toolbar" style="margin-top: 14px">
      <select
        aria-label="选择发送报告"
        :value="report?.id || ''"
        @change="load(($event.target as HTMLSelectElement).value)"
      >
        <option disabled value="">选择一次发送任务</option>
        <option v-for="j in reports" :key="j.id" :value="j.id">
          {{ new Date(j.startedAt).toLocaleString('zh-CN') }} · {{ j.period }} · 失败 {{ j.failed }} 人
        </option></select
      ><button class="btn sm" @click="load()">刷新报告</button>
    </div>
    <JobReport
      v-if="report"
      :job="report"
      :key="report.id"
      :retryable="!!batchId && batchId === report.batchId"
      @retry="emit('retry', $event, report?.batchId)"
    />
    <p v-if="report?.failed && report.batchId !== batchId" class="mini muted">
      此报告不属于当前工资条，仅供查询。请核对原工资条、月份和版本后再处理失败人员。
    </p>
  </details>
  <div class="card">
    <h3>发送日志</h3>
    <div class="toolbar">
      <input v-model="keyword" type="text" placeholder="搜索姓名 / 邮箱" style="width: 180px" />
      <select v-model="status">
        <option value="all">全部结果</option>
        <option value="success">仅成功</option>
        <option value="unknown">待核对</option>
        <option value="failed">仅失败</option>
      </select>
      <button class="btn sm" @click="emit('refresh')">刷新</button>
      <a :href="exportLogUrl"><button class="btn sm">导出 CSV</button></a>
      <span class="spacer" />
      <span class="mini muted">
        共 {{ props.logs.length }} 条 · 成功 {{ okCount }} · 失败 {{ failCount }}
      </span>
    </div>

    <div v-if="!props.logs.length" class="empty">暂无发送记录</div>
    <div v-else class="table-wrap">
      <table class="grid logs">
        <thead>
          <tr>
            <th style="width: 150px">时间</th>
            <th>姓名 / 邮箱</th>
            <th>月份 / 类型 / 版本</th>
            <th style="width: 80px">结果</th>
            <th>失败原因</th>
            <th style="width: 120px">已发送内容</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="l in filtered" :key="l.id">
            <td data-label="时间">{{ new Date(l.time).toLocaleString('zh-CN') }}</td>
            <td data-label="姓名 / 邮箱">
              <b>{{ l.name }}</b>
              <small>{{ l.email }}</small>
            </td>
            <td data-label="月份 / 类型 / 版本">
              {{ l.period || '旧记录' }}
              <small>工资条：{{ l.sheet }}</small>
            </td>
            <td data-label="结果">
              <span v-if="l.status === 'success'" class="badge success">已发送</span>
              <span v-else class="badge failed">{{
                l.status === 'unknown' ? '待核对' : l.status === 'sending' ? '发送中' : '失败'
              }}</span>
            </td>
            <td data-label="失败原因" class="muted" style="white-space: normal">{{ l.error || '—' }}</td>
            <td data-label="已发送内容" class="mail-cell">
              <button v-if="l.hasMail" class="btn sm mail-btn" @click="mailId = l.id">查看已发内容</button>
              <small v-else-if="l.status === 'success'">旧记录未保存快照</small>
              <span v-else class="muted">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
  <SentMailModal v-if="mailId" :log-id="mailId" @close="mailId = ''" />
</template>
<style scoped>
.logs small {
  display: block;
  margin-top: 4px;
  color: var(--muted);
  font-size: 12px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.logs td.mail-cell small {
  margin-top: 0;
}
.mail-btn {
  color: var(--primary);
  border-color: #bfe3dc;
  background: #f2fbf9;
}
.mail-btn:hover {
  background: #e4f7f2;
}
@media (max-width: 860px) {
  .logs thead {
    display: none;
  }
  .logs,
  .logs tbody,
  .logs tr,
  .logs td {
    display: block;
    width: 100%;
  }
  .logs tr {
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
  }
  .logs td {
    border: 0;
    padding: 4px 0;
    white-space: normal;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px 10px;
  }
  .logs td::before {
    content: attr(data-label);
    flex: none;
    width: 104px;
    color: var(--muted);
    font-size: 12px;
  }
  .logs td small {
    margin-top: 0;
  }
}
</style>
