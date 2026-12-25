<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import Icon from './components/Icon.vue'
import HomePanel from './components/HomePanel.vue'
import HistoryPanel from './components/HistoryPanel.vue'
import AuditPanel from './components/AuditPanel.vue'
import { formatBeijingTime } from '../shared/beijingTime'
import { api, type Batch } from './api'
import type { CheckReport, EmployeeSummary } from '../shared/types'
import LeavePanel from './components/LeavePanel.vue'
import MyAttendance from './components/MyAttendance.vue'
import ChangePasswordDialog from './components/ChangePasswordDialog.vue'
import LoginView from './components/LoginView.vue'
import PayrollPicker from './components/PayrollPicker.vue'
import EmployeeTable from './components/EmployeeTable.vue'
import PreviewModal from './components/PreviewModal.vue'
import SendDialog from './components/SendDialog.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import AttendancePanel from './components/AttendancePanel.vue'
import PayrollPanel from './components/PayrollPanel.vue'
import ContactsPanel from './components/ContactsPanel.vue'
import EmployeeQuotaPanel from './components/EmployeeQuotaPanel.vue'
import PenaltyRulesSettings from './components/PenaltyRulesSettings.vue'
import LeavePaySettings from './components/LeavePaySettings.vue'
import PayrollReviewSettings from './components/PayrollReviewSettings.vue'
import AnnualLeaveQuota from './components/AnnualLeaveQuota.vue'
import OvertimeConfig from './components/OvertimeConfig.vue'
import BindEmailModal from './components/BindEmailModal.vue'
import CheckPanel from './components/CheckPanel.vue'
import SchedulePanel from './components/SchedulePanel.vue'

const retryCount=ref(0)
const stage=ref(1)
const check=ref<CheckReport|null>(null)
const missing=computed(()=>employees.value.filter(e=>!e.valid))
const allSent=computed(()=>employees.value.length>0&&employees.value.every(e=>e.lastStatus==='success'))
const needsReview=computed(()=>employees.value.some(e=>e.lastStatus==='unknown'))
const checkErrors=computed(()=>check.value?.issues.filter(i=>i.level==='error')??[])
const returnToSend=ref(false)
function assist(id:'contacts'|'settings'){
  returnToSend.value=true
  navigate(id)
}
const visibleStage=computed(()=>stage.value===1?1:stage.value===5?3:2)
const guided=ref(false)
const profileTarget=ref('')
type PayrollPage = 'generate' | 'insurance' | 'history'
const contactsPage=ref<'employees'|'salary'|'quota'>('employees')
const leavePage=ref<'review'|'mine'|'apply'>()
const leaveKind=ref<'leave'|'overtime'>('leave')
const payrollPage=ref<PayrollPage>('generate')
function openProfile(id:string){
  navigate('contacts')
  contactsPage.value='salary'
  profileTarget.value=id
}
const targetRun=ref('')
const payrollTarget=ref('')
function goToPayroll(run?: { id: string; month: string }) {
  navigate('payroll')
  payrollPage.value='generate'
  if (!run) return
  workMonth.value=run.month
  payrollTarget.value=run.id
}
function switchContactsPage(page:'employees'|'salary'|'quota'){
  navigate('contacts')
  contactsPage.value=page
  profileTarget.value=''
}
function switchLeaveKind(kind:'leave'|'overtime'){
  if(leaveKind.value!==kind){leaveKind.value=kind;leavePage.value=undefined}
}
function switchPayrollPage(page:PayrollPage){
  navigate('payroll')
  payrollPage.value=page
}
function followTask(id:Tab,runId?:string,subpage?:'salary'|'review'|'mine'|'apply'|'import'|'overtime'){
  navigate(id)
  if(id==='payroll')payrollPage.value='generate'
  if(id==='contacts' && subpage==='salary' && role.value!=='hr')contactsPage.value='salary'
  if(id==='leave'){
    if(subpage==='overtime'){leaveKind.value='overtime';leavePage.value='apply'}
    else if(subpage==='review'||subpage==='mine'||subpage==='apply'){leaveKind.value='leave';leavePage.value=subpage}
  }
  guided.value=subpage!=='import'
  if(id==='send'){
    targetRun.value=runId||''
    if(!runId||batch.value?.payrollId!==runId||batch.value?.month!==workMonth.value)step(1)
    else step(2)
  }
}
function checked(report:CheckReport|null){
  check.value=report
  if(report?.ok && autoSelect.value){
    selected.value=employees.value.filter(e=>e.valid&&e.lastStatus===null).map(e=>e.id)
    autoSelect.value=false
  }
}
const autoSelect=ref(true)
function adjustRecipients(){
  sendIds.value=[]
  step(2)
}
function locateErrors(){
  document.getElementById('check-errors')?.scrollIntoView({block:'center'})
}

