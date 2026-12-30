<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import JobReport from './JobReport.vue'
import { api, type Batch } from '../api'
import type { CheckReport, EmployeeSummary, JobStatus } from '../../shared/types'

const props = defineProps<{
  batch: Batch
  bcc: string
  canConfigure:boolean
  smtpReady: boolean
  ids: string[]
  employees: EmployeeSummary[]
}>()
const emit = defineEmits<{
  (e: 'fix'): void
  (e: 'close'): void
  (e: 'done'): void
  (e: 'settings'): void
  (e: 'refresh'): void
  (e: 'retry', ids: string[], batchId?: string): void
  (e: 'stage', step: number): void
  (e: 'error', v: string): void
}>()

const force = ref(false)
const started = ref(false)
const job = ref<JobStatus | null>(null)

let timer: number | undefined
const report = ref<CheckReport | null>(null)
const submitting = ref(false)
const failure = ref('')
const recipients = computed(() => props.employees.filter((e) => props.ids.includes(e.id)))
const sentCount = computed(() => recipients.value.filter((e) => e.lastStatus === 'success').length)
const outgoing = computed(() => recipients.value.filter((e) => force.value || e.lastStatus !== 'success'))
const unresolved = computed(() =>
  outgoing.value.some((e) => e.lastStatus === 'unknown' || e.lastStatus === 'sending'),
)
const total = computed(() => {
  let cents = 0
  for (const e of outgoing.value) {
    const value = e.total.replace(/[,\s¥￥]/g, '')
    if (!value || !Number.isFinite(Number(value))) return '待核对'
    cents += Math.round(Number(value) * 100)
  }
  return (cents / 100).toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' })
})
const ready = computed(
  () =>
    report.value?.ok && !unresolved.value && outgoing.value.length > 0 && !submitting.value && !failure.value,
)
const canStart = computed(() => ready.value && props.smtpReady)
onMounted(async () => {
  try {
    report.value = await api.check()
  } catch {
    failure.value = '检查失败，请返回后重试。'
  }
})
onUnmounted(() => window.clearTimeout(timer))
async function start(simulate = false) {
  if (!(simulate ? ready.value : canStart.value)) return
  submitting.value = true
  try {
    let revision = props.batch.revision
    if (!simulate && !props.batch.approved) {
      const approved = await api.batch({ revision, approve: true })
      revision = approved.revision
    }
    const { jobId } = await (simulate ? api.simulate : api.send)(props.ids, force.value, revision)
    emit('stage', 5)
    started.value = true
    await poll(jobId)
  } catch (e: any) {
    failure.value = e.message + '。如已提交请求，请先查看发送日志再重试。'
    emit('refresh')
  } finally {
    submitting.value = false
  }
}
async function poll(id: string) {
  try {
    job.value = await api.job(id)
    if (job.value.state === 'running') timer = window.setTimeout(() => poll(id), 700)
    else if (!job.value.simulation) emit('refresh')
  } catch {
    failure.value = '进度查询中断，请到发送日志核实结果，勿重复提交。'
  }
}
function backFromSimulation() {
  started.value = false
  job.value = null
  emit('stage', 4)
}
async function cancel() {
  if (job.value)
    try {
      await api.cancelJob(job.value.id)
    } catch (e: any) {
      emit('error', e.message)
    }
}
</script>
<template>
  <div class="send-stage">
    <section class="card" role="region" aria-labelledby="review-title">
      <h3 id="review-title">
        {{
          !started
            ? '第 2 步 · 确认发送'
            : failure
              ? '进度查询中断'
              : job?.state === 'done'
                ? '第 3 步 · ' + (job.simulation ? '模拟报告' : '发送结果')
                : job?.state === 'cancelled'
                  ? '发送已中止'
                  : '正在发送…'
        }}
      </h3>
      <div class="body">
        <p v-if="failure" class="alerts" role="alert">{{ failure }}</p>
        <template v-if="!started">
          <div class="summary-box">
            <div>{{ batch.month }} · {{ batch.type }} · 第 {{ batch.version }} 版</div>
            <strong>本次发送 {{ outgoing.length }} 人 · 实发合计 {{ total }}</strong>
            <div v-if="bcc">每封邮件还将密送给 {{ bcc }}</div>
          </div>
          <p class="mini muted">请逐行核对姓名、邮箱和实发金额。每人只收到自己的工资条。首次使用建议先模拟，再返回本页点击「正式发送」。</p>
          <div class="result-list">
            <div v-for="t in recipients" :key="t.id" class="row">
              <b>{{ t.name }}</b
              ><span class="muted">{{ t.email || '缺少邮箱' }}</span> <span class="spacer" /><span>{{ t.total }}</span>
              <span v-if="t.lastStatus === 'success'" class="badge warn">{{
                force ? '重复发送' : '将跳过'
              }}</span>
            </div>
          </div>
          <div v-if="sentCount" class="alerts">
            {{ sentCount }} 人已提交，默认跳过。
            <label class="check"
              ><input
                type="checkbox"
                v-model="force"
                :disabled="submitting"
              />我确认要重复发送给这些员工</label
            >
          </div>
          <p v-if="!smtpReady" class="alerts">尚未配置发件邮箱及授权码，{{canConfigure?'请先到邮件设置中填写':'请联系管理员配置'}}。</p>
          <p v-if="unresolved" class="alerts">所选人员中有发送中或结果未知的记录，请返回核实后再发送。</p>
          <p v-if="!report && !failure">正在检查整张工资条…</p>
          <div v-if="report?.issues.length" class="alerts">
            <b>{{ report.ok ? '请留意以下提醒' : '整张工资条需通过检查，请先返回处理以下问题' }}</b>
            <ul>
              <li v-for="(issue, i) in report.issues" :key="i" :class="{ blocking: issue.level === 'error' }">
                {{ issue.text }}
              </li>
            </ul>
          </div>
        </template>
        <template v-else-if="job">
          <div class="guide-line" role="status">
            <b v-if="failure">进度更新失败，请返回「工资条」核实记录，避免重复发送。</b>
            <b v-else-if="job.state==='running'">正在处理，请留在本页等待结果。</b>
            <b v-else-if="job.simulation">{{job.failed||job.error||job.done!==job.total?'模拟未全部通过，请查看下方明细并返回修正。':'模拟完成，尚未发邮件。请点击「返回确认页」，核对后再点「正式发送」。'}}</b>
            <b v-else-if="job.unknown">请返回「工资条」，对照发件箱或服务器记录核实未知结果，再决定是否重发。</b>
            <b v-else-if="job.failed">请查看失败原因，修正后点击「核对并重发失败人员」。</b>
            <b v-else-if="job.error||job.done!==job.total||job.skipped">请核对下方明细，返回「工资条」选择仍需发送的员工。</b>
            <b v-else-if="job.results.some(r => r.ok && r.error)">主收件人已提交，请查看下方密送异常明细。</b>
            <b v-else>发件服务器已接受本次邮件。可以保存报告或返回「工资条」，无需再次发送。</b>
          </div>
          <JobReport :job="job" retryable @retry="emit('retry', $event, job?.batchId)" />
        </template>
        <p v-else>{{ failure ? "请返回「工资条」核实任务状态，避免重复发送。" : "正在获取任务进度…" }}</p>
      </div>
      <footer>
        <template v-if="!started">
          <button class="btn" :disabled="submitting" @click="emit('close')">← 返回选择员工</button>
          <button v-if="unresolved||failure||report?.ok===false" class="btn" :disabled="submitting" @click="emit('fix')">返回检查数据</button>
          <span class="spacer" />
          <button class="btn" :disabled="!ready" @click="start(true)">模拟发送（不发邮件）</button>
          <button v-if="!smtpReady&&canConfigure" class="btn primary" @click="emit('settings')">去设置邮箱</button>
          <button v-else-if="smtpReady" class="btn primary" :disabled="!canStart" @click="start(false)">
            {{ submitting ? '正在准备…' : '正式发送给 ' + outgoing.length + ' 人' }}
          </button>
        </template>
        <button v-else-if="!failure && job?.state === 'running'" class="btn danger" @click="cancel">
          中止发送
        </button>
        <button
          v-else-if="job?.simulation"
          class="btn primary"
          @click="backFromSimulation"
        >
          返回确认页
        </button>
        <button v-else class="btn primary" :disabled="!job && !failure" @click="emit('done')">
          完成，返回「工资条」
        </button>
      </footer>
    </section>
  </div>
</template>
<style scoped>
footer {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  justify-content: flex-end;
}
.summary-box {
  background: #edf9f6;
  padding: 14px 18px;
  border-radius: 10px;
  color: #165d53;
  overflow-wrap: anywhere;
}
.summary-box strong {
  font-size: 18px;
}
.blocking {
  color: var(--danger);
}
.row {
  padding: 9px 0;
}
</style>
