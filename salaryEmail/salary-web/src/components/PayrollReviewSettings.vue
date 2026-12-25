<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { req } from '../api'

const endpoint = '/api/payroll/review-setting'
const enabled = ref<boolean>()
const busy = ref(false)
const error = ref('')
const message = ref('')

async function load() {
  busy.value = true
  error.value = ''
  try {
    enabled.value = (await req<{enabled:boolean}>(endpoint)).enabled
  } catch (e:any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

async function toggle() {
  if (enabled.value === undefined || busy.value) return
  const next = !enabled.value
  if (!confirm(next
    ? '开启后，参与制单的人不能自己锁定工资条。未经他人复核的旧锁定版需要生成新版并复核后才能发送。确定开启？'
    : '关闭后，制单人可以自行锁定工资条。确定关闭？')) return
  busy.value = true
  error.value = message.value = ''
  try {
    await req(endpoint,{method:'POST',body:JSON.stringify({enabled:next})})
    enabled.value = next
    message.value = '复核规则已保存'
  } catch (e:any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
onMounted(load)
</script>

<template>
  <section class="card review-settings">
    <h3>工资条复核规则</h3>
    <div class="rule">
      <div>
        <strong id="review-label">工资条必须由他人复核</strong>
        <p id="review-help">开启后，参与制单的人不能自行锁定工资条。另一名财务人员或管理员核对金额后，才能复核并锁定。</p>
      </div>
      <button v-if="enabled!==undefined" role="switch" :aria-checked="enabled" aria-labelledby="review-label" aria-describedby="review-help"
        :disabled="busy" @click="toggle"><i />{{enabled?'已开启':'已关闭'}}</button>
      <button v-else-if="error" class="btn sm" @click="load">重试</button>
      <small v-else>加载中…</small>
    </div>
    <p class="muted">生成、重算、调整金额，以及维护当期生效的薪资档案或公司扣款，都算参与制单。两人需使用不同账号。</p>
    <p v-if="error" class="alerts" role="alert">{{error}}</p>
    <p v-if="message" role="status">{{message}}</p>
  </section>
</template>

<style scoped>
h3{margin:0 0 20px}
.rule{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 0;border-block:1px solid var(--border)}
p{font-size:13px;line-height:1.7;margin:8px 0 0}
.rule p,.muted{color:var(--muted)}
button[role=switch]{display:flex;align-items:center;gap:8px;flex:none;background:transparent;border:0;cursor:pointer;color:inherit;padding:8px}
i{width:40px;height:22px;border-radius:12px;background:#76859a;padding:3px;box-sizing:border-box}
i::after{content:'';display:block;width:16px;height:16px;background:white;border-radius:50%}
[aria-checked=true] i{background:#087e73}
[aria-checked=true] i::after{transform:translateX(18px)}
[role=status]{color:#087e73}
@media(max-width:560px){.rule{flex-direction:column;align-items:flex-start}}
</style>
