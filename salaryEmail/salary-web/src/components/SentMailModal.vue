<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api } from '../api'
import type { SentMail } from '../../shared/types'
import MailPreview from './MailPreview.vue'

const props = defineProps<{ logId: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const mail = ref<SentMail | null>(null)
const loading = ref(true)
const error = ref('')
const view = ref<'html' | 'data' | 'text'>('html')

const time = computed(() => (mail.value?.sentAt ? new Date(mail.value.sentAt).toLocaleString('zh-CN') : '—'))

async function load() {
  loading.value = true
  error.value = ''
  try {
    mail.value = (await api.sentMail(props.logId)).mail
  } catch (e: any) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}
onMounted(load)
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal wide sent-mail">
      <header>
        已发送邮件内容
        <span v-if="mail" class="mini muted" style="font-weight: 400">· {{ mail.subject }}</span>
        <span class="spacer" />
        <button class="btn sm" @click="emit('close')">关闭</button>
      </header>
      <div class="body">
        <div v-if="loading" class="empty">加载中…</div>
        <div v-else-if="error" class="alerts" role="alert">{{ error }}</div>
        <template v-else-if="mail">
          <dl class="meta">
            <div><dt>收件人</dt><dd>{{ mail.to }}</dd></div>
            <div><dt>发件人</dt><dd>{{ mail.from }}</dd></div>
            <div><dt>密送</dt><dd>{{ mail.bcc?.length ? mail.bcc.join('，') : '无' }}</dd></div>
            <div><dt>工资期</dt><dd>{{ mail.month }} · {{ mail.type }} · V{{ mail.version }}</dd></div>
            <div><dt>工作表</dt><dd>{{ mail.sheet }}</dd></div>
            <div><dt>发送时间</dt><dd>{{ time }}</dd></div>
          </dl>
          <div class="tabs" role="tablist" aria-label="已发送内容视图">
            <button type="button" role="tab" :aria-pressed="view === 'html'" @click="view = 'html'">邮件预览</button>
            <button type="button" role="tab" :aria-pressed="view === 'data'" @click="view = 'data'">工资数据（{{ mail.items.length }} 项）</button>
            <button type="button" role="tab" :aria-pressed="view === 'text'" @click="view = 'text'">纯文本</button>
          </div>
          <MailPreview v-if="view === 'html'" :html="mail.html" title="已发送邮件预览" />
          <div v-else-if="view === 'data'" class="table-wrap">
            <table class="grid">
              <thead><tr><th>项目</th><th>发送值</th></tr></thead>
              <tbody>
                <tr v-for="(item, i) in mail.items" :key="i" :class="{ bold: item.bold }">
                  <td>{{ item.key }}</td>
                  <td>{{ item.value || '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <pre v-else class="plain">{{ mail.text }}</pre>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sent-mail .body { display: flex; flex-direction: column; gap: 14px; }
.meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px 18px; margin: 0; }
.meta div { display: flex; gap: 8px; font-size: 13px; min-width: 0; }
.meta dt { color: var(--muted); flex: none; width: 60px; }
.meta dd { margin: 0; overflow-wrap: anywhere; }
.tabs { display: flex; gap: 18px; border-bottom: 1px solid var(--border); }
.tabs button { padding: 8px 0; border: 0; border-bottom: 3px solid transparent; background: none; color: #58677b; font: inherit; font-size: 13px; cursor: pointer; }
.tabs button[aria-pressed='true'] { color: var(--primary); border-color: currentColor; font-weight: 600; }
.table-wrap { border: 1px solid var(--border); border-radius: 10px; max-height: 50vh; }
td { white-space: normal; overflow-wrap: anywhere; }
tr.bold td { font-weight: 600; }
.plain { margin: 0; padding: 14px; border: 1px solid var(--border); border-radius: 10px; background: #f8fafc; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 50vh; overflow: auto; }
</style>
