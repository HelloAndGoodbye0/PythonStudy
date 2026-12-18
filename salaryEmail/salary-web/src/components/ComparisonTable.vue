<script setup lang="ts">
import { computed, ref } from 'vue'
import type { CheckReport, Comparison } from '../../shared/types'
const props = defineProps<{ report: CheckReport; masked: boolean }>()
const keyword = ref('')
const filter = ref('')
const all = computed(() => props.report.changes ?? [])
const flags = computed(() => [...new Set(all.value.flatMap((e) => e.flags))])
const rows = computed(() =>
  all.value.filter(
    (e) =>
      (!filter.value || (filter.value === 'any' ? e.flags.length : e.flags.includes(filter.value))) &&
      [e.empNo, e.name, e.email, e.oldEmail]
        .join(' ')
        .toLowerCase()
        .includes(keyword.value.trim().toLowerCase()),
  ),
)
function delta(e: Comparison) {
  if (e.previous === null || e.amount === null) return null
  return Math.round((e.amount - e.previous) * 100) / 100
}
function money(n: number | null) {
  return n === null
    ? '—'
    : props.masked
      ? '••••••'
      : n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function percent(e: Comparison) {
  const d = delta(e)
  return d === null || !e.previous
    ? '—'
    : props.masked
      ? '••••'
      : ((100 * d) / Math.abs(e.previous)).toFixed(1) + '%'
}
</script>
<template>
  <details class="comparison">
    <summary>
      工资对比 · {{ report.compare?.prevMonth || '暂无上期' }} → {{ report.stats.month }}　{{
        all.filter((e) => e.flags.length).length
      }}
      人需留意
    </summary>
    <p class="mini muted">
      {{
        report.compare
          ? '对比最近一个已确认的同类型历史月份。上期为零时不计算变化比例。'
          : '没有更早的同类已确认工资表，暂时仅显示本期数据。'
      }}
    </p>
    <div class="toolbar">
      <input type="text" v-model="keyword" placeholder="搜索工号、姓名、邮箱" />
      <select v-model="filter" aria-label="变动筛选">
        <option value="">全部人员</option>
        <option value="any">仅看异常和变动</option>
        <option v-for="f in flags" :key="f">{{ f }}</option>
      </select>
      <span class="mini muted">{{ rows.length }} 人</span>
    </div>
    <div class="table-wrap">
      <table class="grid">
        <thead>
          <tr>
            <th>员工 / 工号</th>
            <th>上期实发</th>
            <th>本期实发</th>
            <th>变化金额</th>
            <th>变化比例</th>
            <th>需留意</th>
            <th>收件邮箱</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(e, i) in rows" :key="i">
            <td>{{ e.name }} · {{ e.empNo || '无工号' }}</td>
            <td>{{ money(e.previous) }}</td>
            <td>{{ money(e.amount) }}</td>
            <td>{{ money(delta(e)) }}</td>
            <td>{{ percent(e) }}</td>
            <td>
              <span v-for="f in e.flags" :key="f" class="badge warn">{{ f }}</span>
            </td>
            <td>
              <div v-if="e.oldEmail && e.oldEmail !== e.email" class="mini muted">上期 {{ e.oldEmail }}</div>
              {{ e.email || '—' }}
            </td>
          </tr>
        </tbody>
      </table>
      <div class="empty" v-if="!rows.length">没有符合条件的人员</div>
    </div>
  </details>
</template>
<style scoped>
.comparison {
  margin-top: 14px;
}
.comparison summary {
  color: var(--primary);
  font-weight: 600;
}
.badge {
  margin-right: 4px;
}
</style>
