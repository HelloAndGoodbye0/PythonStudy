<script setup lang="ts">
import RecipientReview from './RecipientReview.vue'
import { onMounted, ref } from 'vue'
import { api } from '../api'
import type { PayrollRun } from '../../shared/salary'
import Icon from './Icon.vue'

const props=defineProps<{month:string; target?:string}>()
const emit = defineEmits<{
  loaded: [run: { month: string; version: number; count: number }]
  navigate: [run?: PayrollRun]
  error: [string]
}>()
const runs = ref<PayrollRun[]>([])
const loading = ref(true)
const recipientReview = ref<InstanceType<typeof RecipientReview>>()
const busy = ref(false)
const usingId = ref('')

function totalMoney(run: PayrollRun) {
  const cents = run.rows.reduce((n, row) => n + Math.round(Number(row.net) * 100), 0)
  return (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

async function load() {
  loading.value = true
  try {
    runs.value = (await api.payrollRuns()).runs.sort((a,b)=>
      Number(b.id===props.target)-Number(a.id===props.target)||
      Number(b.month===props.month)-Number(a.month===props.month)||b.month.localeCompare(a.month)||b.version-a.version)
  } catch (e: any) {
    emit('error', e.message)
  } finally {
    loading.value = false
  }
}

async function pick(run: PayrollRun) {
  if (run.status !== 'locked' || busy.value) return
  busy.value = true
  usingId.value = run.id
  try {
    if (!await recipientReview.value?.confirmRun(run)) return
    const res = await api.usePayroll(run.id, run.emailChanges)
    emit('loaded', { month: res.month, version: res.version, count: res.count })
  } catch (e: any) {
    if (e.status===409) await load()
    emit('error', e.message)
  } finally {
    busy.value = false
    usingId.value = ''
  }
}

onMounted(load)
</script>

<template>
  <section class="card picker">
    <RecipientReview ref="recipientReview" />
    <div class="panel-head">
      <div>
        <h3>选择已生成的工资条</h3>
        <small>工资条由薪资核算生成并锁定，已锁定的工资条才能载入发送。</small>
      </div>
      <span class="spacer" />
      <button class="btn sm" :disabled="loading || busy" @click="load"><Icon name="refresh" :size="15" />刷新</button>
      <button class="btn primary" @click="emit('navigate')">去薪资核算 →</button>
    </div>

    <div v-if="loading" class="empty">正在读取工资条…</div>
    <div v-else-if="!runs.length" class="empty">
      <span>还没有生成过工资条。</span>
      <button class="btn primary" @click="emit('navigate')">去薪资核算生成工资条</button>
    </div>
    <template v-else>
      <div v-if="!runs.some((r) => r.status === 'locked')" class="alerts">
        当前没有已锁定的工资条；草稿需先在薪资核算锁定后才能发送。
      </div>
      <div class="table-wrap">
        <table class="grid">
          <thead><tr><th>工资月份</th><th>版本</th><th>状态</th><th>人数</th><th>实发合计</th><th>来源出勤</th><th>时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in runs" :key="r.id" :class="{ recommended: r.id === target }">
              <td data-label="工资月份"><b>{{ r.month }}</b> <span v-if="r.month===month" class="badge success">当前月份</span></td>
              <td data-label="版本">V{{ r.version }} <span v-if="r.id===target" class="badge success">工作台所选</span></td>
              <td data-label="状态">
                <span class="badge" :class="r.status === 'locked' ? 'success' : 'pending'">{{ r.status === 'locked' ? '已锁定' : '草稿' }}</span>
              </td>
              <td data-label="人数">{{ r.rows.length }} 人</td>
              <td class="money" data-label="实发合计">{{ totalMoney(r) }}</td>
              <td data-label="来源出勤">V{{ r.source.version }}</td>
              <td data-label="时间">{{ new Date(r.lockedAt || r.updatedAt).toLocaleString('zh-CN') }}</td>
              <td class="actions">
                <span v-if="r.blocked">{{r.blocked}}</span>
                <button v-else-if="r.status === 'locked'" class="btn primary sm" :disabled="busy" @click="pick(r)">
                  {{ usingId === r.id ? '载入中…' : '载入待发送' }}
                </button>
                <button v-else class="text-btn" :disabled="busy" @click="emit('navigate', r)">去锁定</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="mini muted tip">选定后会把该期工资条载入「工资条」，替换当前待发送工资条，再核对并发送邮件。</p>
    </template>
  </section>
</template>

<style scoped>
.picker .panel-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:16px}
.picker .panel-head h3{margin:0;font-size:17px}
.picker .panel-head small{display:block;color:var(--muted);margin-top:4px}
.picker .panel-head>div{flex:1;min-width:200px}
.picker .alerts{margin:0 0 12px}
.picker .table-wrap{border:1px solid var(--border);border-radius:12px;max-height:none}
.picker td.money{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.picker td.actions{text-align:right}
.picker .tip{margin:14px 0 0}
.picker .recommended td{background:#effaf6}
.picker .empty{gap:12px}
@media(max-width:850px){
  .picker .table-wrap{border:0}
  .picker table,.picker tbody{display:block}
  .picker thead{display:none}
  .picker tr{display:block;border:1px solid var(--border);padding:12px 14px;border-radius:12px;margin-bottom:12px}
  .picker .grid td{display:flex;align-items:baseline;gap:12px;padding:6px 0;border-bottom:1px dashed #e6edf2;white-space:normal;text-align:left}
  .picker .grid td:last-child{border-bottom:0}
  .picker .grid td[data-label]::before{content:attr(data-label);flex:none;width:84px;color:var(--muted);font-size:12px}
  .picker .grid td.actions{justify-content:flex-end;padding-top:8px}
}
</style>
