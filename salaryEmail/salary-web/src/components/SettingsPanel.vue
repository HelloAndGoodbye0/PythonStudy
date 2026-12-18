<script setup lang="ts">
import SlipEditor from './SlipEditor.vue'
import { onMounted, reactive, ref } from 'vue'
import { api } from '../api'
import type { SettingsView } from '../../shared/types'

const emit = defineEmits<{ (e: 'saved'): void; (e: 'error', v: string): void }>()

const defaultStyle=()=>({company:'',color:'#008575',hidden:[] as string[],logo:''})
const form = reactive({
  style:defaultStyle(),
  templates: [] as SettingsView['templates'],
  smtpHost: '',
  smtpPort: 465,
  secure: true,
  allowInsecureTLS: false,
  smtpUser: '',
  smtpPass: '',
  senderName: '',
  subjectTemplate: '',
  footer: '',
  password: '',
  bcc: '',
  retry: 2,
  delayMs: 1000,
  nameColumn: '姓名',
  emailColumn: '邮箱',
  useContacts: true,
  empNoColumn: '工号',
})
/** 与后端 server/src/config.ts 的 MASK 一致：用于回显「已设置」，保存时后端不会把它当新密码 */
const MASK = '••••••••'
const passSet = ref(false)
const passFromEnv = ref(false)
const loading = ref(false)

/** 已设置时框里显示掩码；点进框直接全选，避免把掩码和新授权码拼在一起 */
function selectMask(e: FocusEvent) {
  const el = e.target as HTMLInputElement
  if (el.value === MASK) el.select()
}
const testTo = ref('')
const testing = ref(false)
const testMsg = ref('')

onMounted(async () => {
  const s: SettingsView = await api.settings()
  Object.assign(form, {
    style:s.style,
    templates: s.templates,
    smtpHost: s.smtpHost,
    smtpPort: s.smtpPort,
    secure: s.secure,
    allowInsecureTLS: s.allowInsecureTLS,
    smtpUser: s.smtpUser,
    senderName: s.senderName,
    subjectTemplate: s.subjectTemplate,
    footer: s.footer,
    bcc: s.bcc,
    retry: s.retry,
    delayMs: s.delayMs,
    nameColumn: s.nameColumn,
    emailColumn: s.emailColumn,
    useContacts: s.useContacts,
    empNoColumn: s.empNoColumn,
  })
  passSet.value = s.smtpPassSet
  passFromEnv.value = s.smtpPassFromEnv
  form.smtpPass = s.smtpPassSet ? MASK : ''
  testTo.value = s.smtpUser
})

const templateName = ref('')
function remember() {
  const name = templateName.value.trim()
  if (!name || !form.subjectTemplate.trim()) return emit('error', '请填写模板名称和主题')
  const index = form.templates.findIndex((t) => t.name === name)
  if (index >= 0 && !confirm('覆盖同名模板？')) return
  form.templates.splice(index < 0 ? form.templates.length : index, 1, {
    name,
    style:JSON.parse(JSON.stringify(form.style)),
    subject: form.subjectTemplate,
    footer: form.footer,
  })
  templateName.value = ''
}
async function save() {
  loading.value = true
  try {
    const s = await api.saveSettings({ ...form })
    passSet.value = s.smtpPassSet
    passFromEnv.value = s.smtpPassFromEnv
    form.smtpPass = s.smtpPassSet ? MASK : ''
    form.password = ''
    emit('saved')
  } catch (e: any) {
    emit('error', e.message)
  } finally {
    loading.value = false
  }
}

