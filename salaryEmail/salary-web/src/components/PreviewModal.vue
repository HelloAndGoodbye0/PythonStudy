<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import MailPreview from './MailPreview.vue'
import { api } from '../api'

const props = defineProps<{ id: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const slip=ref<Awaited<ReturnType<typeof api.render>>>()
const testing=ref(false)
const message=ref('')
async function test(){
  const s=slip.value
  if(!s?.testTo||testing.value||!confirm('这是一封包含 '+s.name+' 真实工资数据的测试邮件。仅发至 '+s.testTo+'，不抄送、不密送。请确认此邮箱仅由授权人员使用。'))return
  testing.value=true
  try{
    await api.testSlip(props.id,s.revision,s.testTo)
    message.value='测试邮件已提交至 '+s.testTo+'，不会改变正式发送状态。'
  }catch(e:any){message.value=e.message}
  finally{testing.value=false}
}
const html = ref('')
const subject = ref('')
const loading = ref(true)

async function load() {
  slip.value=undefined
  message.value=""
  loading.value = true
  try {
    const r = await api.render(props.id)
    slip.value=r
    html.value = r.html
    subject.value = r.subject
  } catch {
    html.value = '<p>加载失败</p>'
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.id, load)
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal wide">
      <header>
        邮件预览<span class="mini muted" style="font-weight: 400"> · {{ subject }}</span>
        <span class="spacer" />
        <button class="btn sm" @click="emit('close')">关闭</button>
      </header>
      <div class="body">
        <div v-if="loading" class="empty">加载中…</div>
        <MailPreview v-else :html="html" title="工资条预览" />
      </div>
      <footer>
        <span class="mini muted" role="status">{{message||(slip?.testTo?'测试仅发至 '+slip.testTo:'请先配置发件邮箱及授权码')}}</span>
        <button class="btn" :disabled="testing||!slip?.testTo" @click="test">{{testing?'提交中…':'发送测试工资条'}}</button>
      </footer>
    </div>
  </div>
</template>
