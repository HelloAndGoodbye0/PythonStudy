<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import Icon from './components/Icon.vue'
import HomePanel from './components/HomePanel.vue'
import HistoryPanel from './components/HistoryPanel.vue'
import { api, type Batch } from './api'
import type { CheckReport, EmployeeSummary, LogEntry } from '../shared/types'
import LoginView from './components/LoginView.vue'
import PayrollPicker from './components/PayrollPicker.vue'
import EmployeeTable from './components/EmployeeTable.vue'
import PreviewModal from './components/PreviewModal.vue'
import SendDialog from './components/SendDialog.vue'
import LogPanel from './components/LogPanel.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import AttendancePanel from './components/AttendancePanel.vue'
import PayrollPanel from './components/PayrollPanel.vue'
import ContactsPanel from './components/ContactsPanel.vue'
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
function openProfile(id:string){
  navigate('payroll')
  profileTarget.value=id
}
const targetRun=ref('')
function followTask(id:Tab,runId?:string){
  navigate(id)
  guided.value=true
  if(id==='send'){
    targetRun.value=runId||''
    if(!runId||batch.value?.payrollId!==runId)step(1)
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
    if(!batchId||batch.value?.id!==batchId)throw Error('工资表已变化，请返回工资表重新核对')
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
const monthInput=ref<HTMLInputElement|null>(null)
const scheduleOpen=ref(false)
const scheduled=ref<string|null>(null)
const problem=ref('')

const batch = ref<Batch | null>(null)
const bcc = ref('')
type Tab = 'home' | 'attendance' | 'payroll' | 'history' | 'send' | 'logs' | 'contacts' | 'settings'

const booted = ref(false)
const needPassword = ref(false)
const loggedIn = ref(false)
const tab = ref<Tab>('home')
const employees = ref<EmployeeSummary[]>([])
const source = ref<string | null>(null)
const logs = ref<LogEntry[]>([])
const selected = ref<string[]>([])
const previewId = ref<string | null>(null)
const bindId = ref<string | null>(null)
const sendIds = ref<string[]>([])
/** 递增即触发体检面板重新检查（导入 / 清空 / 发送后） */
const checkVersion = ref(0)
const toasts = ref<{ id: number; text: string; kind: 'ok' | 'err' }[]>([])


const role=ref('admin')
const workMonth=ref(new Date(Date.now()+8*3600000).toISOString().slice(0,7))
const sections = [
  {id:'home',title:'工作台',icon:'home'},
  {id:'contacts',title:'员工管理',icon:'users'},
  {id:'attendance',title:'考勤管理',icon:'clock'},
  {id:'payroll',title:'薪资管理',icon:'wallet'},
  {id:'send',title:'工资发送',icon:'send'},
] as const
const currentSection = computed(() => ['home', 'contacts', 'attendance', 'payroll'].includes(tab.value) ? tab.value : 'send')
const payrollPages = [
  {id:'send',title:'发送工资条'},
  {id:'logs',title:'发送日志'},
  {id:'history',title:'批次与审计'},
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
  profileTarget.value=''
  if(id==='send'&&!dirty.value&&batch.value?.month!==workMonth.value)step(1)
  if(role.value!=='admin' && ['settings','history'].includes(id)){notify('请联系管理员处理','err');return}
  tab.value=id
  if(id==='send')returnToSend.value=false
  if(id==='send'&&!sendIds.value.length&&!dirty.value){
    check.value=null
    loadEmployees().catch(e=>notify(e.message,'err'))
  }
  if(id==='logs') loadLogs().catch(e=>notify(e.message,'err'))
  window.scrollTo(0,0)
}
async function editTemplate(){
  assist('settings')
  await nextTick()
  document.getElementById('template-editor')?.scrollIntoView()
}
function preview(id:string){
  if(dirty.value){notify('请先保存月份和工资类型，再预览或测试','err');return}
  previewId.value=id
}
function showRows(key:string){
  selected.value=[]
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

async function loadLogs() {
  logs.value = (await api.logs()).logs
}

async function boot() {
  booted.value=false
  try {
    const st = await api.authState()
    needPassword.value = st.needPassword
    loggedIn.value = st.loggedIn
    role.value=st.role||'admin'
    if(role.value==='hr'){
      workMonth.value=new Date(Date.now()+8*3600000).toISOString().slice(0,7)
      tab.value='contacts'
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
  try {
    const r = await api.resolveEmails()
    await loadEmployees()
    if (r.unmatched) notify(`仍有 ${r.unmatched} 人未匹配到邮箱`, 'err')
    else notify('已用通讯录重新匹配邮箱')
  } catch (e: any) {
    notify(e.message, 'err')
  }
}


async function prepare(ids:string[]=[],approve=false){
  const b=batch.value
  if(!b||preparing.value)return
  problem.value=''
  if(!b.month){
    problem.value='未识别到工资月份，请先选择所属月份。'
    monthInput.value?.focus()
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
      if(batch.value?.revision!==saved.revision) throw Error('工资表已变化，请重新选择员工')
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
  try{await Promise.all([loadEmployees(),loadLogs()])}
  catch{notify('刷新失败，请重新加载页面核实发送记录','err')}
}
async function reconcile(id: string, status: string) {
  if (!batch.value || !confirm('请确认已核对邮件服务器记录。标记未提交后将允许重新发送。')) return
  try {
    if(dirty.value)throw Error('请先保存月份修改后重新核对')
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
  logs.value = []
}
</script>

<template>
  <LoginView
    v-if="booted && needPassword && !loggedIn"
    @success="boot"
  />

  <template v-else-if="booted">

    <header class="topbar">
      <div class="shell">
        <div class="brand"><img src="/favicon.svg" alt="" width="36" height="36"/>薪勤</div>
        <nav aria-label="主导航">
          <button v-for="entry in sections.filter(x=>role!=='hr'||['contacts','attendance'].includes(x.id))"  :disabled="stage>=4" :key="entry.id" :class="{active:currentSection===entry.id}" :aria-current="currentSection===entry.id?'location':undefined" @click="navigate(entry.id)">
            <Icon :name="entry.icon"/>{{entry.title}}
          </button>
        </nav>
        <div class="account">
          <button v-if="needPassword" class="text-btn" @click="doLogout" title="退出登录"><Icon name="exit"/>退出</button>
        </div>
      </div>
    </header>
    <main class="shell">
      <div class="page-title">
        <span class="badge">{{role==='admin'?'管理员':role==='hr'?'人事':'财务'}}</span><h1>{{sections.find(x=>x.id===currentSection)?.title}}</h1>
        <span><Icon name="calendar" :size="16"/>{{tab==='send'&&stage!==1?batch?.month:workMonth}} · 工作月份</span>
      </div>
      <nav v-if="currentSection==='send'" class="payroll-nav" aria-label="工资发送子导航">
        <button v-for="page in payrollPages.filter(x=>role==='admin'||['send','logs'].includes(x.id))"  :key="page.id" :disabled="stage>=4"
          :aria-current="tab===page.id?'page':undefined" @click="navigate(page.id)">
          <Icon :name="page.id" :size="16"/>{{page.title}}
        </button>
      </nav>
    <div class="guide-line" v-if="returnToSend&&(tab==='settings'||tab==='contacts')">
      <div><b>{{tab==='contacts'?'维护员工资料':'保存设置后回到工资发送'}}</b>
      <p>{{tab==='contacts'?'先建部门，再填写员工的工号、姓名和邮箱。保存后系统会重新匹配。':'请先保存修改。配置发件邮箱后，建议用页面下方的测试邮件检查连接。'}}</p></div>
      <button class="btn" @click="navigate('send')">← 返回工资发送</button>
    </div>
    <HomePanel v-model:month="workMonth" v-if="tab === 'home'" @navigate="followTask" />
    <template v-else-if="tab === 'send'">
      <div class="walk" aria-label="工资发送步骤">
        <span v-for="(label,i) in ['选择工资条','核对并发送','发送结果']" :key="label" :aria-current="visibleStage===i+1?'step':undefined" :class="{current:visibleStage===i+1,finished:visibleStage>i+1}"><i>{{visibleStage>i+1?'✓':i+1}}</i>{{label}}</span>
      </div>
      <template v-if="stage<=3">
      <div v-if="!smtpReady" class="setup-note"><Icon name="settings"/>还没设置发件邮箱。可以先选择工资条、预览和模拟，正式发送前再配置。<button v-if="role==='admin'" class="text-btn" @click="openSettings">去设置邮箱 →</button><span v-else>请联系管理员配置。</span></div>
      <template v-if="stage===1">
        <div v-if="batch&&(!targetRun||targetRun===batch.payrollId)" class="guide-line">
          <div><b>当前待发送：{{batch.month}} · {{batch.type}} · V{{batch.version}}</b>
            <p>可继续处理现有工资表，或在下方选择另一份已锁定工资条替换。</p></div>
          <button class="btn" @click="workMonth=batch.month||workMonth;step(2)">继续处理当前工资表 →</button>
        </div>
        <PayrollPicker :month="workMonth" @loaded="onPayrollPicked" @navigate="navigate('payroll')" @error="notify($event, 'err')" />
      </template>

      <template v-if="stage===2&&batch">
      <div class="guide-line" aria-live="polite">
        <div>
          <b v-if="!batch.month">请先选择工资所属月份</b>
          <b v-else-if="dirty">请保存刚才的修改，系统会重新检查工资表</b>
          <b v-else-if="missing.length">请先补全 {{missing.length}} 人的邮箱</b>
          <b v-else-if="checkErrors.length">有 {{checkErrors.length}} 项问题需要修正</b>
          <b v-else-if="needsReview">请先核对上次结果未知的邮件</b>
          <b v-else-if="allSent">本期 {{employees.length}} 人的邮件均已被发件服务器接受，无需重复发送</b>
          <b v-else>请核对 {{batch.month}} 的工资月份、人数和实发合计</b>
          <p v-if="!batch.month||dirty">所属月份以工资表为准。正常发放保留默认版本即可。</p>
          <p v-else-if="missing.length">可以逐人补邮箱，也可以到员工管理中新增或编辑员工。工号或姓名冲突时，请到员工管理修正员工资料。</p>
          <p v-else-if="checkErrors.length">查看下方红色提示，修改员工资料，或回到薪资管理调整档案后重新生成工资条。即使只发给部分员工，也需要整张表通过检查。</p>
          <p v-else-if="needsReview">请对照发件箱或服务器记录，在下方标记结果。无法确认时，请勿重复发送。</p>
          <p v-else-if="allSent">可前往「批次与审计」查看记录，或重新选择工资条开始下一期。服务器接受不代表已经送达。</p>
          <p v-else>展开「工资对比」查看人员和金额变化。确认无误后，在下方核对收件人，默认仅勾选待发送员工。</p>
        </div>
        <button class="btn primary" v-if="!batch.month" @click="monthInput?.focus()">选择月份</button>
        <button class="btn primary" v-else-if="dirty" :disabled="preparing" @click="prepare()">保存并检查</button>
        <button class="btn primary" v-else-if="missing.length" @click="bindId=missing[0].id">为 {{missing[0].name}} 补邮箱</button>
        <button class="btn" v-else-if="checkErrors.length" @click="locateErrors">查看问题 ↓</button>
        <button v-else-if="allSent&&!needsReview" class="btn" @click="navigate('logs')">查看发送记录</button>
      </div>
      <div class="toolbar">
        <button class="btn sm" @click="step(1)">← 重新选择工资条</button>
        <b>{{source}}</b><span class="spacer"/>
        <button class="text-btn" @click="assist('contacts')">员工管理</button>
        <button v-if="role==='admin'" class="text-btn" @click="editTemplate">编辑工资条模板</button>
      </div>
      <section class="card batch">
        <div class="toolbar">
          <label>工资月份 <input ref="monthInput" :disabled="!!batch.payrollId" type="month" v-model="batch.month" @input="dirty=true;problem=''" /></label>
          <label>工资类型
            <select :disabled="!!batch.payrollId" v-model="batch.type" @change="dirty=true">
              <option v-for="t in ['月度工资','年终奖金','绩效奖金','补发工资']" :key="t">{{t}}</option>
            </select>
          </label>
          <span v-if="batch.payrollId">已绑定工资条 V{{batch.version}}，更正请到薪资管理生成新版</span>
          <details v-else>
            <summary>更正版本 · V{{batch.version}}</summary>
            <label>仅更正重发时增加版本 <input type="number" min="1" style="width:70px" v-model.number="batch.version" @input="dirty=true"/></label>
          </details>

          <span class="spacer"/>
          <span class="mini muted">密送邮箱 · {{bcc||'无'}}</span>
        </div>
        <div v-if="problem" role="alert" class="alerts">{{problem}}</div>
        <div v-if="!batch.month" class="alerts" role="alert">{{problem||'未识别到月份，请选择本次工资所属月份。'}}</div>
        <div v-else-if="dirty" class="mini muted">点击上方「保存并检查」后继续。</div>
        <CheckPanel v-else @checked="checked" :version="checkVersion" @error="notify($event,'err')"/>
        <div v-for="e in employees.filter((x) => x.lastStatus === 'unknown')" :key="e.id" class="toolbar">
          {{ e.name }} · {{ e.email }} 提交结果未知
          <button class="btn sm" @click="reconcile(e.id, 'success')">已核实提交</button>
          <button class="btn sm" @click="reconcile(e.id, 'failed')">已核实未提交</button>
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
        <summary>预约发送全部员工（可选）{{scheduled?' · 已预约 '+new Date(scheduled).toLocaleString('zh-CN'):''}}</summary>
        <p>预约按整张工资表发送，不使用上面的勾选名单。发件服务器已接受的邮件会自动跳过。</p>
        <button v-if="!batch.approved||dirty" class="btn" @click="prepare([],true)">核对全员信息并设置预约</button>
      <SchedulePanel
        v-if="batch?.approved && !dirty"
        :key="batch.revision"
        :revision="batch.revision"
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

    <HistoryPanel v-else-if="tab === 'history'" @error="notify($event, 'err')" />
    <LogPanel v-else-if="tab === 'logs'" :batch-id="batch?.id" @retry="retry" :logs="logs" @refresh="loadLogs" @error="notify($event, 'err')" />
    <AttendancePanel :guided="guided" :can-pay="role!=='hr'" @month="workMonth=$event" @payroll="followTask('payroll')" :initial-month="workMonth" :readonly="role==='finance'" v-else-if="tab === 'attendance'" />
    <PayrollPanel :target="profileTarget" @month="workMonth=$event" :initial-month="workMonth" v-else-if="tab === 'payroll'" @loaded="openLoadedPayroll" @attendance="followTask('attendance')" />
    <ContactsPanel :month="workMonth" :can-pay="role!=='hr'" @profile="openProfile" :readonly="role==='finance'" v-else-if="tab === 'contacts'" @changed="role!=='hr' && loadEmployees()"  />
    <SettingsPanel
      v-else
      @error="notify($event, 'err')"
      @saved="loadEmployees(); notify('设置已保存，请回到「发送工资条」选择员工')"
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
  </template>
</template>
