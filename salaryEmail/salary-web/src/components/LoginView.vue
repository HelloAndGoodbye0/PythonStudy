<script setup lang="ts">
import { ref } from 'vue'
import { api } from '../api'

const emit = defineEmits<{ (e: 'success'): void }>()
const password = ref('')
const error = ref('')
const loading = ref(false)

async function submit() {
  error.value = ''
  loading.value = true
  try {
    const r = await api.login(password.value)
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
      <div class="brand"><img src="/favicon.svg" width="38" alt=""/>薪邮</div>
      <label class="field"><span>工资条系统访问密码</span>
        <input type="password" autocomplete="current-password" placeholder="请输入访问密码" v-model="password" required/>
      </label>
      <div role="alert" v-if="error" style="color:var(--danger)">{{error}}</div>
      <button type="submit" class="btn primary" :disabled="loading||!password">{{loading?'登录中…':'登录'}}</button>
    </form>
  </main>
</template>