function step(n:number){
  if(n!==2||stage.value!==2)check.value=null
  stage.value=n
  window.scrollTo(0,0)
}
function backToReview(){
  sendIds.value=[]
  step(2)
}
async function retry(ids:string[],batchId?:string){
  try{
    await loadEmployees()
    if(!batchId||batch.value?.id!==batchId)throw Error('工资条已变化，请返回「工资条」重新核对')
    const failed=employees.value.filter(e=>ids.includes(e.id)&&e.lastStatus==='failed').map(e=>e.id)
    if(!failed.length)throw Error('没有仍需重发的失败记录')
    retryCount.value++
    tab.value="send"
    selected.value=failed
    sendIds.value=[...failed]
    step(4)
  }catch(e:any){notify(e.message,'err')}
}
const dirty = ref(false)
const smtpReady=ref(false)
const preparing=ref(false)
const scheduleOpen=ref(false)
const scheduled=ref<string|null>(null)
const problem=ref('')

const batch = ref<Batch | null>(null)
const bcc = ref('')
type Tab = 'leave' | 'myattendance' | 'home' | 'attendance' | 'payroll' | 'history' | 'send' | 'contacts' | 'settings' | 'config' | 'audit'

const booted = ref(false)
const needPassword = ref(false)
const loggedIn = ref(false)
const tab = ref<Tab>('home')
const employees = ref<EmployeeSummary[]>([])
const source = ref<string | null>(null)
const selected = ref<string[]>([])
const previewId = ref<string | null>(null)
const bindId = ref<string | null>(null)
const sendIds = ref<string[]>([])
/** 递增即触发体检面板重新检查（导入 / 清空 / 发送后） */
const checkVersion = ref(0)
const toasts = ref<{ id: number; text: string; kind: 'ok' | 'err' }[]>([])


const role=ref('admin')
const employeeId=ref('')
const employeeName=ref('')
const changingPassword=ref(false)
const workMonth=ref(new Date(Date.now()+8*3600000).toISOString().slice(0,7))
const sections = [
  {id:'home',title:'工作台',icon:'home'},
  {id:'contacts',title:'员工管理',icon:'users'},
  {id:'attendance',title:'考勤管理',icon:'clock'},
  {id:'myattendance',title:'我的考勤',icon:'clock'},
  {id:'leave',title:'审批',icon:'calendar'},
  {id:'payroll',title:'薪资核算',icon:'wallet'},
  {id:'send',title:'工资条',icon:'send'},
  {id:'config',title:'规则设置',icon:'settings'},
  {id:'audit',title:'操作记录',icon:'logs'},
] as const
const visibleSections = computed(() => sections.filter(x => {
  if (x.id === 'audit') return role.value === 'admin'
  if (role.value === 'admin') return x.id !== 'myattendance'
  if (role.value === 'employee') return ['home', 'myattendance', 'leave'].includes(x.id)
  if (role.value === 'hr') return ['home', 'contacts', 'attendance', 'myattendance', 'leave', 'config'].includes(x.id)
  return x.id !== 'config'
}))
const settingsPages = [
  {id:'penalty',title:'考勤异常扣款规则',icon:'settings'},
  {id:'annual',title:'年假额度规则',icon:'calendar'},
  {id:'overtime',title:'加班时长规则',icon:'clock'},
  {id:'leavePay',title:'请假计薪规则',icon:'wallet'},
  {id:'review',title:'工资条复核规则',icon:'check'}
] as const
type SettingsPage = typeof settingsPages[number]['id']
const settingsPage = ref<SettingsPage>('penalty')
function switchSettingsPage(page: SettingsPage) {
  navigate('config')
  settingsPage.value = page
}
const currentSection = computed(() => tab.value === 'config' ? 'config'
  : ['home', 'contacts', 'attendance', 'myattendance', 'payroll', 'leave', 'audit'].includes(tab.value) ? tab.value : 'send')
