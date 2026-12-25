<script setup lang="ts">
import { ref } from 'vue'
import { api } from '../api'

const emit = defineEmits<{ (e: 'success'): void }>()
const password = ref('')
const username = ref('')
const error = ref('')
const loading = ref(false)

async function submit() {
  if (loading.value || !username.value.trim() || !password.value) return
  error.value = ''
  loading.value = true
  try {
    const r = await api.login(username.value.trim(), password.value)
    if (r.ok) emit('success')
    else error.value = r.error || '登录失败'
  } catch (e: any) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="modal-mask login">
    <form class="modal" style="max-width:380px" @submit.prevent="submit">
      <div class="brand"><img src="/favicon.svg" width="38" alt=""/>企务通</div>
      <label class="field"><span>登录账号</span>
        <input v-model.trim="username" autocomplete="username" autocapitalize="none" spellcheck="false"
          placeholder="请输入登录账号" required maxlength="49" :disabled="loading"/>
      </label>
      <label class="field"><span>密码</span>
        <input v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" required :disabled="loading"/>
      </label>
      <div role="alert" v-if="error" style="color:var(--danger)">{{error}}</div>
      <button type="submit" class="btn primary" :disabled="loading || !password || !username">{{loading?'登录中…':'登录'}}</button>
    </form>
  </main>
</template>
