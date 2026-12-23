<script setup lang="ts">
import { ref } from 'vue'
import { api } from '../api'

const emit = defineEmits<{ (e: 'success'): void }>()
const password = ref('')
const employee = ref(false)
const username = ref('')
const error = ref('')
const loading = ref(false)

async function submit() {
  error.value = ''
  loading.value = true
  try {
    const r = await api.login(password.value,employee.value ? username.value.trim() : '')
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
      <div class="brand"><img src="/favicon.svg" width="38" alt=""/>薪勤</div>
      <div class="tabs" role="group" aria-label="登录方式">
        <button type="button" :aria-pressed="!employee" @click="employee=false;password='';error=''">管理端登录</button>
        <button type="button" :aria-pressed="employee" @click="employee=true;password='';error=''">员工登录</button>
      </div>
      <label v-if="employee" class="field"><span>登录账号</span><input v-model.trim="username" autocomplete="username" required maxlength="40"/></label>
      <label class="field"><span>{{employee?'员工密码':'系统访问密码'}}</span>
        <input type="password" autocomplete="current-password" placeholder="请输入访问密码" v-model="password" required/>
      </label>
      <div role="alert" v-if="error" style="color:var(--danger)">{{error}}</div>
      <button type="submit" class="btn primary" :disabled="loading||!password||(employee&&!username)">{{loading?'登录中…':'登录'}}</button>
    </form>
  </main>
</template>
