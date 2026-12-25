<script setup lang="ts">
import { minPasswordLength, maxPasswordLength, passwordHint } from '../../shared/employeePassword'
import { nextTick, onMounted, ref } from 'vue'
import { api } from '../api'

const emit = defineEmits<{ close: []; saved: [] }>()
const dialog = ref<HTMLDialogElement>()
const current = ref('')
const password = ref('')
const confirmation = ref('')
const busy = ref(false)
const error = ref('')

onMounted(() => dialog.value?.showModal())

async function submit() {
  if (busy.value) return
  if (password.value !== confirmation.value) {
    error.value = '两次输入的新密码不一致'
    await nextTick()
    dialog.value?.querySelector<HTMLInputElement>('#confirm-password')?.focus()
    return
  }
  busy.value = true
  error.value = ''
  try {
    await api.changePassword(current.value, password.value)
    emit('saved')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

function close() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="password-dialog" aria-labelledby="change-password-title" @cancel.prevent="close">
    <form @submit.prevent="submit" @input="error=''">
      <h2 id="change-password-title">修改登录密码</h2>
      <div class="fields">
        <label class="field">当前密码
          <input v-model="current" type="password" autocomplete="current-password" required :maxlength="maxPasswordLength" autofocus />
        </label>
        <label class="field">新密码
          <input v-model="password" type="password" autocomplete="new-password" required :minlength="minPasswordLength" :maxlength="maxPasswordLength"
            :placeholder="passwordHint" />
        </label>
        <label class="field">确认新密码
          <input id="confirm-password" v-model="confirmation" type="password" autocomplete="new-password" required :minlength="minPasswordLength" :maxlength="maxPasswordLength" />
        </label>
      </div>
      <p v-if="error" class="alerts" role="alert">{{error}}</p>
      <footer class="toolbar">
        <button type="button" class="btn" :disabled="busy" @click="close">取消</button>
        <button type="submit" class="btn primary" :disabled="busy">{{busy?'正在保存…':'保存新密码'}}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.password-dialog{width:min(430px,calc(100vw - 32px));max-height:calc(100dvh - 32px);padding:0;border:1px solid var(--border);border-radius:14px;color:inherit}
.password-dialog::backdrop{background:#15273575}
form{padding:24px}
h2{font-size:20px;margin:0 0 18px}
.fields{display:grid;gap:12px}
footer{justify-content:flex-end;margin-top:18px}
@media(max-width:400px){form{padding:18px}}
</style>
