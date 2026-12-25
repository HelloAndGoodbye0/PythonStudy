<script setup lang="ts">
import { minPasswordLength, maxPasswordLength, passwordHint, validEmployeePassword } from '../../shared/employeePassword'
import { computed, nextTick, onMounted, onBeforeUnmount, ref } from 'vue'
import type { Contact, Directory } from '../../shared/types'
import { req } from '../api'
import Icon from './Icon.vue'

const person = defineModel<Contact>({required:true})
const props = defineProps<{ canPay?:boolean; canManageLogin?:boolean; directory:Directory; busy:boolean; error:string }>()
const emit = defineEmits<{save:[continuePay:boolean, initialPassword?:string]; cancel:[]; 'clear-error':[]}>()
type LoginSettings = { enabled: boolean; username: string; defaultUsername: string; available: boolean; signInAlias?: string }
const login = ref<LoginSettings>()
const accessLabels = { employee:'普通员工', hr:'人事', finance:'财务' }
const departmentAccess = computed(() => props.directory.departmentDefaults?.[person.value.department] ?? 'employee')
const loginPassword = ref('')
const loginBusy = ref(false)
const loginError = ref('')
const loginNotice = ref('')
const accountUrl = '/api/contacts/' + encodeURIComponent(person.value.id) + '/login'
async function loadAccount() {
  login.value = await req<LoginSettings>(accountUrl)
}
async function disableAccount() {
  if (!login.value?.enabled || loginBusy.value || props.busy ||
    !confirm('停用后，该员工将退出个人账号。确定停用吗？')) return
  loginBusy.value = true
  loginError.value = loginNotice.value = ''
  try {
    await req(accountUrl, { method: 'POST', body: JSON.stringify({ disable: true }) })
    loginPassword.value = ''
    await loadAccount()
    loginNotice.value = '登录账号已停用'
  } catch (e) {
    loginError.value = (e as Error).message
  } finally {
    loginBusy.value = false
  }
}
const modal = ref<HTMLDialogElement>()
const form = ref<HTMLFormElement>()
const initial = JSON.stringify(person.value)
const changed = computed(()=>initial !== JSON.stringify(person.value))
const original = props.directory.contacts.find(c=>c.id===person.value.id)
const recipientsChanged = computed(()=>original && (original.email!==person.value.email ||
  original.empNo!==person.value.empNo || original.name!==person.value.name))
