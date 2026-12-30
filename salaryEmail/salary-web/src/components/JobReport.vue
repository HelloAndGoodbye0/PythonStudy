<script setup lang="ts">
import { computed, ref } from 'vue'
import type { JobStatus, JobResultItem } from '../../shared/types'
const props = defineProps<{ job: JobStatus; retryable?: boolean }>()
const emit = defineEmits<{ (e: 'retry', ids: string[]): void }>()
const failedOnly = ref(false)
const completed = computed(() => props.job.state !== 'running')
const failed = computed(() => props.job.results.filter((r) => !r.ok && !r.skipped && !r.unknown))
const rate = computed(() => {
  const j = props.job,
    n = j.success + j.failed + j.unknown
  return n ? ((100 * j.success) / n).toFixed(1) + '%' : '—'
})
function label(r: JobResultItem) {
  return r.skipped
    ? '已跳过'
    : r.unknown
      ? '待核对'
      : r.ok
        ? props.job.simulation
          ? '模拟通过'
          : r.error ? '密送异常' : '已提交'
        : '失败'
}
const time = (n?: number) => (n ? new Date(n).toLocaleString('zh-CN') : '—')
function download() {
  const j = props.job
  const rows = [
    [
      '工资月份 / 类型 / 版本',
      '开始时间',
      '结束时间',
      '共计',
      j.simulation ? '模拟通过' : '已提交',
      '失败',
      '待核对',
      '跳过',
      '未处理',
    ],
    [
      j.period,
      time(j.startedAt),
      time(j.endedAt),
      j.total,
      j.success,
      j.failed,
      j.unknown,
      j.skipped,
      j.total - j.done,
    ],
    ['姓名', '邮箱', '结果', '说明'],
    ...j.results.map((r) => [r.name, r.email, label(r), r.error]),
  ]
  const csv = rows
    .map((row) =>
      row
        .map(
          (v) =>
            '"' +
            String(v ?? '')
              .replace(/^[=+\-@\t\r]/, "'$&")
              .replaceAll('"', '""') +
            '"',
        )
        .join(','),
    )
    .join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }))
  a.download = (j.simulation ? '模拟报告' : '工资条发送报告') + '-' + j.id.slice(0, 8) + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
</script>
<template>
  <div class="report">
    <p v-if="job.simulation" class="alerts">模拟演练 · 仅检查数据与生成邮件，没有连接邮箱或改变发送状态。</p>
    <h3>{{ job.period }} · {{ job.simulation ? '模拟通过率' : '服务器接受率' }} {{ rate }}</h3>
    <div class="progress"><div :style="{ width: (100 * job.done) / job.total + '%' }" /></div>
    <p aria-live="polite">
      已处理 {{ job.done }} / {{ job.total }} · {{ job.simulation ? '模拟通过' : '已提交' }}
      {{ job.success }} · 失败 {{ job.failed }} · 待核对 {{ job.unknown }} · 跳过 {{ job.skipped }}
    </p>
    <p class="mini muted">
      {{ time(job.startedAt) }} → {{ time(job.endedAt) }}
      <span v-if="job.endedAt"> · 用时 {{ ((job.endedAt - job.startedAt) / 1000).toFixed(1) }} 秒</span>
    </p>
    <p v-if="job.error || job.state === 'cancelled'" class="alerts">
      {{ job.error || '任务已停止' }} · 未处理 {{ job.total - job.done }} 人
    </p>
    <p v-if="job.unknown" class="alerts">结果未知的邮件需人工核对，未包含在失败重发中。</p>
    <div class="toolbar" v-if="completed">
      <button class="btn sm" @click="download">导出报告 CSV</button>
      <button v-if="failed.length" class="btn sm" @click="failedOnly = !failedOnly">
        {{ failedOnly ? '查看全部' : '仅看失败' }}
      </button>
      <button
        v-if="failed.length && retryable && !job.simulation"
        class="btn sm primary"
        @click="
          emit(
            'retry',
            failed.map((r) => r.id),
          )
        "
      >
        核对并重发失败人员（{{ failed.length }}）
      </button>
    </div>
    <div class="result-list">
      <div class="row" v-for="r in failedOnly ? failed : job.results" :key="r.id">
        <b>{{ r.name }}</b
        ><span class="muted">{{ r.email }}</span
        ><span class="spacer" />
        <span
          class="badge"
          :class="r.ok ? 'success' : r.skipped ? 'pending' : r.unknown ? 'warn' : 'failed'"
          >{{ label(r) }}</span
        >
        <span v-if="r.error" style="flex-basis: 100%; color: var(--danger)">{{ r.error }}</span>
      </div>
    </div>
  </div>
</template>
<style scoped>
.report h3 {
  margin: 12px 0;
}
.row {
  padding: 8px 0;
}
</style>
