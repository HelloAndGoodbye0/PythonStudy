<script setup lang="ts">
import { computed, ref } from 'vue'
import type { PayrollRun } from '../../shared/salary'

const dialog = ref<HTMLDialogElement>()
const changes = ref<NonNullable<PayrollRun['emailChanges']>>([])
const checked = ref<number[]>([])
const missing = computed(() => changes.value.some(change => !change.after))
let finish: ((confirmed: boolean) => void) | undefined

async function confirmRun(run: PayrollRun) {
  changes.value = run.emailChanges ?? []
  checked.value = []
  if (changes.value.length) {
    const approved = await new Promise<boolean>(resolve => {
      finish = resolve
      dialog.value!.showModal()
    })
    if (!approved) return false
  }
  return confirm(`载入 ${run.month} 第 ${run.version} 版工资条（${run.rows.length} 人）？当前待发送工资条会被替换。载入后需核对并确认发送。`)
}
defineExpose({confirmRun})
</script>

<template>
  <dialog ref="dialog" aria-label="核对收件邮箱" @close="finish?.(dialog?.returnValue==='approved')"
    @cancel="dialog?.close('cancel')">
    <h3>核对收件邮箱</h3>
    <p v-if="missing" class="alerts">存在缺少邮箱的员工，请在员工管理补全后刷新。</p>
    <p v-else>以下 {{changes.length}} 人的邮箱有变化或缺少锁定记录，请逐一确认当前邮箱。</p>
    <div class="addresses">
      <label v-for="(change,i) in changes" :key="change.empNo">
        <input type="checkbox" v-model="checked" :value="i" :disabled="!change.after"/>
        <span><strong>{{change.name}} · {{change.empNo}}</strong>
          <small>锁定时　{{change.before || '未设置'}}</small>
          <b>当前　{{change.after || '未设置'}}</b>
        </span>
      </label>
    </div>
    <footer>
      <button class="btn" @click="dialog?.close('cancel')">取消</button>
      <button class="btn primary" :disabled="missing || checked.length!==changes.length" @click="dialog?.close('approved')">确认当前邮箱（{{checked.length}} / {{changes.length}}）</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog{width:min(520px,94vw);padding:22px;border:none;border-radius:14px;color:inherit}
dialog::backdrop{background:#10233777}
h3{margin:0}
.addresses{max-height:48vh;overflow:auto}
label{display:flex;align-items:center;gap:14px;border-top:1px solid #e1e7ee;padding:12px 0;cursor:pointer;overflow-wrap:anywhere}
input{width:18px;height:18px;flex:none;accent-color:var(--primary)}
small,b{display:block;margin-top:5px}
small{color:#617384}
b{color:#007969}
footer{display:flex;justify-content:flex-end;gap:10px;margin-top:16px}
</style>