const touched = ref(new Set<string>())
const submitted = ref(false)
const errors = computed(()=>{
  const p=person.value
  const other=props.directory.contacts.filter(c=>c.id!==p.id)
  const result:Record<string,string>={}
  if(!p.empNo) result.empNo='请填写工号'
  else if(other.some(c=>c.empNo.toLowerCase()===p.empNo.toLowerCase())) result.empNo='工号已存在，请核对'
  if (!original || (props.canManageLogin && p.active && loginPassword.value)) {
    if (!loginPassword.value) result.initialPassword = '请设置员工的登录密码'
    else if (!validEmployeePassword(loginPassword.value)) result.initialPassword = '登录密码须为 ' + passwordHint
    else if (p.empNo.toLowerCase() === 'admin' && (!login.value?.enabled || original?.empNo.toLowerCase() !== 'admin')) result.empNo = 'admin 是管理员账号，请使用其他工号开通登录'
  }
  if(!p.name) result.name='请填写员工姓名'
  if(!props.directory.departments.includes(p.department)) result.department='请选择所属部门'
  if(p.phone && !/^\+?\d[\d -]{5,26}\d$/.test(p.phone)) result.phone='请检查手机号格式'
  if(p.hireDate && p.leaveDate && p.leaveDate < p.hireDate) result.leaveDate='离职日期不能早于入职日期'
  if(p.active && !p.email) result.email='在职员工需要填写工资接收邮箱'
  else if(p.email && !/^[^\s@,;<>:"\\()\[\]，；]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(p.email)) result.email='请填写有效的邮箱地址'
  else if(p.active && /\.invalid$/i.test(p.email)) result.email='启用前请替换模拟邮箱'
  else if(p.email && other.some(c=>c.email.toLowerCase()===p.email.toLowerCase())) result.email='这个邮箱已被其他员工使用'
  return result
})
function issue(key:string){
  return (submitted.value || touched.value.has(key)) && errors.value[key]
}
function cancel(){
  if(!props.busy && !loginBusy.value && (!changed.value && !loginPassword.value || confirm('所填资料尚未保存，确定放弃修改吗？'))) emit('cancel')
}
async function submit(event:SubmitEvent){
  if(props.busy || loginBusy.value)return
  submitted.value=true
  if(Object.keys(errors.value).length){
    await nextTick()
    form.value?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
    return
  }
  const initialPassword = !original || (props.canManageLogin && person.value.active) ? loginPassword.value : undefined
  emit('save', (event.submitter as HTMLButtonElement)?.value === 'pay', initialPassword || undefined)
}
onMounted(async () => {
  modal.value?.showModal()
  if (!props.canManageLogin || !person.value.id) return
  try { await loadAccount() }
  catch (e) { loginError.value = (e as Error).message }
})
onBeforeUnmount(()=>modal.value?.close())
</script>

<template>
  <dialog ref="modal" class="editor" aria-labelledby="editor-title" @cancel.prevent="cancel">
    <header>
      <span class="symbol"><Icon name="users" :size="22"/></span>
      <div><h2 id="editor-title">{{original?'编辑员工':'新增员工'}}</h2>
        <p>{{original ? original.name+' · '+original.empNo : '工号和姓名请与考勤记录保持一致'}}</p>
      </div>
      <button class="dismiss" aria-label="关闭员工资料" :disabled="busy" @click="cancel">×</button>
    </header>
    <div class="editor-body">
    <form id="person-form" ref="form" novalidate autocomplete="off" @submit.prevent="submit"
      @input="emit('clear-error')" @focusout="touched.add(($event.target as HTMLInputElement).name)">
      <fieldset :disabled="busy">
        <legend>基本资料</legend>
        <div class="fields">
          <label><span>工号 <i>*</i></span>
            <input type="text" name="empNo" required v-model.trim="person.empNo" maxlength="40" placeholder="例如 E001" :aria-invalid="!!issue('empNo')" autofocus/>
            <small v-if="issue('empNo')">{{errors.empNo}}</small>
          </label>
          <label><span>姓名 <i>*</i></span>
            <input type="text" name="name" required v-model.trim="person.name" maxlength="60" placeholder="输入员工姓名" :aria-invalid="!!issue('name')"/>
            <small v-if="issue('name')">{{errors.name}}</small>
          </label>
          <label><span>所属部门 <i>*</i></span>
            <select name="department" required v-model="person.department" :aria-invalid="!!issue('department')">
              <option disabled value="">请选择部门</option>
              <option v-for="n in directory.departments" :key="n">{{n}}</option>
            </select>
            <small v-if="issue('department')">{{errors.department}}</small>
          </label>
          <label>岗位<input type="text" v-model.trim="person.position" maxlength="50" placeholder="例如 财务专员"/></label>
          <label>入职日期
            <input type="date" v-model="person.hireDate" :disabled="!original || busy" :aria-label="'入职日期'"/>
            <small v-if="!original">新增员工时自动记录为当天</small>
          </label>
          <label>离职日期
            <input type="date" v-model="person.leaveDate" :disabled="busy" aria-label="离职日期" :aria-invalid="!!issue('leaveDate')"/>
            <small v-if="issue('leaveDate')">{{errors.leaveDate}}</small>
          </label>
        </div>
      </fieldset>
      <fieldset :disabled="busy">
        <legend>联系方式</legend>
        <div class="fields">
          <label>手机号<input name="phone" type="tel" v-model.trim="person.phone" maxlength="30" placeholder="输入手机号" :aria-invalid="!!issue('phone')"/>
            <small v-if="issue('phone')">{{errors.phone}}</small>
          </label>
          <label><span>工资接收邮箱 <i v-if="person.active">*</i></span>
            <input name="email" type="email" v-model.trim="person.email" :required="person.active" maxlength="254" placeholder="name@example.com" :aria-invalid="!!issue('email')"/>
            <small v-if="issue('email')">{{errors.email}}</small>
          </label>
        </div>
        <p v-if="recipientsChanged" class="warning">收件信息已变更，请核对员工身份和新邮箱。</p>
      </fieldset>
      <fieldset v-if="canManageLogin" :disabled="busy">
        <legend>系统权限</legend>
        <label>个人权限
          <select :value="person.accessOverride || ''" @change="person.accessOverride = ($event.target as HTMLSelectElement).value as Contact['accessOverride']">
            <option value="">跟随部门（{{ accessLabels[departmentAccess] }}）</option>
            <option v-for="(label, code) in accessLabels" :key="code" :value="code">{{label}}</option>
          </select>
        </label>
        <small>保存后生效 · {{ accessLabels[person.accessOverride || departmentAccess] }}{{person.accessOverride?'（调岗后保留个人设置）':'（随部门调整）'}}</small>
      </fieldset>
      <fieldset v-if="!original || (canManageLogin && (person.active || login?.enabled))" :disabled="busy || loginBusy">
        <legend>员工登录</legend>
        <p class="mini muted">
          登录账号使用工号<span v-if="person.empNo"> {{person.empNo}}</span>。
          <template v-if="person.empNo.toLowerCase()==='admin' && login?.enabled">此历史工号与管理员账号同名，请用 employee:admin 登录。</template>
        </p>
        <p v-if="login?.enabled && login.username.toLowerCase() !== login.defaultUsername.toLowerCase()" class="mini muted">
          当前使用 {{login.signInAlias || login.username}}，保存修改后改用工号登录。
        </p>
        <label v-if="!original || person.active"><span>{{!original?'登录密码':login?.enabled?'新密码（选填）':'登录密码（选填）'}} <i v-if="!original">*</i></span>
          <input name="initialPassword" v-model="loginPassword" type="password" :minlength="minPasswordLength" :maxlength="maxPasswordLength"
            autocomplete="new-password" :required="!original"
            :placeholder="!original?passwordHint:login?.enabled?'留空沿用原密码':passwordHint+'，留空暂不开通'"
            :aria-invalid="!!issue('initialPassword')" />
          <small v-if="issue('initialPassword')">{{errors.initialPassword}}</small>
        </label>
        <button v-if="login?.enabled" type="button" class="text-btn" @click="disableAccount">停用登录账号</button>
        <p v-if="loginError" class="alerts" role="alert">{{loginError}}</p>
        <p v-if="loginNotice" class="notice" role="status">{{loginNotice}}</p>
      </fieldset>
      <fieldset :disabled="busy">
        <div class="statebox" :class="{inactive:!person.active}">
          <div><b>员工状态</b><p>{{person.active?'在职员工可匹配工资条收件邮箱。':'停用后无法接收工资条，历史记录保留。'}}</p></div>
          <div class="switch" role="group" aria-label="员工状态">
            <button v-for="v in [true,false]" :key="String(v)" type="button" :aria-pressed="person.active===v"
              @click="person.active=v;touched.add('email');emit('clear-error')">{{v?'在职':'停用'}}</button>
          </div>
        </div>
        <label><span>备注 <em>{{person.note?.length || 0}} / 300</em></span>
          <textarea v-model="person.note" rows="2" maxlength="300" placeholder="选填，仅供内部管理使用"/>
        </label>
      </fieldset>
    </form>
    </div>
    <div v-if="error" class="warning" role="alert">{{error}}</div>
    <footer>
      <span><i>*</i> 必填项</span>
      <button class="btn" :disabled="busy" @click="cancel">取消</button>
      <button class="btn primary" :disabled="busy" form="person-form">{{busy?'保存中…':original?'保存修改':'保存员工'}}</button>
      <button v-if="canPay && person.active" class="btn" :disabled="busy" form="person-form" value="pay">保存并设置薪资 →</button>
    </footer>
  </dialog>
</template>

<style scoped>
.editor{padding:0;border:0;border-radius:18px;color:#20364a;width:min(640px,94vw);max-height:94dvh;box-shadow:0 22px 80px #10263338;font-size:14px}
.editor[open]{display:flex;flex-direction:column}
.editor::backdrop{background:#10243570}
header,footer,.statebox,.switch,.symbol{display:flex;align-items:center}
header,footer{gap:12px;padding:18px 26px;flex:none}
header{background:#f3faf8;border-bottom:1px solid #deeee8;overflow-wrap:anywhere}
h2,p{margin:0}
h2{font-size:19px}
p,footer span,em{font-size:12px;color:#607487;line-height:1.55;font-weight:400}
p{margin-top:3px}
.symbol{background:#daf3eb;color:#007763;padding:11px;border-radius:13px}
.dismiss{margin-left:auto;background:none;color:#607487;font-size:25px;border:0;cursor:pointer}
.editor-body{overflow:auto;overscroll-behavior:contain;min-height:0}
form{padding:20px 26px}
fieldset{padding:0;border:0;margin:0;min-width:0}
fieldset+fieldset{margin-top:20px}
legend{font-size:15px;font-weight:650;border-left:3px solid var(--primary);padding-left:9px;margin-bottom:14px}
.fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 18px}
label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:13px;font-weight:500}
i{font-style:normal;color:#ba3f38}
em{float:right;font-style:normal}
.editor input,.editor select,.editor textarea{font:inherit;font-weight:400;font-size:14px;box-sizing:border-box;width:100%;border-radius:8px;border:1px solid #cbd8e1;min-width:0;padding:9px 11px;background:white;color:#20364a;min-height:40px}
.editor textarea{resize:vertical}
.editor :is(input,select,textarea):focus{border-color:var(--primary);outline:3px solid #def3ee}
.editor [aria-invalid=true]{border-color:#cf5044}
.editor small{color:#b23529;font-size:12px}
.statebox{border-radius:10px;padding:12px 14px;background:#f1f8f6;justify-content:space-between;gap:12px;margin-bottom:15px}
.switch{padding:3px;background:white;border-radius:9px;border:1px solid #dce5eb}
.switch button{cursor:pointer;border:0;border-radius:6px;padding:7px 13px;white-space:nowrap;color:#506175;background:none}
.switch [aria-pressed=true]{background:#087663;color:white}
.inactive,.warning{background:#fff6e7}
.inactive .switch [aria-pressed=true]{background:#925009}
.warning{padding:9px 14px;color:#914513;font-size:13px}
footer{border-top:1px solid var(--border)}
footer span{margin-right:auto}
@media(min-width:541px) and (max-height:780px){
  header,footer{padding-block:12px}
  form{padding-block:14px}
  fieldset+fieldset{margin-top:14px}
  legend{margin-bottom:10px}
  .fields{row-gap:10px}
  .statebox{padding-block:9px;margin-bottom:10px}
}
@media(max-width:540px){
  .fields{grid-template-columns:1fr}
  header,footer,form{padding:14px 16px}
  .statebox{align-items:flex-start;flex-direction:column}
  .editor{border-radius:13px}
  .editor input,.editor select,.editor textarea{font-size:16px}
}
</style>
