<script setup lang="ts">
const props=defineProps<{readonly?:boolean;canPay?:boolean;canManageLogin?:boolean;month:string}>()
import {profileFor,type SalaryProfile} from '../../shared/salary'
const profiles=ref<SalaryProfile[]>()
function hasProfile(id:string){return profiles.value && profileFor(profiles.value,id,props.month)}
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import EmployeeEditor from './EmployeeEditor.vue'
import Icon from './Icon.vue'
import { api, req } from '../api'
import type { LeaveReviewer } from '../../shared/leave'
import type { DepartmentRole, Contact, Directory } from '../../shared/types'

const emit = defineEmits<{ (e:'changed'):void; (e:'profile',id:string):void }>()
const data = ref<Directory>({contacts:[], departments:[], revision:''})
const busy = ref(false)
const error = ref('')
const message = ref('')
const query = ref('')
const department = ref('')
const status = ref('')
const draft = ref<Contact>()
/** 新增员工默认填充当天（北京时间），与后端自动记录的入职日期一致 */
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
/** 按现有工号的前缀 + 递增规则给新员工一个建议工号，找不到规律时留空 */
function suggestEmpNo(contacts: Contact[]) {
  const groups = new Map<string, { value: number; width: number }[]>()
  for (const c of contacts) {
    const matched = /^(.*?)(\d+)$/.exec(c.empNo.trim())
    if (!matched) continue
    const item = { value: Number(matched[2]), width: matched[2].length }
    groups.set(matched[1], [...(groups.get(matched[1]) ?? []), item])
  }
  const ranked = [...groups.entries()].sort(
    (a, b) => b[1].length - a[1].length || Math.max(...b[1].map(x => x.value)) - Math.max(...a[1].map(x => x.value)),
  )
  if (!ranked.length) return ''
  const [prefix, items] = ranked[0]
  const width = Math.max(...items.map(x => x.width))
  let next = Math.max(...items.map(x => x.value)) + 1
  const taken = new Set(contacts.map(c => c.empNo.trim().toLowerCase()))
  while (taken.has((prefix + String(next).padStart(width, '0')).toLowerCase())) next++
  return prefix + String(next).padStart(width, '0')
}
const managing = ref(false)
const previous = ref<string>()
const name = ref('')
const page = ref(1)
const size = 15
const deletion = ref<HTMLDialogElement>()
const removing = ref<{person: Contact; impact: Awaited<ReturnType<typeof api.deletionImpact>>}>()
const tabs = computed(()=>{
  const total=data.value.contacts.length
  const active=data.value.contacts.filter(c=>c.active).length
  return [
    {id:'',label:'全部员工',count:total},
    {id:'active',label:'在职',count:active},
    {id:'inactive',label:'已停用',count:total-active},
  ]
})
function resetFilters(){
  status.value=department.value=query.value=''
}
function askDelete(person:Contact){
  run(async()=>{
    const impact=await api.deletionImpact(person.id,data.value.revision)
    removing.value={person,impact}
    await nextTick()
    deletion.value?.showModal()
  })
}
function deleteEmployee(){
  const target=removing.value
  if(!target)return
  run(async()=>{
    data.value=await api.deleteContact(target.person.id,data.value.revision,target.impact.batchRevision)
    page.value=Math.max(1,Math.min(page.value,Math.ceil(filtered.value.length/size)))
    deletion.value?.close()
    message.value='已删除 '+target.person.name+' 的员工档案。'+(target.impact.count?'请回到「工资条」核对收件人。':'')
    emit('changed')
  })
}
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return data.value.contacts.filter(c =>
    (!department.value || c.department === department.value) &&
    (!status.value || c.active === (status.value === 'active')) &&
    [c.name,c.empNo,c.department,c.phone,c.position,c.email].some(v=>v?.toLowerCase().includes(term)))
})
const departmentRoles = ref<Record<string, DepartmentRole>>({})
const accessForm = ref<{ department: string; role: DepartmentRole }>()
const roleLabels: Record<DepartmentRole, string> = { employee: '普通员工', hr: '人事', finance: '财务' }
function editDepartmentAccess(department: string) {
  reviewerForm.value = undefined
  accessForm.value = { department, role: departmentRoles.value[department] ?? 'employee' }
  error.value = message.value = ''
}
function saveDepartmentAccess() {
  const values = accessForm.value
  if (!values) return
  run(async () => {
    await req('/api/departments/access', { method: 'POST', body: JSON.stringify(values) })
    data.value = await api.contacts()
    await loadReviewers()
    accessForm.value = undefined
    message.value = '部门默认权限已保存，使用个人设置的员工不受影响'
  })
}
const reviewers = ref<Record<string, LeaveReviewer>>({})
const eligible = ref<string[]>([])
const reviewerForm = ref<{ department: string; primary: string; backup: string }>()
async function loadReviewers() {
  if (!props.canManageLogin) return
  const result = await req<{ reviewers: Record<string, LeaveReviewer>; eligible: string[]; roles: Record<string, DepartmentRole> }>('/api/departments/reviewers')
  reviewers.value = result.reviewers
  eligible.value = result.eligible
  departmentRoles.value = result.roles
}
function editReviewers(department: string) {
  accessForm.value = undefined
  const configured = reviewers.value[department]
  const valid = (id?: string) => data.value.contacts.some(c => c.id === id && c.department === department && eligible.value.includes(c.id)) ? id! : ''
  reviewerForm.value = { department, primary: valid(configured?.primary), backup: valid(configured?.backup) }
  error.value = message.value = ''
}
function saveReviewers() {
  const form = reviewerForm.value
  if (!form) return
  run(async () => {
    await req('/api/departments/reviewers', { method:'POST', body:JSON.stringify(form) })
    await loadReviewers()
    reviewerForm.value = undefined
    message.value = '部门审批人已保存'
  })
}
function reviewerName(department: string, id?: string) {
  return data.value.contacts.find(c => c.id === id && c.department === department && eligible.value.includes(c.id))?.name
}
const counts = computed(() => {
  const map = new Map<string,number>()
  for(const c of data.value.contacts) map.set(c.department,(map.get(c.department)||0)+1)
  return map
})
watch([query,department,status],()=>page.value=1,{flush:'sync'})
function close() {
  draft.value=undefined
  managing.value=false
  accessForm.value=undefined
  reviewerForm.value=undefined
  previous.value=undefined
  name.value=''
  error.value=''
}
async function run(task:()=>Promise<void>) {
  if(busy.value)return
  busy.value=true
  error.value=message.value=''
  try { await task() }
  catch(e:any){ error.value=e.message }
  finally { busy.value=false }
}
function load(){
  return run(async()=>{data.value=await api.contacts(); close(); page.value=1; if(props.canPay)profiles.value=(await api.payrollProfiles()).profiles})
}
onMounted(load)
function edit(c?:Contact) {
  error.value=message.value=''
  draft.value=c ? {...c,phone:c.phone ?? c.extra?.['手机号'] ?? c.extra?.['手机号码'] ?? '',
    position:c.position ?? c.extra?.['岗位'] ?? ''} :
    {id:'',empNo:suggestEmpNo(data.value.contacts),name:'',department:department.value,email:'',phone:'',position:'',note:'',active:true,hireDate:today(),leaveDate:''}
}
function save(continuePay=false, initialPassword?:string) {
  const person = draft.value
  if(!person)return
  run(async()=>{
    if (props.canManageLogin && !person.accessOverride) Object.assign(person,{accessOverride:''})
    const useEmployeeNumber = !!props.canManageLogin && person.active
    let result = await api.saveContact(person,data.value.revision,undefined,initialPassword,useEmployeeNumber)
    if(result.confirmRevision){
      if(!confirm('这次修改会影响当前工资条，继续将取消本批次确认及预约，并重新匹配相关员工。确定保存吗？'))return
      result=await api.saveContact(person,data.value.revision,result.confirmRevision,initialPassword,useEmployeeNumber)
      if(result.confirmRevision)throw Error('工资条已变动，请重新核对')
    }
    data.value=result
    close()
    status.value=department.value=query.value=''
    page.value=Math.floor(result.contacts.findIndex(c=>c.empNo===person.empNo.trim())/size)+1
    message.value='已保存 '+person.name+' 的资料'+(initialPassword?'，登录密码已保存':'')
    emit('changed')
    const saved=result.contacts.find(c=>c.empNo===person.empNo.trim())
    if(continuePay && props.canPay && saved?.active)emit('profile',saved.id)
  })
}
function manage(){
  error.value=message.value=''
  managing.value=true
  loadReviewers().catch(e => { error.value = e.message })
}
function changeDepartment(target?:string){
  const remove = !!target
  const original = target ?? previous.value
  if(remove && !confirm('确定删除空部门「'+original+'」？'))return
  run(async()=>{
    data.value=await api.saveDepartment(data.value.revision,name.value,original,remove)
    if(department.value===original)department.value=remove?'':name.value.trim()
    previous.value=undefined
    reviewerForm.value=undefined
    accessForm.value=undefined
    name.value=''
    await loadReviewers()
    message.value=remove?'已删除空部门':'部门已保存'
  })
}
</script>

