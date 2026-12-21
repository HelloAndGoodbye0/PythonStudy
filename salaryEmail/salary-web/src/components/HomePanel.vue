<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, req } from '../api'
import type { View } from '../../shared/attendance'
import type { PayrollRun } from '../../shared/salary'
import type { Directory, LogEntry } from '../../shared/types'
import Icon from './Icon.vue'

const emit = defineEmits<{ (e: 'navigate', tab: 'contacts' | 'attendance' | 'payroll' | 'send'): void }>()
const month = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)
const loading = ref(true)
const error = ref('')
const directory = ref<Directory>()
const attendance = ref<View>()
const runs = ref<PayrollRun[]>([])
const logs = ref<LogEntry[]>([])

async function load() {
  loading.value = true
  error.value = ''
  const [d, a, p, l] = await Promise.allSettled([
    api.contacts(),
    req<View>('/api/attendance/' + month),
    api.payrollRuns(month),
    api.logs(),
  ])
  if (d.status === 'fulfilled') directory.value = d.value
  if (a.status === 'fulfilled') attendance.value = a.value
  if (p.status === 'fulfilled') runs.value = p.value.runs
  if (l.status === 'fulfilled') logs.value = l.value.logs
  const failed = [d, a, p, l].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
  if (failed) error.value = failed.reason?.message || '读取本月进度失败，请刷新重试'
  loading.value = false
}
onMounted(load)

const activeContacts = computed(() => directory.value?.contacts.filter((c) => c.active) ?? [])
const missingInfo = computed(() => activeContacts.value.filter((c) => !c.empNo || !c.email).length)
const lockedRun = computed(() =>
  [...runs.value].filter((r) => r.status === 'locked').sort((x, y) => y.version - x.version)[0],
)
const draftRun = computed(() => runs.value.find((r) => r.status === 'draft'))
const monthLogs = computed(() => logs.value.filter((l) => (l.period || '').startsWith(month + '/')))
const sentOk = computed(() => monthLogs.value.filter((l) => l.status === 'success').length)
const sentFailed = computed(() => monthLogs.value.filter((l) => l.status === 'failed').length)
const sentUnknown = computed(() => monthLogs.value.filter((l) => l.status === 'unknown').length)