async function test() {
  testing.value = true
  testMsg.value = ''
  try {
    await api.testMail(testTo.value)
    testMsg.value = `测试邮件已发送至 ${testTo.value}，请查收。`
  } catch (e: any) {
    emit('error', e.message)
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="card">
    <h3>邮件服务设置</h3>
    <div class="grid-2">
      <div class="field">
        <span>SMTP 服务器</span>
        <input v-model="form.smtpHost" type="text" placeholder="smtp.qq.com" />
      </div>
      <div class="field">
        <span>端口</span>
        <input v-model.number="form.smtpPort" type="number" />
      </div>
      <div class="field">
        <span>发件邮箱</span>
        <input v-model="form.smtpUser" type="text" placeholder="hr@company.com" />
      </div>
      <div class="field">
        <span>授权码 / 密码{{ passSet ? '（已设置）' : '' }}</span>
        <input
          v-model="form.smtpPass"
          type="password"
          autocomplete="new-password"
          :placeholder="passSet ? '' : '请填写邮箱授权码'"
          @focus="selectMask"
        />
      </div>
      <div class="field">
        <span>发件人显示名</span>
        <input v-model="form.senderName" type="text" placeholder="人事部" />
      </div>
      <div class="field">
        <span>变更密送或 SMTP 主机、证书设置时输入登录密码</span>
        <input type="password" v-model="form.password" autocomplete="current-password" />
      </div>
      <div class="field">
        <span>密送留档邮箱（多个用逗号分隔，可留空）</span>
        <input v-model="form.bcc" type="text" />
      </div>
      <div class="field">
        <span>每封间隔（毫秒）</span>
        <input v-model.number="form.delayMs" type="number" />
      </div>
      <div class="field">
        <span>失败重试次数</span>
        <input v-model.number="form.retry" type="number" />
      </div>
      <div class="field">
        <span>默认姓名列名</span>
        <input v-model="form.nameColumn" type="text" />
      </div>
      <div class="field">
        <span>默认邮箱列名（留空 = 工资表不含邮箱列）</span>
        <input v-model="form.emailColumn" type="text" placeholder="留空则完全用通讯录" />
      </div>
    </div>

    <p
      v-if="passSet"
      class="mini"
      :style="passFromEnv ? { color: 'var(--danger)' } : undefined"
      :class="passFromEnv ? '' : 'muted'"
    >
      授权码已设置<span v-if="passFromEnv"
        >，但它来自环境变量 <code>SMTP_PASS</code>（优先级最高），在此处修改不会生效 ——
        要改请去掉环境变量后重启服务，再在这里保存</span
      >。输入框里的 •••••••• 只是回显：<b>不动它 = 保留原授权码</b>，要换就直接在框里输入新的。
    </p>

    <div style="margin-top: 12px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center">
      <label class="check"
        ><input v-model="form.secure" type="checkbox" /> 使用 SSL（465 端口选，25/587 取消）</label
      >
      <label class="check"
        ><input v-model="form.allowInsecureTLS" type="checkbox" /> 忽略证书错误（自签名证书时选）</label
      >
    </div>

    <button class="btn primary" style="margin-top:14px" :disabled="loading" @click="save">保存设置</button>
  </div>
  <div class="card" id="template-editor">
    <h3>工资条模板</h3>
    <SlipEditor v-model:style-data="form.style" v-model:subject="form.subjectTemplate" v-model:footer="form.footer"/>
    <div class="toolbar">
      <input placeholder="模板名称" maxlength="60" v-model="templateName" />
      <button class="btn sm" @click="remember">存为模板</button>
      <span class="mini muted">点击保存设置后生效，当前模板将用于工资条预览和发送。</span>
    </div>
    <div v-for="(t, i) in form.templates" :key="i" class="toolbar">
      <b>{{ t.name }}</b
      ><span>{{ t.subject }}</span>
      <button
        class="btn sm"
        @click="form.style = JSON.parse(JSON.stringify(t.style || defaultStyle())); form.subjectTemplate = t.subject; form.footer = t.footer; templateName = t.name"
      >
        应用
      </button>
      <button class="btn sm" @click="form.templates.splice(i, 1)">移除</button>
    </div>
    <div style="margin-top: 16px; display: flex; gap: 10px">
      <button class="btn primary" :disabled="loading" @click="save">保存设置</button>
    </div>
  </div>

  <div class="card">
    <h3>员工邮箱匹配</h3>
    <div class="grid-2">
      <div class="field">
        <span>工资表中的工号列名（同名时用它区分）</span>
        <input v-model="form.empNoColumn" type="text" placeholder="工号" />
      </div>
    </div>
    <div style="margin-top: 12px">
      <label class="check">
        <input v-model="form.useContacts" type="checkbox" />
        导入工资表时用「员工管理」通讯录自动匹配邮箱（关闭则只用表格里的邮箱列）
      </label>
    </div>
    <p class="mini muted" style="margin-top: 8px">
      有工号时核对工号和姓名，缺少工号时仅匹配唯一同名员工。停用、工号冲突或邮箱与通讯录不符时，请先修正源表。
    </p>
    <div style="margin-top: 12px">
      <button class="btn primary" :disabled="loading" @click="save">保存设置</button>
    </div>
  </div>

  <div class="card">
    <h3>发送测试邮件</h3>
    <div class="toolbar">
      <input v-model="testTo" type="text" placeholder="接收测试邮件的邮箱" style="width: 260px" />
      <button class="btn" :disabled="testing || !testTo" @click="test">
        {{ testing ? '发送中…' : '发送测试邮件' }}
      </button>
    </div>
    <p class="mini muted">会先校验 SMTP 连接，再发送一封简单邮件，用于确认配置正确。</p>
    <p v-if="testMsg" class="mini" style="color: var(--success)">{{ testMsg }}</p>
  </div>
</template>