const payrollCalcPages = [
  {id:'generate',title:'月度工资核算',icon:'wallet'},
  {id:'insurance',title:'社保与自定义扣款',icon:'settings'},
  {id:'history',title:'工资条管理',icon:'history'}
] as const
const payrollPages = [
  {id:'send',title:'发送工资条'},
  {id:'history',title:'批次记录'},
  {id:'settings',title:'邮件设置'}
] as const

const filter=ref('all')
const metrics=computed(()=>{
  const rows=employees.value
  return [
    {key:'all',title:'员工总数',icon:'users',count:rows.length},
    {key:'pending',title:'待发送',icon:'clock',count:rows.filter(e=>e.valid&&!e.lastStatus).length},
    {key:'success',title:'已提交',icon:'check',count:rows.filter(e=>e.lastStatus==='success').length},
    {key:'attention',title:'需处理',icon:'alert',count:rows.filter(e=>!e.valid||e.lastStatus==='failed'||e.lastStatus==='unknown').length}
  ]
})
function navigate(id:Tab){
  guided.value=false
  targetRun.value=''
  payrollTarget.value=''
  profileTarget.value=''
  contactsPage.value='employees'
  leavePage.value=undefined
  leaveKind.value='leave'
  if(id==='send'&&!dirty.value&&batch.value?.month!==workMonth.value)step(1)
  const blocked =
    (role.value === 'employee' && !['home', 'myattendance', 'leave'].includes(id)) ||
    (role.value === 'admin' && id === 'myattendance') ||
    (role.value !== 'admin' && id === 'audit') ||
    (role.value === 'hr' && ['payroll', 'send', 'history', 'settings'].includes(id)) ||
    (role.value === 'finance' && ['settings', 'config'].includes(id))
  if(blocked){notify('请联系管理员处理','err');return}
  tab.value=id
  if(id==='send')returnToSend.value=false
  if(id==='send'&&!sendIds.value.length&&!dirty.value){
    check.value=null
    loadEmployees().catch(e=>notify(e.message,'err'))
  }
  window.scrollTo(0,0)
}
function openAttendanceMonth(month:string){
  if(role.value==='employee' || !/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(month))return
  workMonth.value=month
  followTask('attendance')
}
function preview(id:string){
  if(dirty.value){notify('请先保存修改，再预览或测试','err');return}
  previewId.value=id
}
function showRows(key:string){
  filter.value=key
  document.getElementById('roster')?.scrollIntoView({block:'nearest'})
}
function notify(text: string, kind: 'ok' | 'err' = 'ok') {
  const id = Date.now() + Math.random()
  toasts.value.push({ id, text, kind })
  setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), 3500)
}

let employeeRequest=0
async function loadEmployees() {
  const request=++employeeRequest
  const r = await api.employees()
  if(request!==employeeRequest)return
  if(batch.value?.revision!==r.meta.batch?.revision){
    check.value=null
    autoSelect.value=true
    filter.value="all"
    selected.value=[]
  }
  smtpReady.value=r.meta.smtpReady
  employees.value = r.employees
  dirty.value = false
  problem.value=''
  batch.value = r.meta.batch
  if(stage.value===1&&batch.value?.month===workMonth.value&&(!targetRun.value||targetRun.value===batch.value.payrollId))step(2)
  if(!batch.value){step(1);sendIds.value=[]}
  scheduled.value=r.meta.scheduled
  bcc.value = r.meta.bcc
  checkVersion.value++
  source.value = r.meta.source
  selected.value = selected.value.filter((id) => r.employees.some((e) => e.id === id && e.valid && (!e.lastStatus||e.lastStatus==="failed")))
}

