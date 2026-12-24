<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { api } from '../api'
import type { ScheduleState } from '../../shared/types'
import { formatBeijingTime } from '../../shared/beijingTime'

const props = defineProps<{ revision: string; smtpReady: boolean }>()
const emit = defineEmits<{
  (e: 'error', v: string): void
  (e: 'done'): void
  (e:'scheduled',v:string|null):void
}>()

const st = ref<ScheduleState | null>(null)
const saving = ref(false)
const running = ref(false)
const timer = ref<number | null>(null)

const form = ref({ enabled: false, day: '10', hour: 9, minute: 0, skipSent: true, onError: 'abort' })

function apply(s: ScheduleState) {
  form.value = {
    enabled: s.enabled,
    day: String(s.day),
    hour: s.hour,
    minute: s.minute,
    skipSent: s.skipSent,
    onError: s.onError,
  }
}

async function load() {
  try {
    st.value = await api.schedule()
    apply(st.value)
  } catch (e: any) {
    emit('error', e.message)
  }
}

onMounted(load)

function stopTimer() {
  if (timer.value) {
    clearInterval(timer.value)
    timer.value = null
  }
}
onUnmounted(stopTimer)

async function save() {
  if (!props.smtpReady && (form.value.enabled || !st.value?.enabled)) return
  saving.value = true
  try {
    const day = form.value.day === 'last' ? 'last' : Number(form.value.day)
    const r = await api.saveSchedule({
      enabled: form.value.enabled,
      revision: props.revision,
      day,
      hour: Number(form.value.hour),
      minute: Number(form.value.minute),
      skipSent: form.value.skipSent,
      onError: form.value.onError as 'abort' | 'send',
    })
    st.value = r
    emit('scheduled',r.nextRun)
    apply(r)
    if (!r.enabled) {
      tip('预约已关闭')
    } else {
      tip('预约已保存')
    }
  } catch (e: any) {
    tip(e.message, false)
  } finally {
    saving.value = false
  }
}

/** 保存/操作结果提示（绿字成功，红字失败） */
const msg = ref('')
const msgOk = ref(true)
function tip(text: string, ok = true) {
  msgOk.value = ok
  msg.value = text
}

/** 立即按当前配置跑一次（等价于定时任务到点） */
async function runNow() {
  if (!props.smtpReady) return
  if (!confirm('立即发送本批次所有未提交的工资条？现有预约将取消。')) return
  running.value = true
  try {
    const r = await api.runSchedule(props.revision)
    st.value = r
    emit('scheduled',r.nextRun)
    apply(r)
    emit('done')
    tip(r.result || '已触发一次发送', !/取消|失败/.test(r.result ?? ''))
    timer.value = window.setInterval(async () => {
      st.value = await api.schedule()
      if (!st.value.running) stopTimer()
    }, 1500)
  } catch (e: any) {
    emit('error', e.message)
  } finally {
    running.value = false
  }
}

const nextText = computed(() =>
  st.value?.nextRun ? formatBeijingTime(st.value.nextRun) : '—',
)
const lastText = computed(() =>
  st.value?.lastRun ? formatBeijingTime(st.value.lastRun) : '从未执行',
)
</script>

<template>
  <div class="card">
    <header class="card-head">
      <span v-if="st?.enabled" class="badge success">已启用</span>
      <span v-else class="badge pending">未启用</span>
    </header>

    <div class="toolbar">
      <label class="check">
        <input v-model="form.enabled" type="checkbox" :disabled="!smtpReady && !form.enabled" />
        启用预约发送
      </label>
      <span class="mini muted">下一次（北京时间）</span>
      <select v-model="form.day" style="width: 120px">
        <option v-for="d in 31" :key="d" :value="String(d)">{{ d }} 号</option>
        <option value="last">最后一天</option>
      </select>
      <input v-model.number="form.hour" type="number" min="0" max="23" style="width: 68px" />
      <span class="mini muted">时</span>
      <input v-model.number="form.minute" type="number" min="0" max="59" style="width: 68px" />
      <span class="mini muted">分</span>
      <button class="btn sm primary" :disabled="saving || (!smtpReady && (form.enabled || !st?.enabled))" @click="save">保存</button>
      <span class="spacer" />
      <button class="btn sm" :disabled="!smtpReady || running || st?.running" @click="runNow">
        {{ st?.running ? '发送中…' : '立即执行一次' }}
      </button>
    </div>

    <p v-if="msg" class="mini" :class="msgOk ? 'res-ok' : 'res-err'" role="status">{{ msg }}</p>

    <p class="mini muted">
      下次发送 <b>{{ nextText }}</b> · 上次执行 {{ lastText }}（北京时间）
    </p>
    <p v-if="st?.lastResult" class="mini" :class="{ 'res-err': /失败|取消|跳过/.test(st.lastResult) }">
      上次结果：{{ st.lastResult }}
    </p>
    <p class="mini muted">
      预约只执行一次。请保持服务器运行，关闭浏览器页面不影响预约。服务恢复时，超过预约时间 1 小时的任务需人工处理。
    </p>
  </div>
</template>

<style scoped>
.card-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.toolbar {
  margin-bottom: 8px;
}
.res-err {
  color: var(--danger);
}
.res-ok {
  color: var(--success);
}
</style>