function runSummary(run: PayrollRun) {
  const cents = run.rows.reduce((sum, row) => sum + Math.round(Number(row.net || 0) * 100), 0)
  const total = (cents / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${run.rows.length} 人 · 实发合计 ¥${total}`
}

const steps = computed(() => {
  const active = activeContacts.value.length
  const p = attendance.value?.period
  const a = attendance.value?.analysis
  const punches = p?.punches.filter((v) => !v.voidReason).length ?? 0

  const staff = missingInfo.value
    ? { status: `待补全 ${missingInfo.value} 人`, cls: 'warn', tone: 'warn' }
    : active
      ? { status: '档案就绪', cls: 'success', tone: 'ok' }
      : { status: '待建档', cls: 'pending', tone: 'todo' }

  let att = { status: '读取中…', cls: 'pending', tone: 'todo' }
  let attDetail = '正在读取本月考勤状态'
  if (attendance.value && p && a) {
    if (p.locked) {
      att = { status: '已锁定', cls: 'success', tone: 'ok' }
      attDetail = `名单 ${p.people.length} 人 · 有效打卡 ${punches} 条 · 已可用于算薪`
    } else if (!p.punches.length) {
      att = { status: '尚未导入', cls: 'pending', tone: 'todo' }
      attDetail = attendance.value.hasRoster
        ? `请导入 ${month} 的打卡记录`
        : '请先在员工管理中建立在职档案'
    } else if (a.pending > 0) {
      att = { status: `待核对 ${a.pending} 项`, cls: 'warn', tone: 'warn' }
      attDetail = `有效打卡 ${punches} 条 · 处理完异常后即可锁定`
    } else {
      att = { status: '待锁定', cls: 'warn', tone: 'warn' }
      attDetail = `有效打卡 ${punches} 条 · 无待核对异常，可确认并锁定`
    }
  }

  let pay = { status: '尚未生成', cls: 'pending', tone: 'todo' }
  let payDetail = '先锁定本月考勤，再按出勤生成工资条'
  if (lockedRun.value) {
    pay = { status: `已锁定 · V${lockedRun.value.version}`, cls: 'success', tone: 'ok' }
    payDetail = `${runSummary(lockedRun.value)} · 可交给工资发送`
  } else if (draftRun.value) {
    pay = { status: `草稿 · V${draftRun.value.version}`, cls: 'warn', tone: 'warn' }
    payDetail = `${runSummary(draftRun.value)} · 核对无误后请锁定`
  } else if (p?.locked) {
    pay = { status: '待生成', cls: 'warn', tone: 'warn' }
    payDetail = '考勤已锁定，可前往薪资管理生成工资条'
  }

  let send = { status: '待准备', cls: 'pending', tone: 'todo' }
  let sendDetail = '生成并锁定工资条后，即可选择工资条发送'
  if (sentOk.value) {
    send = { status: '已发送', cls: 'success', tone: 'ok' }
    sendDetail = `本月成功 ${sentOk.value} 条${sentFailed.value ? ` · 失败 ${sentFailed.value} 条` : ''}${
      sentUnknown.value ? ` · 待核对 ${sentUnknown.value} 条` : ''
    }`
  } else if (sentFailed.value || sentUnknown.value) {
    send = { status: '发送需处理', cls: 'warn', tone: 'warn' }
    sendDetail = `失败 ${sentFailed.value} 条${sentUnknown.value ? ` · 待核对 ${sentUnknown.value} 条` : ''}`
  } else if (lockedRun.value) {
    send = { status: '待发送', cls: 'warn', tone: 'warn' }
    sendDetail = `已锁定工资条 V${lockedRun.value.version} 可发送`
  }

  return [
    {
      title: '员工管理',
      icon: 'users',
      tab: 'contacts' as const,
      action: '管理员工档案',
      detail: active
        ? `在职 ${active} 人 · ${directory.value?.departments.length ?? 0} 个部门${
            missingInfo.value ? `（${missingInfo.value} 人缺少工号或邮箱）` : ''
          }`
        : '还没有在职员工，请先维护员工档案',
      ...staff,
    },
    {
      title: '考勤管理',
      icon: 'clock',
      tab: 'attendance' as const,
      action: '进入考勤管理',
      detail: attDetail,
      ...att,
    },
    {
      title: '薪资管理',
      icon: 'wallet',
      tab: 'payroll' as const,
      action: '进入薪资管理',
      detail: payDetail,
      ...pay,
    },
    {
      title: '工资发送',
      icon: 'send',
      tab: 'send' as const,
      action: '进入工资发送',
      detail: sendDetail,
      ...send,
    },
  ]
})
</script>

<template>
  <section class="home">
    <div class="home-hero">
      <div>
        <span class="eyebrow">本月工作台 · {{ month }}</span>
        <h2>从考勤到工资条发送，一站完成</h2>
        <p>建议按顺序操作：维护员工档案 → 导入并锁定本月考勤 → 生成并锁定工资条 → 选择工资条发送。</p>
      </div>
      <button class="btn sm" :disabled="loading" @click="load">
        <Icon name="refresh" :size="15" />{{ loading ? '加载中…' : '刷新' }}
      </button>
    </div>
    <p v-if="error" class="alerts" role="alert">{{ error }}</p>
    <div class="flow">
      <button
        v-for="(s, i) in steps"
        :key="s.tab"
        type="button"
        class="step-card"
        :class="s.tone"
        @click="emit('navigate', s.tab)"
      >
        <span class="step-top">
          <span class="step-no">{{ i + 1 }}</span>
          <span class="step-icon"><Icon :name="s.icon" :size="22" /></span>
          <b>{{ s.title }}</b>
          <span class="badge" :class="s.cls">{{ s.status }}</span>
        </span>
        <span class="step-detail">{{ s.detail }}</span>
        <span class="step-go">{{ s.action }} →</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.home {
  display: grid;
  gap: 18px;
}
.home-hero {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
  padding: 24px;
  border-radius: var(--radius);
  background: linear-gradient(120deg, #e9f8f4, #f6fbfa 60%, #eef5fb);
  border: 1px solid #d5eae5;
}
.eyebrow {
  color: var(--primary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.4px;
}
.home-hero h2 {
  margin: 6px 0 8px;
  font-size: 21px;
  line-height: 1.4;
}
.home-hero p {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  max-width: 660px;
}
.flow {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.step-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 12px;
  text-align: left;
  padding: 20px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  border-left: 4px solid #cbd8e1;
  background: white;
  color: var(--text);
  font: inherit;
  transition: 0.18s;
  box-shadow: 0 2px 5px #172e4806;
}
.step-card:hover {
  border-color: #9fd7cc;
  border-left-color: var(--primary);
  transform: translateY(-1px);
  box-shadow: 0 6px 18px #00857514;
}
.step-card.ok {
  border-left-color: #16a37b;
}
.step-card.warn {
  border-left-color: #e0a030;
}
.step-top {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.step-no {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--primary);
  color: white;
  font-size: 12px;
  font-weight: 700;
  flex: none;
}
.step-icon {
  display: inline-flex;
  color: var(--primary);
}
.step-top b {
  font-size: 15px;
}
.step-top .badge {
  margin-left: auto;
}
.step-detail {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.7;
  min-height: 2.6em;
}
.step-go {
  font-size: 13px;
  color: var(--primary);
  font-weight: 500;
}
@media (max-width: 760px) {
  .flow {
    grid-template-columns: 1fr;
  }
  .home-hero {
    padding: 18px;
  }
}
</style>