async function boot() {
  booted.value=false
  try {
    const st = await api.authState()
    needPassword.value = st.needPassword
    loggedIn.value = st.loggedIn
    role.value=st.role||'admin'
    employeeId.value=st.employeeId||''
    employeeName.value=st.employeeName||''
    if(role.value==='employee'){tab.value='home';return}
    if(role.value==='hr'){
      workMonth.value=new Date(Date.now()+8*3600000).toISOString().slice(0,7)
      tab.value='home'
      return
    }
    tab.value='home'
    if (!st.needPassword || st.loggedIn){
      const current=new Date(Date.now()+8*3600000).toISOString().slice(0,7)
      const progress=await api.payrollProgress().catch(()=>[])
      workMonth.value=progress.find(m=>m.month<=current&&(!m.total||m.sent<m.total))?.month||current
      await loadEmployees()
    }
  } catch (e: any) {
    notify(e.message || '初始化失败', 'err')
  } finally {
    booted.value = true
  }
}

onMounted(boot)

function openLoadedPayroll(month:string){
  workMonth.value=month
  dirty.value=false
  step(1)
  batch.value=null
  navigate('send')
  notify('工资条已载入，请核对后发送')
}
function onPayrollPicked(r: { month: string; version: number; count: number }) {
  targetRun.value=''
  workMonth.value=r.month
  void loadEmployees().then(() =>
    notify(`已载入 ${r.month} 第 ${r.version} 版工资条（${r.count} 人），请核对后发送`),
  ).catch((e) => notify(e.message, 'err'))
}

async function onResolve() {
  if (preparing.value) return
  preparing.value = true
  try {
    let r = await api.resolveEmails()
    if (r.confirmationToken) {
      if (!confirm(`${r.changedCount} 人的收件邮箱或邮箱状态有变化。应用后，本批次需要重新核对，当前预约也会取消。继续应用？`)) return
      r = await api.resolveEmails(r.confirmationToken)
    }
    if (r.changedCount) await loadEmployees()
    const result = r.changedCount ? `已更新 ${r.changedCount} 人的收件信息` : '收件邮箱无变化'
    const appointment = r.appointmentCancelled ? '。原预约已取消，请重新预约' : ''
    const unmatched = r.unmatched ? `。仍有 ${r.unmatched} 人的邮箱待核对` : ''
    notify(result + appointment + unmatched, r.unmatched ? 'err' : 'ok')
  } catch (e: any) {
    notify(e.message, 'err')
  } finally {
    preparing.value = false
  }
}


async function prepare(ids:string[]=[],approve=false){
  const b=batch.value
  if(!b||preparing.value)return
  problem.value=''
  if(!b.month){
    problem.value='未识别到工资月份，请回到薪资核算重新生成工资条。'
    return
  }
  if(approve&&!confirm('确认本期全部员工的工资信息？此操作不会发送邮件。请在下一步设置预约时间。'))return
  preparing.value=true
  try{
    const list=[...ids]
    if(dirty.value){
      if(b.approved&&!confirm('更改工资信息将取消原有预约，是否继续？'))return
      const saved=await api.batch({...b,approve:false})
      await loadEmployees()
      if(batch.value?.revision!==saved.revision) throw Error('工资条已变化，请重新选择工资条')
    }
    const current=batch.value
    if(!current)throw Error('请先选择工资条')
    if(approve&&!current.approved){
      await api.batch({revision:current.revision,approve:true})
      await loadEmployees()
    }
    if(list.length){sendIds.value=list;step(4)}
  }catch(e:any){
    problem.value=e.message
    notify(e.message,'err')
  }finally{preparing.value=false}
}
function openSettings(){
  if(sendIds.value.length)backToReview()
  assist('settings')
}
async function refreshAfterSend(){
  selected.value=[]
  try{await loadEmployees()}
  catch{notify('刷新失败，请重新加载页面核实发送记录','err')}
}
async function reconcile(id: string, status: string) {
  if (!batch.value || !confirm('请确认已核对邮件服务器记录。标记未提交后将允许重新发送。')) return
  try {
    if(dirty.value)throw Error('请先保存修改后重新核对')
    let revision=batch.value.revision
    if(!batch.value.approved)revision=(await api.batch({revision,approve:true})).revision
    await api.reconcile(revision, id, status)
    await onSent()
  } catch (e: any) {
    notify(e.message, 'err')
  }
}
const bindTarget = computed(() => employees.value.find((e) => e.id === bindId.value) ?? null)