<template>
  <section class="card directory">
    <div class="panel-head">
      <div><h3>员工档案</h3><small>维护员工资料及工资条接收邮箱</small></div>
      <span class="spacer"/>
      <button v-if="!readonly" class="btn" :disabled="busy" @click="manage"><Icon name="users" :size="16"/>部门管理（{{data.departments.length}}）</button>
      <button v-if="!readonly" class="btn primary" :disabled="busy||!data.departments.length" @click="edit()">＋ 新增员工</button>
    </div>
    <div v-if="!data.departments.length && !busy" class="guide-line">
      <b>请先创建部门，再为员工建档。</b><button v-if="!readonly" class="btn primary" @click="manage">新增部门</button>
    </div>
    <div class="tabs" role="group" aria-label="员工状态筛选">
      <button v-for="t in tabs" :key="t.id" :aria-pressed="status===t.id" @click="status=t.id">
        {{t.label}} <span>{{t.count}}</span>
      </button>
    </div>
    <div class="filters">
      <label class="search"><Icon name="search"/><input type="text" v-model="query" placeholder="搜索姓名、工号、手机号或邮箱" aria-label="搜索员工"/></label>
      <select v-model="department" aria-label="按部门筛选"><option value="">全部部门</option>
        <option v-for="n in data.departments" :key="n">{{n}}</option>
      </select>
      <button v-if="query||department||status" class="text-btn" @click="resetFilters">清空筛选</button>
      <span class="spacer"/>
      <span class="mini muted">共 {{filtered.length}} 人</span>
      <button class="text-btn" :disabled="busy" @click="load"><Icon name="refresh" :size="15"/>刷新</button>
    </div>
    <div v-if="!draft&&!managing&&!removing" role="status"><p v-if="error" class="alerts">{{error}}</p><p v-else-if="message" class="notice">{{message}}</p></div>
    <div class="table-wrap" v-if="filtered.length">
      <table class="grid">
        <thead><tr><th>姓名 / 工号</th><th>部门 / 岗位</th><th>手机号</th><th>工资接收邮箱</th><th>状态</th><th v-if="canPay">{{month}} 薪资档案</th><th>操作</th></tr></thead>
        <tbody><tr v-for="c in filtered.slice((page-1)*size,page*size)" :key="c.id">
          <td class="who"><div class="identity"><span class="avatar" aria-hidden="true">{{c.name.slice(0,1)}}</span>
            <div><b>{{c.name}}</b><small>{{c.empNo||'待补工号'}}</small></div></div></td>
          <td class="unit">{{c.department||'待分配'}}<small>{{c.position ?? c.extra?.['岗位']}}</small>
            <small v-if="canManageLogin">{{roleLabels[c.accessOverride || data.departmentDefaults?.[c.department] || 'employee']}} · {{c.accessOverride?'个人设置':'随部门'}}</small></td>
          <td class="phone">{{(c.phone ?? c.extra?.['手机号'] ?? c.extra?.['手机号码']) || '—'}}</td>
          <td class="mail">{{c.email||'—'}}</td>
          <td class="state"><span class="badge" :class="c.active?'success':'warn'">{{c.active?'在职':'已停用'}}</span></td>
          <td class="salary-status" v-if="canPay"><button v-if="c.active" class="text-btn" :disabled="busy" @click="emit('profile',c.id)">{{ !profiles?'查看档案':hasProfile(c.id)?'已配置 · 编辑':'去配置 →' }}</button><span v-else>—</span></td>
          <td class="actions">
            <button v-if="!readonly" class="text-btn" :disabled="busy" @click="edit(c)">编辑</button>
            <button v-if="!readonly" class="text-btn remove" :disabled="busy" @click="askDelete(c)">删除</button>
          </td>
        </tr></tbody>
      </table>
    </div>
    <div v-else class="empty">{{busy?'正在读取员工…':data.contacts.length?'没有符合条件的员工':'暂无员工，请点击「新增员工」建档'}}</div>
    <div class="toolbar" v-if="filtered.length>size">
      第 {{page}} / {{Math.ceil(filtered.length/size)}} 页<span class="spacer"/>
      <button class="btn sm" :disabled="page===1" @click="page--">上一页</button>
      <button class="btn sm" :disabled="page*size>=filtered.length" @click="page++">下一页</button>
    </div>
    <dialog class="delete-dialog" ref="deletion" aria-labelledby="delete-title" @close="removing=undefined;error=''" @cancel="busy&&$event.preventDefault()">
      <template v-if="removing">
        <h3 id="delete-title">删除员工档案？</h3>
        <p class="target"><b>{{removing.person.name}}</b> · {{removing.person.empNo}} · {{removing.person.department}}</p>
        <p>删除后无法在列表中恢复。历史工资和发送记录会保留。员工离职时，建议编辑状态为「停用」。</p>
        <p v-if="removing.impact.count" class="alerts">
          当前工资条有 {{removing.impact.count}} 条关联记录，删除将清空这些记录的收件邮箱。
          <b v-if="removing.impact.approved">本批次确认和已有预约也会取消。</b>
        </p>
        <p role="alert" v-if="error" class="alerts">{{error}}</p>
        <div class="filters"><span class="spacer"/>
          <button class="btn" autofocus :disabled="busy" @click="deletion?.close()">取消</button>
          <button class="btn danger" :disabled="busy" @click="deleteEmployee">确认删除</button>
        </div>
      </template>
    </dialog>
    <EmployeeEditor :can-manage-login="canManageLogin" :can-pay="canPay" v-if="draft" v-model="draft" :directory="data" :busy="busy" :error="error"
      @cancel="close" @save="save" @clear-error="error=''" />
    <div class="modal-mask" v-if="managing" @keydown.esc="!busy&&close()">
      <section class="modal" role="dialog" aria-modal="true" aria-label="部门管理">
        <header>部门管理<span class="spacer"/>
          <button class="btn sm" :disabled="busy" @click="close">关闭</button>
        </header>
        <div class="body">
            <form class="toolbar" @submit.prevent="changeDepartment()">
              <input aria-label="部门名称" required maxlength="40" v-model.trim="name" placeholder="输入部门名称"/>
              <button class="btn primary" :disabled="busy">{{previous?'保存改名':'新增部门'}}</button>
              <button v-if="previous" type="button" class="btn" @click="previous=undefined;name=''">取消</button>
            </form>
            <p class="mini muted">改名会同步更新员工档案。仅空部门可删除，停用员工也计入人数。</p>
            <div v-for="n in data.departments" :key="n">
              <div class="dept">
              <b>{{n}}</b><span class="mini muted">{{counts.get(n)||0}} 人</span><span class="spacer"/>
              <span v-if="canManageLogin" class="badge">{{roleLabels[departmentRoles[n] ?? 'employee']}}</span>
              <span v-if="canManageLogin" class="mini muted">负责人 · {{reviewerName(n, reviewers[n]?.primary)||'未设置'}}</span>
              <button v-if="canManageLogin" class="text-btn" :disabled="busy" @click="editDepartmentAccess(n)">默认权限</button>
              <button v-if="canManageLogin" class="text-btn" :disabled="busy" @click="editReviewers(n)">设置审批人</button>
              <button class="text-btn" :disabled="busy" @click="previous=n;name=n;error=message=''">改名</button>
              <button class="btn sm" :disabled="busy||counts.has(n)||!!previous" @click="changeDepartment(n)">删除</button>
              </div>
              <form v-if="accessForm?.department===n" class="reviewer-form" @submit.prevent="saveDepartmentAccess">
                <label class="field">部门登录权限
                  <select v-model="accessForm.role" aria-label="部门登录权限">
                    <option value="employee">普通员工</option>
                    <option value="hr">人事</option>
                    <option value="finance">财务</option>
                  </select>
                </label>
                <p class="mini muted">仅影响跟随部门的员工。个人权限优先，可在编辑员工时单独设置。</p>
                <div class="toolbar">
                  <button class="btn primary sm" :disabled="busy">保存权限</button>
                  <button type="button" class="btn sm" :disabled="busy" @click="accessForm=undefined">取消</button>
                </div>
              </form>
              <form v-if="reviewerForm?.department===n" class="reviewer-form" @submit.prevent="saveReviewers">
                <label class="field">部门负责人
                  <select v-model="reviewerForm.primary" aria-label="部门负责人" @change="reviewerForm.primary===reviewerForm.backup && (reviewerForm.backup='')">
                    <option value="">由人事或管理员审批</option>
                    <option v-for="c in data.contacts.filter(c=>c.department===n && eligible.includes(c.id))" :key="c.id" :value="c.id">{{c.name}} · {{c.empNo}}</option>
                  </select>
                </label>
                <label class="field">备用审批人
                  <select v-model="reviewerForm.backup" aria-label="备用审批人">
                    <option value="">由人事或管理员兜底</option>
                    <option v-for="c in data.contacts.filter(c=>c.department===n && c.id!==reviewerForm?.primary && eligible.includes(c.id))" :key="c.id" :value="c.id">{{c.name}} · {{c.empNo}}</option>
                  </select>
                </label>
                <p v-if="!data.contacts.some(c=>c.department===n && eligible.includes(c.id))" class="mini muted">本部门暂无已开通个人账号的员工。</p>
                <div class="toolbar">
                  <button class="btn primary sm" :disabled="busy">保存审批人</button>
                  <button type="button" class="btn sm" :disabled="busy" @click="reviewerForm=undefined">取消</button>
                </div>
              </form>
            </div>
          <p v-if="error" role="alert" class="alerts">{{error}}</p><p v-else-if="managing&&message" role="status">{{message}}</p>
        </div>
        <footer>
          <button class="btn primary" :disabled="busy" @click="close">完成</button>
        </footer>
      </section>
    </div>
  </section>