async function onSent() {
  backToReview()
  await refreshAfterSend()
  checkVersion.value++
}

async function doLogout() {
  await api.logout()
  employeeId.value=employeeName.value=''
  changingPassword.value=false
  employeeRequest++
  targetRun.value=profileTarget.value=''
  selected.value=[]
  batch.value = null
  sendIds.value = []
  previewId.value = null
  bindId.value = null
  returnToSend.value=false
  check.value=null
  step(1)
  loggedIn.value = false
  employees.value = []
}
</script>

<template>
  <LoginView
    v-if="booted && needPassword && !loggedIn"
    @success="boot"
  />

  <div v-else-if="booted" class="layout">
    <aside class="sidebar">
      <div class="brand"><img src="/favicon.svg" alt="" width="36" height="36"/>企务通</div>
      <nav aria-label="主导航">
        <template v-for="entry in visibleSections" :key="entry.id">
          <button :disabled="stage>=4" :class="{active:currentSection===entry.id}" :aria-current="currentSection===entry.id?'location':undefined" @click="navigate(entry.id)">
            <Icon :name="entry.icon"/>{{entry.title}}
          </button>
          <div v-if="entry.id==='contacts' && currentSection==='contacts'" class="nav-sub" role="group" aria-label="员工管理子导航">
            <button :disabled="stage>=4" :class="{active:contactsPage==='employees'}" :aria-current="contactsPage==='employees'?'page':undefined" @click="switchContactsPage('employees')"><Icon name="users" :size="15"/>员工档案</button>
            <button :disabled="stage>=4" :class="{active:contactsPage==='salary'}" :aria-current="contactsPage==='salary'?'page':undefined" @click="switchContactsPage('salary')"><Icon name="wallet" :size="15"/>薪资档案</button>
            <button :disabled="stage>=4" :class="{active:contactsPage==='quota'}" :aria-current="contactsPage==='quota'?'page':undefined" @click="switchContactsPage('quota')"><Icon name="calendar" :size="15"/>假期额度</button>
          </div>
          <div v-if="entry.id==='leave' && currentSection==='leave'" class="nav-sub" role="group" aria-label="审批子导航">
            <button :disabled="stage>=4" :class="{active:leaveKind==='leave'}" :aria-current="leaveKind==='leave'?'page':undefined" @click="switchLeaveKind('leave')"><Icon name="calendar" :size="15"/>请假</button>
            <button :disabled="stage>=4" :class="{active:leaveKind==='overtime'}" :aria-current="leaveKind==='overtime'?'page':undefined" @click="switchLeaveKind('overtime')"><Icon name="clock" :size="15"/>加班</button>
          </div>
          <div v-if="entry.id==='payroll' && currentSection==='payroll'" class="nav-sub" role="group" aria-label="薪资核算子导航">
            <button v-for="page in payrollCalcPages" :key="page.id"
              :disabled="stage>=4" :class="{active:payrollPage===page.id}" :aria-current="payrollPage===page.id?'page':undefined"
              @click="switchPayrollPage(page.id)"><Icon :name="page.icon" :size="15"/>{{page.title}}</button>
          </div>
          <div v-if="entry.id==='send' && currentSection==='send'" class="nav-sub" role="group" aria-label="工资条子导航">
            <button v-for="page in payrollPages.filter(x=>role==='admin'||x.id==='send'||(role==='finance'&&x.id==='history'))" :key="page.id"
              :disabled="stage>=4" :class="{active:tab===page.id}" :aria-current="tab===page.id?'page':undefined" @click="navigate(page.id)">
              <Icon :name="page.id" :size="15"/>{{page.title}}
            </button>
          </div>
          <div v-if="entry.id==='config' && currentSection==='config'" class="nav-sub" role="group" aria-label="设置子导航">
            <button v-for="page in settingsPages.filter(p=>p.id!=='review'||role==='admin')" :key="page.id"
              :disabled="stage>=4" :class="{active:settingsPage===page.id}" :aria-current="settingsPage===page.id?'page':undefined"
              @click="switchSettingsPage(page.id)"><Icon :name="page.icon" :size="15"/>{{page.title}}</button>
          </div>
        </template>
      </nav>
      <div class="account">
        <div class="account-identity">
          <strong v-if="employeeName" class="account-name" :title="employeeName">{{employeeName}}</strong>
          <span class="badge">{{role==='admin'?'管理员':role==='hr'?'人事':role==='employee'?'员工':'财务'}}</span>
        </div>
        <button v-if="employeeId" type="button" class="text-btn" @click="changingPassword=true">修改密码</button>
        <button v-if="needPassword" class="text-btn" @click="doLogout" title="退出登录"><Icon name="exit"/>退出</button>
      </div>
    </aside>
    <ChangePasswordDialog v-if="changingPassword" @close="changingPassword=false"
      @saved="changingPassword=false;notify('登录密码已修改')" />
    <main class="shell">
    <div class="guide-line" v-if="returnToSend&&(tab==='settings'||tab==='contacts')">
      <div><b>{{tab==='contacts'?'维护员工资料':'保存设置后回到工资条'}}</b>
      <p>{{tab==='contacts'?'先建部门，再填写员工的工号、姓名和邮箱。保存后系统会重新匹配。':'请先保存修改。配置发件邮箱后，建议用页面下方的测试邮件检查连接。'}}</p></div>
      <button class="btn" @click="navigate('send')">← 返回工资条</button>
    </div>
    <HomePanel v-model:month="workMonth" v-if="tab === 'home'" :role="role" :employee-id="employeeId" :employee-name="employeeName" @navigate="followTask" />
    <template v-else-if="tab === 'send'">
      <div class="walk" aria-label="工资条发送步骤">
        <span v-for="(label,i) in ['选择工资条','核对并发送','发送结果']" :key="label" :aria-current="visibleStage===i+1?'step':undefined" :class="{current:visibleStage===i+1,finished:visibleStage>i+1}"><i>{{visibleStage>i+1?'✓':i+1}}</i>{{label}}</span>
      </div>
      <template v-if="stage<=3">
      <div v-if="!smtpReady" class="setup-note"><Icon name="settings"/>还没设置发件邮箱。可以先选择工资条、预览和模拟，正式发送前再配置。<button v-if="role==='admin'" class="text-btn" @click="openSettings">去设置邮箱 →</button><span v-else>请联系管理员配置。</span></div>
      <template v-if="stage===1">
        <div v-if="batch&&(!targetRun||targetRun===batch.payrollId)" class="guide-line">
          <div><b>当前待发送：{{batch.month}} · {{batch.type}} · V{{batch.version}}</b>
            <p>可继续处理现有工资条，或在下方选择另一份已锁定工资条。</p></div>
          <button class="btn" @click="workMonth=batch.month||workMonth;step(2)">继续处理当前工资条 →</button>
        </div>
        <PayrollPicker :month="workMonth" :target="targetRun" @loaded="onPayrollPicked" @navigate="goToPayroll" @error="notify($event, 'err')" />
      </template>

      <template v-if="stage===2&&batch">
      <div v-if="!batch.month || dirty || missing.length || checkErrors.length || needsReview || allSent" class="guide-line" aria-live="polite">
        <div>
          <b v-if="!batch.month">工资条缺少月份，请回到薪资核算重新生成</b>
          <b v-else-if="dirty">请保存刚才的修改，系统会重新检查工资条</b>
          <b v-else-if="missing.length">请先补全 {{missing.length}} 人的邮箱</b>
          <b v-else-if="checkErrors.length">有 {{checkErrors.length}} 项问题需要修正</b>
          <b v-else-if="needsReview">请先核对上次结果未知的邮件</b>
          <b v-else-if="allSent">本期 {{employees.length}} 人的邮件均已被发件服务器接受，无需重复发送</b>
          <p v-if="!batch.month||dirty">工资月份以工资条为准，不能在此修改。</p>
          <p v-else-if="missing.length">可以逐人补邮箱，也可以到员工管理中新增或编辑员工。工号或姓名冲突时，请到员工管理修正员工资料。</p>
          <p v-else-if="checkErrors.length">查看下方红色提示，修改员工资料，或回到薪资核算调整档案后重新生成工资条。即使只发给部分员工，也需要整张工资条通过检查。</p>
          <p v-else-if="needsReview">请对照发件箱或服务器记录，在下方标记结果。无法确认时，请勿重复发送。</p>
          <p v-else-if="allSent">可前往「批次记录」查看记录，或重新选择工资条开始下一期。服务器接受不代表已经送达。</p>
        </div>
        <button class="btn primary" v-if="dirty" :disabled="preparing" @click="prepare()">保存并检查</button>
        <button class="btn primary" v-else-if="missing.length" @click="bindId=missing[0].id">为 {{missing[0].name}} 补邮箱</button>
        <button class="btn" v-else-if="checkErrors.length" @click="locateErrors">查看问题 ↓</button>
      </div>
      <div class="toolbar">
        <button class="btn sm" @click="step(1)">← 重新选择工资条</button>
        <b>{{source}}</b><span class="spacer"/>
      </div>
      <section class="card batch">
        <div v-if="problem" role="alert" class="alerts">{{problem}}</div>
        <div v-if="!batch.month && !problem" class="alerts" role="alert">未识别到工资月份，请回到薪资核算重新生成工资条。</div>
        <div v-else-if="dirty" class="mini muted">点击上方「保存并检查」后继续。</div>
        <CheckPanel v-else @checked="checked" :version="checkVersion" @error="notify($event,'err')"/>
        <div v-for="e in employees.filter((x) => x.lastStatus === 'unknown')" :key="e.id" class="toolbar">
          {{ e.name }} · {{ e.email }} 提交结果未知
          <button class="btn sm" @click="reconcile(e.id, 'success')">已核实提交</button>
          <button class="btn sm" @click="reconcile(e.id, 'failed')">已核实未提交</button>
          <button class="text-btn" @click="navigate('history')">前往批次记录</button>
        </div>
      </section>
      </template>
      <template v-if="stage===2&&batch&&check?.ok&&!dirty&&batch.month">
      <div v-if="source" class="metrics">
        <button v-for="m in metrics" :key="m.key" :class="[m.key,{chosen:filter===m.key&&filter!=='all'}]" :disabled="!source" @click="showRows(m.key)">
          <i><Icon :name="m.icon" :size="23"/></i>
          <span>{{m.title}}<strong>{{m.count}}<small>人</small></strong></span>
        </button>
      </div>
      <p v-if="problem" class="alerts" role="alert">{{problem}}</p>
      <EmployeeTable v-model:status="filter" :busy="preparing"
        v-model:selected="selected"
        :employees="employees"
        @preview="preview($event)"
        @send-one="prepare([$event])"
        @send-selected="prepare($event)"
        @bind="bindId = $event"
        @resolve="onResolve"
      />
      <details class="card later" :open="scheduleOpen" @toggle="scheduleOpen=($event.target as HTMLDetailsElement).open">
        <summary>预约发送全部员工（可选）<template v-if="scheduled"> · 已预约<span v-if="!scheduleOpen"> {{ formatBeijingTime(scheduled) }}（北京时间）</span></template></summary>
        <p>预约按整张工资条发送，不使用上面的勾选名单。发件服务器已接受的邮件会自动跳过。</p>
        <p v-if="!smtpReady">配置发件邮箱后才能预约。
          <button v-if="role==='admin'" class="text-btn" @click="openSettings">去邮件设置 →</button>
          <span v-else>请联系管理员配置。</span>
        </p>
        <button v-if="smtpReady&&(!batch.approved||dirty)" class="btn" @click="prepare([],true)">核对全员信息并设置预约</button>
      <SchedulePanel
        v-if="batch?.approved && !dirty"
        :key="batch.revision"
        :revision="batch.revision"
        :smtp-ready="smtpReady"
        @scheduled="scheduled=$event"
        @done="onSent"
        @error="notify($event, 'err')"
      />
      </details>
      </template>
      </template>
    <SendDialog :can-configure="role==='admin'"
      v-if="sendIds.length && batch"
      :batch="batch" :bcc="bcc" :smtp-ready="smtpReady"
      @settings="openSettings"
      :key="sendIds.join(',')+'-'+retryCount"
      @stage="step"
      @retry="retry"
      @refresh="refreshAfterSend"
      :ids="sendIds"
      :employees="employees"
      @fix="backToReview" @close="adjustRecipients"
      @done="onSent"
      @error="notify($event, 'err')"
    />

    </template>

    <MyAttendance v-else-if="tab==='myattendance'" />
    <LeavePanel v-else-if="tab==='leave'" :key="leaveKind" :kind="leaveKind" :role="role" :employee-id="employeeId"
      :initial-page="leavePage" @open-attendance="openAttendanceMonth" />
    <HistoryPanel v-else-if="tab === 'history'" @error="notify($event, 'err')" />
    <AuditPanel v-else-if="tab === 'audit'" @error="notify($event, 'err')" />
    <AttendancePanel :guided="guided" :can-pay="role!=='hr'" @month="workMonth=$event" @payroll="followTask('payroll')" :initial-month="workMonth" :readonly="role==='finance'" :role="role" v-else-if="tab === 'attendance'" />
    <PayrollPanel @month="workMonth=$event" :initial-month="workMonth" :initial-run-id="payrollTarget" :page="payrollPage" @update:page="payrollPage=$event" v-else-if="tab === 'payroll'" @loaded="openLoadedPayroll" @attendance="followTask('attendance')" />
    <template v-else-if="tab === 'contacts'">
      <ContactsPanel :can-manage-login="role==='admin'" v-if="contactsPage==='employees'" :month="workMonth" :can-pay="role!=='employee'" @profile="openProfile" :readonly="role==='finance'" @changed="role!=='hr' && loadEmployees()" />
      <EmployeeQuotaPanel v-else-if="contactsPage==='quota'" :role="role" />
      <PayrollPanel v-else only-profiles :target="profileTarget" @month="workMonth=$event" :initial-month="workMonth" @attendance="followTask('attendance')" />
    </template>
    <template v-else-if="tab === 'config'">
      <PenaltyRulesSettings v-if="settingsPage === 'penalty'" />
      <AnnualLeaveQuota v-else-if="settingsPage === 'annual'" :role="role" />
      <OvertimeConfig v-else-if="settingsPage === 'overtime'" :role="role" />
      <PayrollReviewSettings v-else-if="settingsPage==='review' && role==='admin'" />
      <LeavePaySettings v-else />
    </template>
    <SettingsPanel
      v-else-if="tab === 'settings'"
      @error="notify($event, 'err')"
      @saved="loadEmployees(); notify('设置已保存，请回到「工资条」核对并发送')"
    />

    </main>
    <PreviewModal v-if="previewId" :id="previewId" @close="previewId = null" />
    <BindEmailModal
      v-if="bindTarget"
      :employee="bindTarget"
      @close="bindId = null"
      @done="bindId = null; loadEmployees()"
      @error="notify($event, 'err')"
    />
    <div class="toast-wrap" aria-live="polite">
      <div v-for="t in toasts" :key="t.id" class="toast" :class="t.kind">{{ t.text }}</div>
    </div>
  </div>
</template>