</template>
<style scoped>
.directory small{display:block;color:var(--muted);margin-top:4px}
.directory .panel-head h3{margin:0}
.tabs,.filters,.identity,.tabs button{display:flex;align-items:center}
.tabs{gap:24px;border-bottom:1px solid var(--border)}
.tabs button{padding:12px 0;gap:7px;border:0;border-bottom:3px solid transparent;background:none;color:#58677b;cursor:pointer;font:inherit;font-size:14px}
.tabs button[aria-pressed=true]{color:var(--primary);border-color:currentColor;font-weight:600}
.tabs span{border-radius:12px;padding:2px 7px;font-size:12px;background:#eef2f6}
.tabs button[aria-pressed=true] span,.notice,.avatar{background:#e5f6f1;color:#087264}
.filters{gap:14px;margin:18px 0;flex-wrap:wrap}
.filters .search{width:min(340px,100%);flex:none}
.filters .search input{width:100%;min-width:0;padding-left:34px}
.filters select{max-width:100%}
.notice{border-radius:9px;padding:10px 14px;font-size:14px}
.identity{gap:10px}
.avatar{display:grid;place-items:center;width:36px;height:36px;border-radius:12px;font-weight:600;flex:none;font-size:15px}
tr:nth-child(3n+2) .avatar{background:#edf1ff;color:#4264aa}
tr:nth-child(3n) .avatar{background:#f6effc;color:#85539e}
.directory .grid td{padding:15px 12px}
.directory td.mail,.directory td.unit,.directory td.who{white-space:normal;overflow-wrap:anywhere;min-width:118px}
.directory .actions,.directory th:last-child{text-align:right}
.actions .text-btn{display:inline-flex;padding:6px}
.actions .remove{color:#ba4141;margin-left:8px}
.delete-dialog{padding:24px;border:0;border-radius:16px;width:min(430px,92vw);color:#34465a;font-size:14px;line-height:1.7}
.delete-dialog::backdrop{background:#11243b70}
dialog .target{padding:12px;background:#f4f7fa;border-radius:8px;overflow-wrap:anywhere}
dialog .filters{margin-bottom:0}
@media(max-width:850px){
  .directory .table-wrap{max-height:none;overflow:visible;border:0}
  .directory table,.directory tbody{display:block}
  .directory thead{display:none}
  .directory tr{display:grid;grid-template-columns:1fr auto;grid-template-areas:'who state' 'unit unit' 'phone phone' 'mail mail' 'salary salary' 'actions actions';border:1px solid var(--border);padding:12px 14px;border-radius:12px;margin-bottom:12px}
  .directory .grid td{border:0;padding:4px 0}
  .salary-status{grid-area:salary}.salary-status::before{content:"薪资档案　"}.who{grid-area:who}.state{grid-area:state}.unit{grid-area:unit}.phone{grid-area:phone}.mail{grid-area:mail}
  .unit small{display:inline;margin-left:8px}
  .phone:before,.mail:before,.unit:before{display:inline-block;width:56px;color:var(--muted)}
  .phone:before{content:'手机号'}.mail:before{content:'邮箱'}.unit:before{content:'部门'}
  .directory .grid td.actions{grid-area:actions;border-top:1px solid var(--border);margin-top:6px;padding-bottom:0}
  .filters{gap:10px}.filters .search{width:100%}.tabs{gap:16px}
  .directory .panel-head>div{width:100%}.directory .panel-head{flex-wrap:wrap;justify-content:flex-start}
}
@media(max-width:420px){.tabs{justify-content:space-between;gap:2px}.tabs button{gap:3px;font-size:13px}.filters .spacer{display:none}}
.reviewer-form{display:grid;gap:8px;padding:12px;background:#f3f8f8;border-radius:8px}
.dept{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--border)}
.dept b{overflow-wrap:anywhere}
@media(max-width:540px){.directory .toolbar{flex-wrap:wrap}}
</style>
