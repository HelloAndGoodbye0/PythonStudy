<script setup lang="ts">
import RecipientReview from './RecipientReview.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { api, req } from '../api'
import { adjustmentNameError, validAdjustmentName } from '../../shared/payroll'
import { splitItems, profileFor, METHODS, deductionAmountCents, type PayrollRow, type PayrollRun, type SalaryProfile } from '../../shared/salary'
import { leaveDurationText, leavePayText } from '../../shared/leavePay'
import type { View as AttendanceView } from '../../shared/attendance'
import type { Contact } from '../../shared/types'
import SalaryProfileEditor from './SalaryProfileEditor.vue'
import InsuranceSettings from './InsuranceSettings.vue'
import {applyPolicy,policyFor,type Policy} from '../../shared/insurance'
const policies=ref<Policy[]>([])
function previewDeductions(p:SalaryProfile){
 try{return applyPolicy(p,policyFor(policies.value,month.value))}
 catch{return null}
}
import Icon from './Icon.vue'

type PayrollPage = 'generate' | 'insurance' | 'history'
type Page = 'profiles' | PayrollPage
const recipientReview = ref<InstanceType<typeof RecipientReview>>()
const busy = ref(false)
const error = ref('')
const message = ref('')
const profiles = ref<SalaryProfile[]>([])
const contacts = ref<Contact[]>([])
const months = ref<string[]>([])
const runs = ref<PayrollRun[]>([])
const reviewRequired = ref(false)
const props=defineProps<{initialMonth?:string;initialRunId?:string;target?:string;onlyProfiles?:boolean;page?:PayrollPage}>()
const emit = defineEmits<{ (e:'attendance'):void; (e: 'loaded',month:string): void; (e:'month',month:string):void; (e:'update:page',page:PayrollPage):void }>()
const page=computed<Page>({
  get:()=>props.onlyProfiles?'profiles':props.page||'generate',
  set:(value)=>{if(value!=='profiles')emit('update:page',value)}
})
const calcTitles:Record<PayrollPage,string>={generate:'月度工资核算',insurance:'社保与自定义扣款',history:'工资条管理'}
const calcHints:Record<PayrollPage,string>={
  generate:'锁定考勤后核算工资，核对并锁定工资条后即可发送',
  insurance:'公司统一扣款与个人例外，修改后需重新核算草稿',
  history:'查看和导出各月工资条。草稿可删除，已锁定的版本可载入待发送区。'
}
const calcPage=computed<PayrollPage>(()=>page.value==='profiles'?'generate':page.value)
const month = ref('')
const run = ref<PayrollRun | null>(null)
const attendance = ref<AttendanceView | null>(null)
const leavePayConfigured = ref(false)
const attendanceLoading = ref(false)
const attendanceError = ref('')
let attendanceRequest = 0

const yuan = (cents: number) => (cents / 100).toFixed(2)
const displayYuan=(value:string)=>Number(value).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})
const money = (cents: number) => (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const query = ref('')
const department = ref('')
const status = ref('')
const newFor = ref('')
const pageNo = ref(1)
const size = 12
const slip = ref<HTMLDialogElement>()
const selectedId = ref('')
const selected = computed(()=>run.value?.rows.find(r=>r.employeeId===selectedId.value))
const index = computed(()=>run.value?.rows.findIndex(r=>r.employeeId===selectedId.value)??-1)
function showSlip(id:string){
  selectedId.value=id
  error.value=message.value=''
  if(!slip.value?.open) slip.value?.showModal()
  slip.value?.querySelector('.slip-body')?.scrollTo(0,0)
}
const historyFor = ref('')
const profileHistory = ref<SalaryProfile[]>([])
const historyBusy = ref(false)
const editor = ref<{ contact: Contact; profile: SalaryProfile | null; mode: 'create' | 'edit' } | null>(null)
const adjustForm = ref({ employeeId: '', key: '', amount: '', reason: '' })
const monthRuns = computed(() => runs.value.filter((r) => r.month === month.value))

const exporting=ref('')
async function exportExcel(period:PayrollRun, employee?:PayrollRow){
  if(exporting.value || busy.value)return
  exporting.value=period.id
  error.value=''
  try{
    const query=new URLSearchParams({updatedAt:period.updatedAt})
    if(employee)query.set('employeeId',employee.employeeId)
    const res=await fetch('/api/payroll/runs/'+encodeURIComponent(period.id)+'/export?'+query)
    if(!res.ok)throw Error((await res.json().catch(()=>null))?.error||'导出失败，请刷新后重试')
    const url=URL.createObjectURL(await res.blob())
    const link=document.createElement('a')
    link.href=url
    link.download=[period.month,'工资条','V'+period.version,period.status==='locked'?'已锁定':'草稿',employee?.empNo].filter(Boolean).join('-')+'.xlsx'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(url),30000)
  }catch(e:any){error.value=e.message}
  finally{exporting.value=''}
}
const groups=computed(()=>{
  if(!selected.value)return []
  const {income,deduction}=splitItems(selected.value)
  return [{title:'收入明细',items:income},{title:'扣款明细',items:deduction}]
})
function profileOf(contact: { id: string }) {
  return profileFor(profiles.value,contact.id,month.value)
}
function deductionTotal(p:SalaryProfile){
  const items=previewDeductions(p)
  if(!items)return '需核对个人例外'
  if(items.some(d=>d.mode==='baseRate'&&!d.personalBaseCents))return '待补个人基数'
  return money(items.reduce((n,d)=>n+deductionAmountCents(d),0))
}
function deductionDetail(p:SalaryProfile){
  const items=previewDeductions(p)
  if(!items)return '公司项目计算方式已变更，请编辑个人例外'
  return items.map(d=>{
    if(d.mode==='baseRate'&&!d.personalBaseCents)return d.key+' 待补个人基数'
    const basis=d.mode==='baseRate'?'（个人基数 '+money(d.personalBaseCents!)+' 元 × '+d.rate+'%）':''
    return d.key+' '+money(deductionAmountCents(d))+' 元'+basis
  }).join('、')
}
function incomesOf(p: SalaryProfile) {
  return (p.incomes ?? []).filter((d) => d.key && d.amountCents > 0)
}
function incomeTotal(p: SalaryProfile) {
  return incomesOf(p).reduce((n, d) => n + d.amountCents, 0)
}
function incomeDetail(p: SalaryProfile) {
  return incomesOf(p).map((d) => `${d.key} ${money(d.amountCents)} 元`).join('、')
}
function incomeSummary(p: SalaryProfile) {
  const list = incomesOf(p)
  if (!list.length) return null
  return {
    first: `${list[0].key} ${money(list[0].amountCents)}`,
    more: list.length > 1 ? `等 ${list.length} 项` : '',
  }
}
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return contacts.value.filter((c) => {
    const set = !!profileOf(c)
    return (
      (!department.value || c.department === department.value) &&
      (!status.value || (status.value === 'set' ? set : !set)) &&
      [c.name, c.empNo, c.department, c.email].some((v) => v?.toLowerCase().includes(term))
    )
  })
})
const tabs = computed(() => [
  { id: '', label: '全部员工', count: contacts.value.length },
  { id: 'set', label: '已建档案', count: contacts.value.filter((c) => !!profileOf(c)).length },
  { id: 'unset', label: '待建档案', count: contacts.value.filter((c) => !profileOf(c)).length },
])
const departments = computed(() => [...new Set(contacts.value.map((c) => c.department).filter(Boolean))])
const summary = computed(() => attendance.value?.analysis.summary ?? [])
const missingProfiles = computed(() => summary.value.filter((a) => !profileFor(profiles.value,a.id,month.value)))
const excluded=computed(()=>contacts.value.filter(c=>c.active&&!summary.value.some(a=>a.id===c.id)))
const zeroDays=computed(()=>summary.value.filter(a=>!a.expected).map(a=>a.name))
const totals = computed(() => ({
  people: summary.value.length,
  expected: summary.value.reduce((n, a) => n + a.expected, 0),
  present: summary.value.reduce((n, a) => n + a.present, 0),
  pending: summary.value.reduce((n, a) => n + a.pending, 0),
}))
const pendingLeaveSync = computed(() => attendance.value?.pendingLeaveSync ?? 0)
const requiresLeavePay = computed(() => !!attendance.value?.period.approvedLeaves?.length && !leavePayConfigured.value)
const readyToGenerate = computed(() =>
  !!attendance.value?.period.locked && attendance.value.period.month === month.value &&
  !attendanceLoading.value && !pendingLeaveSync.value && !requiresLeavePay.value &&
  !missingProfiles.value.length && !zeroDays.value.length)

watch([query, department, status], () => (pageNo.value = 1))
watch(month, () => {
 pageNo.value=1
 if(month.value)emit('month',month.value)
 if(props.onlyProfiles)return
 if(run.value?.month!==month.value)run.value=latestRun()
 adjustForm.value={employeeId:'',key:'',amount:'',reason:''}
 void loadAttendance()
})
watch(contacts, (list) => { if (!newFor.value && list.length) newFor.value = list[0].id })

async function loadAttendance() {
  const request = ++attendanceRequest
  const target = month.value
  attendance.value = null
  attendanceError.value = ''
  attendanceLoading.value = !!target
  if (!target) return
  try {
    const value = await req<AttendanceView>('/api/attendance/' + target)
    if (request === attendanceRequest && target === month.value) attendance.value = value
  } catch {
    if (request === attendanceRequest && target === month.value) attendanceError.value = '读取本月考勤失败，请重试。'
  } finally {
    if (request === attendanceRequest) attendanceLoading.value = false
  }
}

function changeProfileMonth(event:Event){
  const input=event.target as HTMLInputElement
  if(input.value&&input.validity.valid)month.value=input.value
  else input.value=month.value
}
const existingDraft = computed(() => monthRuns.value.find(r => r.status === 'draft'))

async function handlePayrollError(e: any) {
  if (e.status === 409 || e.status === 404) {
    slip.value?.close()
    selectedId.value = ''
    adjustForm.value = { employeeId: '', key: '', amount: '', reason: '' }
    await load()
    if (error.value) {
      error.value = e.message + '。列表刷新失败，请重新加载页面'
      return
    }
    error.value = e.message.replace(/，请刷新.*$/, '') + '。列表已刷新，请重新核对'
    return
  }
  error.value = e.message
}

function latestRun(){
  return [...monthRuns.value].sort((a,b)=>b.version-a.version)[0]??null
}
function editForMonth(id:string){
 const contact=contacts.value.find(c=>c.id===id)
 if(!contact){error.value='未找到员工，请刷新后重试';return}
 const current=profileFor(profiles.value,id,month.value)
 startEditor(contact,current?'edit':'create',current??null)
}
async function load() {
  busy.value = true
  error.value = message.value = ''
  try {
    const [p, c, m, r, insurance, leavePay] = await Promise.all([
      api.payrollProfiles(),
      props.onlyProfiles ? {months:[]} : api.payrollMonths(),
      props.onlyProfiles ? {runs:[]} : api.payrollRuns(),
      api.contacts(),req<Policy[]>("/api/payroll/insurance"),
      props.onlyProfiles ? null : req('/api/payroll/leave-pay'),
    ])
    leavePayConfigured.value=!!leavePay
    policies.value=insurance
    profiles.value = p.profiles
    months.value = c.months
    reviewRequired.value = 'reviewRequired' in m && m.reviewRequired
    runs.value = m.runs
    contacts.value = r.contacts
    const refreshAttendance=!!month.value
    if(!month.value)month.value=props.initialMonth||months.value[0]||''
    const selectedRunId = refreshAttendance ? run.value?.id : props.initialRunId
    run.value=monthRuns.value.find(item=>item.id===selectedRunId) ?? latestRun()
    if (!newFor.value && r.contacts.length) newFor.value = r.contacts[0].id
    if(refreshAttendance&&!props.onlyProfiles)await loadAttendance()
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

function startEditor(contact: Contact, mode: 'create' | 'edit', profile: SalaryProfile | null = profileOf(contact) ?? null) {
  error.value = message.value = ''
  editor.value = { contact, profile, mode }
}
function addProfile() {
  const contact = contacts.value.find((c) => c.id === newFor.value) || contacts.value[0]
  if (!contact) return
  const current = profileOf(contact)
  startEditor(contact, current ? 'edit' : 'create', current ?? null)
}
async function saveProfile(body: Record<string, unknown>) {
  if (!editor.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    await api.savePayrollProfile(body)
    const target = editor.value.contact
    editor.value = null
    profiles.value = (await api.payrollProfiles()).profiles
    message.value = `已保存 ${target.name} 的薪资档案。已有草稿需重新核算后生效`
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
async function removeProfile(p: SalaryProfile) {
  if (!confirm(`删除 ${p.name} ${p.effectiveFrom} 生效的薪资档案？`)) return
  try {
    await api.removePayrollProfile(p.employeeId, p.effectiveFrom)
    profiles.value = (await api.payrollProfiles()).profiles
    if (historyFor.value === p.employeeId) historyFor.value = ''
  } catch (e: any) {
    error.value = e.message
  }
}
async function toggleHistory(contact: Contact) {
  if (historyFor.value === contact.id) {
    historyFor.value = ''
    return
  }
  historyFor.value = contact.id
  profileHistory.value = []
  historyBusy.value = true
  error.value = message.value = ''
  try {
    profileHistory.value = (await api.payrollProfileHistory(contact.id)).history
  } catch (e: any) {
    error.value = e.message
  } finally {
    historyBusy.value = false
  }
}

async function generate(newVersion = false) {
  if (busy.value || !readyToGenerate.value) return
  const target = month.value
  const excludedEmployees = excluded.value
  const draft = !newVersion && run.value?.month === target && run.value.status === 'draft' ? run.value : undefined
  busy.value = true
  error.value = message.value = ''
  try {
    if (excludedEmployees.length && !confirm('确认跳过以下在职员工？\n' + excludedEmployees.map(c=>c.empNo+' '+c.name).join('、'))) return
    const next = await api.generatePayroll(target, newVersion, excludedEmployees.map(c=>c.id), draft)
    if (month.value === target && next.month === target && page.value === 'generate') {
      run.value = next
      message.value = next.reused
        ? `已重新核算 ${next.month} 第 ${next.version} 版草稿，请核对金额`
        : `已生成 ${next.month} 第 ${next.version} 版草稿`
    }
    runs.value = (await api.payrollRuns()).runs
    if (month.value !== target && page.value === 'generate') run.value = latestRun()
  } catch (e: any) {
    if (month.value === target) await handlePayrollError(e)
  } finally {
    busy.value = false
  }
}
async function deleteDraft(draft: PayrollRun) {
  if (draft.status !== 'draft' || busy.value || exporting.value) return
  const label = `${draft.month} 第 ${draft.version} 版草稿（${draft.rows.length} 人）`
  if (!confirm(`确定删除 ${label}？\n该版工资明细和调整记录将一并删除，无法恢复。考勤和薪资档案会保留。`)) return
  busy.value = true
  error.value = message.value = ''
  try {
    await api.deletePayrollDraft(draft.id, draft.updatedAt)
    runs.value = runs.value.filter(item => item.id !== draft.id)
    if (run.value?.id === draft.id) {
      run.value = latestRun()
      adjustForm.value = { employeeId: '', key: '', amount: '', reason: '' }
    }
    message.value = '已删除 ' + label
  } catch (e: any) {
    await handlePayrollError(e)
  } finally {
    busy.value = false
  }
}
async function openRun(id: string) {
  busy.value = true
  error.value = message.value = ''
  try {
    run.value = await api.payrollRun(id)
    month.value = run.value.month
    page.value = 'generate'
  } catch (e: any) {
    await handlePayrollError(e)
  } finally {
    busy.value = false
  }
}
const inlineAdjustment=ref({key:'',amount:'',reason:''})
watch(selectedId,()=>{inlineAdjustment.value={key:'',amount:'',reason:''}})
async function adjust(inSlip=false) {
  if (!run.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    const entry=inSlip?{...inlineAdjustment.value,employeeId:selectedId.value}:adjustForm.value
    if (!validAdjustmentName(entry.key)) throw Error(adjustmentNameError)
    await api.adjustPayroll(run.value.id, { ...entry, updatedAt: run.value.updatedAt })
    run.value = await api.payrollRun(run.value.id)
    runs.value=runs.value.map(r=>r.id===run.value?.id?run.value:r)
    if(inSlip)inlineAdjustment.value={key:'',amount:'',reason:''}
    else adjustForm.value = { employeeId: '', key: '', amount: '', reason: '' }
    message.value = '调整已保存，工资条已重新计算'
  } catch (e: any) {
    await handlePayrollError(e)
  } finally {
    busy.value = false
  }
}
async function removeAdjustment(row: PayrollRow, key: string) {
  if (!run.value) return
  if (!confirm(`撤销 ${row.name} 的调整项「${key}」？`)) return
  busy.value = true
  error.value = message.value = ''
  try {
    await api.removePayrollAdjustment(run.value.id, { employeeId: row.employeeId, key, updatedAt: run.value.updatedAt })
    run.value = await api.payrollRun(run.value.id)
    runs.value=runs.value.map(r=>r.id===run.value?.id?run.value:r)
    message.value = '调整项已撤销，工资条已重新计算'
  } catch (e: any) {
    await handlePayrollError(e)
  } finally {
    busy.value = false
  }
}
function actorLabel(id:string) {
  if (id==='admin') return '管理员'
  const c = contacts.value.find(person=>person.id===id)
  return c ? c.name+'（'+c.empNo+'）' : id
}
async function lock() {
  const current = run.value
  if (busy.value || current?.month !== month.value || pendingLeaveSync.value ||
      !confirm(`${reviewRequired.value?"确认已复核并锁定":"确认锁定"} ${current.month} 第 ${current.version} 版工资条（${current.rows.length} 人，实发合计 ${(current.rows.reduce((sum,row)=>sum+Math.round(Number(row.net)*100),0)/100).toFixed(2)} 元）？锁定后需生成新版本才能修改。`)) return
  busy.value = true
  error.value = message.value = ''
  try {
    await api.lockPayroll(current.id, current.updatedAt)
    const updated = await api.payrollRun(current.id)
    if (month.value === current.month) run.value = updated
    runs.value = (await api.payrollRuns()).runs
    message.value = '工资条已锁定，可载入待发送区'
  } catch (e: any) {
    await handlePayrollError(e)
  } finally {
    busy.value = false
  }
}
async function use(current: PayrollRun) {
  if (busy.value) return
  if (current.blocked) {
    error.value = current.blocked
    return
  }
  busy.value = true
  error.value = message.value = ''
  try {
    if (!await recipientReview.value?.confirmRun(current)) return
    const r = await api.usePayroll(current.id, current.emailChanges)
    message.value = `已载入 ${r.count} 人工资条，请到发送页核对并确认发送`
    emit('loaded',r.month)
  } catch (e: any) {
    await handlePayrollError(e)
  } finally {
    busy.value = false
  }
}

onMounted(async()=>{
 await load()
 if(props.target&&!error.value)editForMonth(props.target)
})
</script>

<template>
  <section class="card directory payroll">
    <RecipientReview ref="recipientReview" />
    <div class="panel-head">
      <div>
        <h3>{{onlyProfiles?'薪资档案':calcTitles[calcPage]}}</h3>
        <small>{{onlyProfiles?`${month||'全部月份'} · 按员工与生效月份维护薪资标准`:page==='history'?calcHints.history:`${month} · ${calcHints[calcPage]}`}}</small>
      </div>
      <span class="spacer" />
      <span v-if="reviewRequired && (page==='history'||page==='generate')" class="badge">工资条须由他人复核</span>
      <button class="btn sm" :disabled="busy" @click="load"><Icon name="refresh" :size="15" />刷新</button>
      <template v-if="page === 'profiles'">
        <label>档案月份 <input type="month" :value="month" min="2000-01" max="2099-12" @change="changeProfileMonth" /></label>
        <select v-model="newFor" class="new-employee" aria-label="选择新增薪资档案的员工">
          <option value="">选择员工…</option>
          <option v-for="c in contacts" :key="c.id" :value="c.id">{{ c.name }} · {{ c.empNo }}</option>
        </select>
        <button class="btn primary" :disabled="busy || !contacts.length" @click="addProfile">＋ 新增薪资档案</button>
      </template>
    </div>

    <div v-if="error" class="alerts" role="alert" style="margin-top:14px">{{ error }}</div>
    <div v-if="message" class="notice" role="status" style="margin-top:14px">{{ message }}</div>

    <template v-if="page === 'profiles'">

      <div class="metrics payroll-metrics">
        <button disabled><i><Icon name="users" :size="22" /></i><span>员工总数<strong>{{ contacts.length }}<small>人</small></strong></span></button>
        <button disabled class="success"><i><Icon name="wallet" :size="22" /></i><span>已建档案<strong>{{ tabs[1].count }}<small>人</small></strong></span></button>
        <button disabled class="pending"><i><Icon name="alert" :size="22" /></i><span>待建档案<strong>{{ tabs[2].count }}<small>人</small></strong></span></button>
        <button disabled><i><Icon name="calendar" :size="22" /></i><span>档案月份<strong>{{ month }}</strong></span></button>
      </div>
      <div class="tabs" role="group" aria-label="档案状态筛选">
        <button v-for="t in tabs" :key="t.id" :aria-pressed="status === t.id" @click="status = t.id">{{ t.label }} <span>{{ t.count }}</span></button>
      </div>
      <div class="filters">
        <label class="search"><Icon name="search" /><input v-model="query" type="text" placeholder="搜索姓名、工号或部门" aria-label="搜索员工" /></label>
        <select v-model="department" aria-label="按部门筛选"><option value="">全部部门</option>
          <option v-for="n in departments" :key="n">{{ n }}</option></select>
        <button v-if="query || department || status" class="text-btn" @click="query = department = status = ''">清空筛选</button>
        <span class="spacer" /><span class="mini muted">共 {{ filtered.length }} 人</span>
      </div>

      <div v-if="filtered.length" class="table-wrap">
        <table class="grid">
          <thead><tr><th>员工</th><th>部门</th><th>计薪方式</th><th class="money">基本工资</th><th class="money">全勤奖</th><th class="money">其他收入</th><th class="money">扣款合计</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            <template v-for="c in filtered.slice((pageNo - 1) * size, pageNo * size)" :key="c.id">
              <tr>
                <td class="who"><div class="identity"><span class="avatar" aria-hidden="true">{{ c.name.slice(0, 1) }}</span>
                  <div><b>{{ c.name }}</b><small>{{ c.empNo }}</small></div></div></td>
                <td class="unit" data-label="部门">{{ c.department || '—' }}</td>
                <template v-if="profileOf(c)">
                  <td data-label="计薪方式">{{ METHODS[profileOf(c)!.method] }}</td>
                  <td class="money" data-label="基本工资">{{ money(profileOf(c)!.baseCents) }}</td>
                  <td class="money" data-label="全勤奖">{{ money(profileOf(c)!.fullAttendanceCents) }}</td>
                  <td class="money income-cell" data-label="其他收入" :title="incomeDetail(profileOf(c)!) || undefined">
                    <span v-if="profileOf(c)!.incomes?.some(i=>i.rate)">含比例项，算薪时计算</span>
                    <template v-else-if="incomeSummary(profileOf(c)!)">
                      <span class="income-line">{{ incomeSummary(profileOf(c)!)!.first }}</span>
                      <span v-if="incomeSummary(profileOf(c)!)!.more" class="income-more">{{ incomeSummary(profileOf(c)!)!.more }}</span>
                    </template>
                    <span v-else class="muted">—</span>
                  </td>
                  <td class="money" data-label="扣款合计" :title="deductionDetail(profileOf(c)!) || undefined">
                    {{ deductionTotal(profileOf(c)!) }}
                  </td>
                  <td class="state" data-label="状态"><span class="badge success">{{profileOf(c)?.effectiveFrom}} 起</span></td>
                  <td class="actions">
                    <button class="text-btn" @click="startEditor(c, 'edit')">编辑</button>
                    <button class="text-btn" @click="toggleHistory(c)">{{ historyFor === c.id ? '收起历史' : '历史' }}</button>
                    <button class="text-btn remove" @click="removeProfile(profileOf(c)!)">删除</button>
                  </td>
                </template>
                <template v-else>
                  <td colspan="5" class="unit muted">{{month}} 暂无生效档案</td>
                  <td class="state" data-label="状态"><span class="badge warn">待设置</span></td>
                  <td class="actions"><button class="text-btn" @click="startEditor(c, 'create')">设置档案</button><button class="text-btn" @click="toggleHistory(c)">历史</button></td>
                </template>
              </tr>
              <tr v-if="historyFor === c.id" class="history">
                <td colspan="9">
                  <div class="history-head"><b>{{ c.name }} 的薪资档案历史</b><span class="mini muted">按保存时间从新到旧</span></div>
                  <div v-if="historyBusy" class="mini muted">正在读取历史记录…</div>
                  <div v-else-if="!profileHistory.length" class="mini muted">暂无历史记录</div>
                  <div v-for="(p, i) in profileHistory" :key="i" class="history-row">
                    <span class="badge" :class="p.updatedAt === profileOf(c)?.updatedAt ? 'success' : ''">{{ p.updatedAt === profileOf(c)?.updatedAt ? '当前' : '历史' }}</span>
                    <span>{{ p.updatedAt ? new Date(p.updatedAt).toLocaleString('zh-CN') : '—' }}</span>
                    <span>{{p.effectiveFrom}} 生效</span><button class="text-btn" @click="startEditor(c,'edit',p)">以此记录编辑</button>
                    <span>基本工资 {{ money(p.baseCents) }} 元</span>
                    <span>全勤奖 {{ money(p.fullAttendanceCents) }} 元</span>
                    <span v-if="incomeTotal(p)" :title="incomeDetail(p)">其他收入 {{ money(incomeTotal(p)) }} 元</span>
                    <span :title="deductionDetail(p)">扣款 {{ deductionTotal(p) }}</span>
                    <span v-if="p.note">备注：{{ p.note }}</span>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <div v-else class="empty">{{ busy ? '正在读取薪资档案…' : contacts.length ? '没有符合条件的员工' : '还没有员工，请先到「员工管理」创建员工档案' }}</div>
      <div class="toolbar" v-if="filtered.length > size">
        第 {{ pageNo }} / {{ Math.ceil(filtered.length / size) }} 页<span class="spacer" />
        <button class="btn sm" :disabled="pageNo === 1" @click="pageNo--">上一页</button>
        <button class="btn sm" :disabled="pageNo * size >= filtered.length" @click="pageNo++">下一页</button>
      </div>
      <p class="mini muted tip">修改后请到「薪资核算 → 月度工资核算」重新核算草稿。「历史」可查看历次修改记录，已生成的历史工资条保留各自快照。</p>
    </template>

    <InsuranceSettings @month="month=$event" v-else-if="page==='insurance'" :initial-month="month" v-model="policies"/>
    <template v-else-if="page === 'generate'">
      <div class="guide-line">
        <div>
          <b>选择已锁定出勤数据的月份，系统按薪资档案计算工资条</b>
          <p>缺少档案时可直接补齐。修改档案或公司扣款后，请重新核算草稿。</p>
        </div>
        <label class="month-pick">工资月份
          <select v-model="month" :disabled="busy">
            <option value="">请选择</option>
            <option v-if="month&&!months.includes(month)" :value="month">{{month}} · 未锁定</option>
            <option v-for="m in months" :key="m" :value="m">{{ m }}</option>
          </select>
        </label>
      </div>
      <details class="card formula-card">
        <summary>工资怎么算？<span>实发工资 = 应发合计 − 扣款合计</span></summary>
        <div class="formula-body">
          <div class="formula-grid">
            <div>
              <h4>应发包括哪些钱？</h4>
              <ul>
                <li><b>基本工资：</b>固定月薪先计全额，其他方式按出勤天数或工时折算。</li>
                <li><b>全勤奖：</b>当月出勤达标且无迟到、早退、缺卡、补签或缺勤时发放。请假是否影响全勤，按假别设置判断。</li>
                <li><b>其他收入：</b>包括档案中的津贴、补贴和本期调增金额。</li>
              </ul>
            </div>
            <div>
              <h4>哪些情况会扣钱？</h4>
              <ul>
                <li><b>请假：</b>按已批准的有效工时扣除无薪部分。例如，若病假按 80% 计薪，请假 5 个工作小时就扣 1 小时的工资。</li>
                <li><b>考勤异常：</b>缺勤、迟到、旷工等按规则扣款。已在基本工资中折算的缺勤时间不重复扣款。</li>
                <li><b>其他扣款：</b>包括社保、公积金等个人扣款和本期调减金额。</li>
              </ul>
            </div>
          </div>
          <p class="formula-line">核对某位员工的金额，请点击该行「查看明细」，查看请假时段和各项扣款依据。</p>
        </div>
      </details>
      <div v-if="!month" class="empty">请选择已锁定出勤数据的月份。</div>
      <div v-else-if="attendanceLoading || (!attendance && busy)" class="empty" role="status">正在读取 {{ month }} 的考勤数据…</div>
      <div v-else-if="attendanceError || !attendance" class="alerts" role="alert">
        {{ attendanceError || '暂未取得本月考勤数据。' }}
        <button class="text-btn" @click="loadAttendance">重新读取考勤</button>
      </div>
      <template v-else>
        <div class="metrics payroll-metrics">
          <button disabled><i><Icon name="users" :size="22" /></i><span>出勤人数<strong>{{ totals.people }}<small>人</small></strong></span></button>
          <button disabled class="success"><i><Icon name="check" :size="22" /></i><span>累计实到 / 应出勤<strong>{{ totals.present }}<small>/ {{ totals.expected }} 人天</small></strong></span></button>
          <button disabled class="pending"><i><Icon name="alert" :size="22" /></i><span>待核对异常<strong>{{ totals.pending }}<small>项</small></strong></span></button>
          <button disabled><i><Icon name="calendar" :size="22" /></i><span>考勤状态<strong>{{ pendingLeaveSync ? '请假待同步' : attendance.period.locked ? '已锁定' : '未锁定' }}</strong></span></button>
        </div>
        <div v-if="pendingLeaveSync" class="alerts" role="status">
          {{ month }} 有 {{ pendingLeaveSync }} 条请假变更待同步。请先解锁并重新锁定考勤，再核算工资条。
          <button class="text-btn" @click="emit('attendance')">查看本月考勤 →</button>
        </div>
        <div v-else-if="!attendance.period.locked" class="alerts">
          该月出勤数据尚未锁定，请先核对异常并锁定。<button class="text-btn" @click="emit('attendance')">查看本月考勤 →</button>
        </div>
        <div v-else-if="requiresLeavePay" class="alerts" role="status">
          本月有已批准的请假。请由人事或管理员在「规则设置 → 请假计薪规则」中设置各假别的计薪规则后再生成工资条。
        </div>
        <div v-else-if="missingProfiles.length" class="alerts">
          以下员工缺少 {{ month }} 可用的薪资档案，请先建档：
          <ul><li v-for="a in missingProfiles" :key="a.id">{{ a.name }}（{{ a.empNo }}）<button class="text-btn" @click="editForMonth(a.id)">去配置 →</button></li></ul>
        </div>
        <p v-if="zeroDays.length" class="alerts">应出勤为零，请核对考勤：{{zeroDays.join('、')}}</p>
        <p v-if="excluded.length" class="alerts">未参与算薪的在职员工（{{excluded.length}}）：{{excluded.map(c=>c.empNo+' '+c.name).join('、')}}</p>
        <div class="payroll-actions">
          <span class="mini muted" v-if="!run && attendance?.period.locked">
            来源出勤 V{{ attendance.period.version }} · 锁定于 {{ new Date(attendance.period.locked).toLocaleString('zh-CN') }}
          </span>
          <span class="spacer" />
          <button v-if="run?.status==='locked' && existingDraft" class="btn" :disabled="busy" @click="openRun(existingDraft.id)">继续核算 V{{ existingDraft.version }}</button>
          <button v-else-if="run?.status==='locked'" class="btn" :disabled="busy || !readyToGenerate" @click="generate(true)">生成新版本</button>
          <button v-if="!run||run.status==='draft'" class="btn" :class="{primary:!run||run.blocked}" :disabled="busy || !readyToGenerate" @click="generate(false)">
            <Icon name="wallet" :size="16" />{{run?'重新核算草稿':'根据出勤生成工资条'}}
          </button>
        </div>

        <div v-if="!run&&readyToGenerate" class="empty">核对上方出勤数据后，点击「根据出勤生成工资条」。</div>
        <template v-if="run?.month === month">
          <div class="run-head">
            <div>
              <b>{{ run.month }} · 第 {{ run.version }} 版</b>
              <span class="badge" :class="run.status === 'locked' ? 'success' : 'pending'">{{ run.status === 'locked' ? '已锁定' : '草稿' }}</span>
              <small v-if="reviewRequired">制单 · {{run.makers?.map(actorLabel).join('、')||'旧版无记录'}}{{run.reviewer?' · 锁定人 '+actorLabel(run.reviewer):''}}</small>
              <small>来源出勤 V{{ run.source.version }} · 锁定于 {{ new Date(run.source.locked).toLocaleString('zh-CN') }}</small>
            </div>
            <div class="run-actions">
              <button class="btn" :disabled="busy||!!exporting" @click="exportExcel(run)"><Icon name="download" :size="16"/>{{exporting===run.id?'导出中…':'导出 Excel'}}</button>
              <span v-if="run.blocked && !pendingLeaveSync && !requiresLeavePay">{{run.blocked}}</span><span v-else-if="run.status==='draft' && run.canLock===false">{{run.makers?.length?'您参与了制单，请其他财务人员或管理员复核锁定':'请先重新核算，补齐制单记录'}}</span>
              <button v-else-if="run.status === 'draft'" class="btn primary" :disabled="busy || !!pendingLeaveSync || requiresLeavePay" @click="lock">{{reviewRequired?'复核并锁定':'锁定工资条'}}</button>
              <button v-else class="btn primary" :disabled="busy || !!pendingLeaveSync || requiresLeavePay" @click="use(run)"><Icon name="send" :size="16" />载入待发送</button>
            </div>
          </div>
          <div class="table-wrap">
            <table class="grid">
              <thead><tr><th>员工</th><th>计薪方式</th><th>出勤（实/应）</th><th>应发</th><th>扣款</th><th>实发</th><th>明细</th></tr></thead>
              <tbody>
                <template v-for="row in run.rows" :key="row.employeeId">
                  <tr>
                    <td class="who"><div class="identity"><span class="avatar" aria-hidden="true">{{ row.name.slice(0, 1) }}</span>
                      <div><b>{{ row.name }}</b><small>{{ row.empNo }} · {{ row.department }}</small></div></div></td>
                    <td data-label="计薪方式">{{ METHODS[row.profile.method] }}</td>
                    <td data-label="出勤（实/应）">{{ row.attendance.present }} / {{ row.attendance.expected }} 天<small>缺勤 {{ (row.attendance.absent / 60).toFixed(1) }} 小时</small></td>
                    <td class="money" data-label="应发">{{ displayYuan(row.gross) }}</td>
                    <td class="money" data-label="扣款">{{ displayYuan(row.deduction) }}</td>
                    <td class="money" data-label="实发"><b>{{ displayYuan(row.net) }}</b></td>
                    <td class="actions"><button class="text-btn" aria-haspopup="dialog" @click="showSlip(row.employeeId)">查看明细</button></td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
          <details v-if="run.adjustmentsLog?.length" class="card"><summary>工资调整历史</summary>
          <p v-for="(e,i) in run.adjustmentsLog" :key="i">{{new Date(e.at).toLocaleString()}} · {{e.actor}} · {{e.name}} · {{e.key}} {{money(e.beforeCents)}} → {{money(e.amountCents)}} 元 · {{e.reason}}</p></details>
          <div v-if="!run.blocked && run.status === 'draft'" class="card adjust-card">
            <h3>本期调整项</h3>
            <div class="grid-2">
              <label class="field"><span>员工</span><select v-model="adjustForm.employeeId">
                <option value="">请选择</option>
                <option v-for="row in run.rows" :key="row.employeeId" :value="row.employeeId">{{ row.name }} · {{ row.empNo }}</option>
              </select></label>
              <label class="field"><span>项目名称</span><input v-model="adjustForm.key" type="text" maxlength="30" placeholder="如：绩效奖金 / 临时补扣"
                :aria-invalid="!!adjustForm.key.trim() && !validAdjustmentName(adjustForm.key)" />
                <small v-if="adjustForm.key.trim() && !validAdjustmentName(adjustForm.key)" class="muted">{{adjustmentNameError}}</small>
              </label>
              <label class="field"><span>金额（元，负数表示扣款）</span><input v-model="adjustForm.amount" type="text" inputmode="decimal" placeholder="如：500 或 -200" /></label>
              <label class="field"><span>调整原因</span><input v-model="adjustForm.reason" type="text" maxlength="200" placeholder="如：11 月绩效奖金" /></label>
            </div>
            <div class="toolbar"><span class="spacer" />
              <button class="btn" :disabled="busy || !adjustForm.employeeId || !validAdjustmentName(adjustForm.key) || !adjustForm.amount || !adjustForm.reason" @click="adjust()">保存调整</button>
            </div>
          </div>
        </template>
      </template>
    </template>

    <template v-else>
      <div v-if="!runs.length" class="empty">还没有生成过工资条。</div>
      <div v-else class="table-wrap">
        <table class="grid">
          <thead><tr><th>工资月份</th><th>版本</th><th>状态</th><th>人数</th><th>来源出勤</th><th>时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in runs" :key="r.id">
              <td><b>{{ r.month }}</b></td>
              <td>V{{ r.version }}</td>
              <td><span class="badge" :class="r.status === 'locked' ? 'success' : 'pending'">{{ r.status === 'locked' ? '已锁定' : '草稿' }}</span></td>
              <td>{{ r.rows.length }} 人<small v-if="r.emailChanges?.length"> · {{r.emailChanges.length}} 个邮箱待核对</small></td>
              <td class="mini muted">V{{ r.source.version }}</td>
              <td class="mini muted">{{ new Date(r.lockedAt || r.updatedAt).toLocaleString('zh-CN') }}</td>
              <td class="actions">
                <button class="text-btn" :disabled="busy" @click="openRun(r.id)">查看</button>
                <button class="text-btn" :disabled="busy||!!exporting" @click="exportExcel(r)">{{exporting===r.id?'导出中…':'导出 Excel'}}</button>
                <button v-if="r.status==='draft'" class="text-btn remove" :disabled="busy || !!exporting" @click="deleteDraft(r)">删除草稿</button>
                <span v-if="r.blocked">{{r.blocked}}</span><button v-else-if="r.status === 'locked'" class="text-btn" :disabled="busy" @click="use(r)">载入待发送</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <dialog ref="slip" class="slip" aria-labelledby="slip-name" @close="selectedId=''" @click.self="slip?.close()">
      <article v-if="selected && run">
        <header>
          <div><small>{{ run.month }} 工资条 · V{{run.version}} · {{run.status==='locked'?'已锁定':'草稿'}}</small>
            <h3 id="slip-name">{{selected.name}} <small>{{selected.empNo}} · {{selected.department}}</small></h3>
          </div>
          <button class="btn" aria-label="关闭工资明细" @click="slip?.close()">关闭</button>
        </header>
        <div class="slip-body">
          <div class="totals">
            <div>应发合计<b>¥{{ displayYuan(selected.gross) }}</b></div>
            <div>扣款合计<b>¥{{ displayYuan(selected.deduction) }}</b></div>
            <div>实发工资<b>¥{{ displayYuan(selected.net) }}</b></div>
          </div>
          <p class="mini muted">{{METHODS[selected.profile.method]}} · 到岗 {{selected.attendance.present}} / {{selected.attendance.expected}} 天 · 正常工时 {{(selected.attendance.worked/60).toFixed(2)}} 小时 · 迟到 {{selected.attendance.lateCount ?? 0}} 次 / 共 {{selected.attendance.late ?? 0}} 分钟 · 缺勤 {{selected.attendance.absent ?? 0}} 分钟</p>
          <section v-if="selected.attendance.leaveDetails?.length" class="leave-summary">
            <h4>请假详情</h4>
            <div class="leave-chips">
              <span v-for="(leave, index) in selected.attendance.leaveDetails" :key="index" class="leave-chip"
                :title="[leave.date, leave.time].filter(Boolean).join(' ')">
                {{ leave.type }} {{ leaveDurationText(leave.minutes) }}<small v-if="leavePayText(leave.percent)"> · {{ leavePayText(leave.percent) }}</small>
              </span>
            </div>
          </section>
          <section v-else-if="selected.attendance.leavePay?.records.length" class="leave-summary">
            <h4>请假汇总</h4>
            <div class="leave-chips">
              <span v-for="leave in selected.attendance.leavePay.records" :key="leave.type" class="leave-chip">
                {{ leave.type }} {{ leaveDurationText(leave.minutes) }}<small v-if="leavePayText(leave.percent)"> · {{ leavePayText(leave.percent) }}</small>
              </span>
            </div>
          </section>
          <div class="breakdown">
            <section v-for="group in groups" :key="group.title" class="breakdown-group">
              <h4>{{group.title}} <small>{{group.items.length}} 项</small></h4>
              <div v-for="(item,i) in group.items" :key="i" class="detail"><span>{{item.key}}<small v-if="item.note">{{item.note}}</small></span><b>{{item.value}}</b></div>
              <small v-if="!group.items.length">无{{group.title}}</small>
            </section>
          </div>
          <section v-if="selected.profile.deductions.some(d=>d.mode==='baseRate'&&d.personalBaseCents)" class="breakdown-group">
            <h4>个人扣款依据</h4>
            <div v-for="d in selected.profile.deductions.filter(d=>d.mode==='baseRate'&&d.personalBaseCents)" :key="d.key" class="detail">
              <span>{{d.key}}</span><b>{{money(d.personalBaseCents!)}} 元 × {{d.rate}}%</b>
            </div>
          </section>
          <section v-if="selected.profile.deductions.some(d=>d.contribution)" class="breakdown-group">
            <h4>统一扣款依据</h4>
            <div v-for="d in selected.profile.deductions.filter(d=>d.contribution)" :key="d.key" class="detail">
              <span>{{d.key}} · {{d.contribution?.personal?'个人设置':'公司标准'}}</span>
              <b v-if="d.contribution?.fixed">固定 {{money(d.amountCents)}} 元</b><b v-else>{{d.contribution?.base}} 元 × {{d.contribution?.rate}}%</b>
            </div>
          </section>
          <section v-if="selected.adjustments.length" class="breakdown-group">
            <h4>工资调整 <small>已计入上方明细</small></h4>
            <div v-for="a in selected.adjustments" :key="a.key" class="detail">
              <span>{{a.key}} · {{a.reason}}</span><b>{{yuan(a.amountCents)}} 元</b>
              <button v-if="!run.blocked && run.status==='draft'" class="text-btn remove" :disabled="busy" @click="removeAdjustment(selected,a.key)">撤销</button>
            </div>
          </section>
          <details v-if="!run.blocked && run.status==='draft'" :key="selectedId" class="breakdown-group quick-adjust">
            <summary>＋ 调整 {{selected.name}} 的当月工资</summary>
            <form class="grid-2" @submit.prevent="adjust(true)">
              <label class="field">项目名称<input required maxlength="30" v-model.trim="inlineAdjustment.key" placeholder="如绩效奖金"
                :aria-invalid="!!inlineAdjustment.key && !validAdjustmentName(inlineAdjustment.key)"/>
                <small v-if="inlineAdjustment.key && !validAdjustmentName(inlineAdjustment.key)" class="muted">{{adjustmentNameError}}</small>
              </label>
              <label class="field">金额（元，负数为扣款）<input required type="text" inputmode="decimal" v-model.trim="inlineAdjustment.amount"/></label>
              <label class="field">原因<input required maxlength="200" v-model.trim="inlineAdjustment.reason"/></label>
              <button class="btn primary" :disabled="busy||!validAdjustmentName(inlineAdjustment.key)||!inlineAdjustment.reason">保存调整</button>
            </form>
          </details>
          <p role="status" v-if="message||error" :class="error?'alerts':'notice'">{{error||message}}</p>
        </div>
        <footer>
          <button class="btn sm" :disabled="busy||index<=0" @click="showSlip(run.rows[index-1].employeeId)">上一位</button>
          <span>{{index+1}} / {{run.rows.length}}</span>
          <button class="btn sm" :disabled="busy||!!exporting" @click="exportExcel(run,selected)">{{exporting?'导出中…':'导出个人 Excel'}}</button>
          <button class="btn sm" :disabled="busy||index>=run.rows.length-1" @click="showSlip(run.rows[index+1].employeeId)">下一位</button>
        </footer>
      </article>
    </dialog>
    <SalaryProfileEditor :policies="policies" v-if="editor" :contact="editor.contact" :profile="editor.profile" :mode="editor.mode"
      :default-month="month" :busy="busy" :error="error" @save="saveProfile" @cancel="editor = null" @clear-error="error = ''" />
  </section>
</template>

<style scoped>
.formula-card{padding:0;margin-bottom:16px;overflow:hidden}
.formula-card summary{padding:12px 18px;color:var(--primary);font-size:13px;font-weight:600;display:flex;align-items:center;gap:10px;list-style:none}
.formula-card summary::-webkit-details-marker{display:none}
.formula-card summary{cursor:pointer;flex-wrap:wrap}
.formula-card summary span{color:#506175;font-weight:500}
.formula-card summary:after{content:'';width:7px;height:7px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);margin-left:auto}
.formula-card[open] summary:after{transform:rotate(225deg)}
.formula-body{padding:0 18px 16px;border-top:1px solid #e3ecf1}
.formula-line{margin:12px 0 0;font-size:13px;color:#192c40;line-height:1.7}
.formula-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 24px;margin-top:14px}
.formula-grid>div{background:#f7fafb;border:1px solid #e3ecf1;border-radius:10px;padding:12px 14px;min-width:0}
.formula-grid h4{margin:0 0 6px;font-size:13px;color:#192c40}
.formula-grid p,.formula-grid ul{margin:0;font-size:12px;line-height:1.75;color:#506175}
.formula-grid ul{padding-left:18px}
.formula-grid li+li{margin-top:4px}
@media(max-width:850px){.formula-grid{grid-template-columns:1fr}}
.payroll small{display:block;color:var(--muted);margin-top:4px}
.payroll .panel-head h3{margin:0}
.payroll .new-employee{min-width:180px;max-width:220px}
.tabs,.filters,.identity,.tabs button{display:flex;align-items:center}
.tabs{gap:24px;border-bottom:1px solid var(--border)}
.tabs button{padding:12px 0;gap:7px;border:0;border-bottom:3px solid transparent;background:none;color:#58677b;cursor:pointer;font:inherit;font-size:14px}
.tabs button[aria-pressed=true]{color:var(--primary);border-color:currentColor;font-weight:600}
.tabs span{border-radius:12px;padding:2px 7px;font-size:12px;background:#eef2f6}
.tabs button[aria-pressed=true] span,.notice,.avatar{background:#e5f6f1;color:#087264}
.payroll-metrics{grid-template-columns:repeat(4,minmax(0,1fr));margin:20px 0}
.payroll-metrics button{padding:16px 20px}
.payroll-metrics strong{font-size:24px}
.filters{gap:14px;margin:18px 0;flex-wrap:wrap}
.filters .search{width:min(340px,100%);flex:none}
.filters .search input{width:100%;min-width:0;padding-left:34px}
.filters select{max-width:100%}
.notice{border-radius:9px;padding:10px 14px;font-size:14px}
.identity{gap:10px}
.avatar{display:grid;place-items:center;width:36px;height:36px;border-radius:12px;font-weight:600;flex:none;font-size:15px}
tr:nth-child(3n+2) .avatar{background:#edf1ff;color:#4264aa}
tr:nth-child(3n) .avatar{background:#f6effc;color:#85539e}
.payroll .grid td{padding:15px 12px}
.payroll td.who,.payroll td.unit{white-space:normal;overflow-wrap:anywhere;min-width:112px}
.payroll .actions,.payroll th:last-child{text-align:right}
.payroll td.money{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.payroll th.money{text-align:right}
.payroll td.income-cell{white-space:normal}
.income-line,.income-more{display:block;white-space:nowrap}
.income-more{color:var(--muted);font-size:12px}
.payroll .actions .text-btn{display:inline-flex;padding:6px}
.payroll .actions .remove,.payroll .text-btn.remove{color:#ba4141;margin-left:8px}
.payroll .tip{margin:16px 0 0}
.history{background:#f7fbfc}
.history td{padding:14px 16px}
.history-head{display:flex;align-items:center;gap:10px;margin-bottom:8px}
.history-row{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:8px 0;border-top:1px dashed #dce7ec;font-size:13px}
.guide-line{margin-top:20px}
.month-pick{display:flex;flex-direction:column;gap:4px;font-size:12px;color:#456365;flex:none}
.month-pick select{min-width:140px}
.payroll-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:14px 0 18px}
.run-head{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;background:#f7fbfc;border:1px solid #e2e9ee;border-radius:12px;padding:14px 18px;margin-bottom:14px}
.run-head>b{margin-right:8px}
.run-head .badge{margin-right:10px}
.run-actions{display:flex;gap:8px;flex-wrap:wrap}.slip footer{flex-wrap:wrap}
.adjust-card{margin-top:18px;padding:20px}
.adjust-card h3{font-size:16px;margin-bottom:14px}
.adjust-card .grid-2{gap:14px 16px}
.adjust-card .field input,.adjust-card .field select{width:100%}
.adjust-card .toolbar{margin:14px 0 0}
.slip{width:min(760px,94vw);max-width:94vw;padding:0;border:0;border-radius:18px;color:#192c40;box-shadow:0 22px 80px #102a4240;overflow:hidden}
.slip::backdrop{background:#0e233b66}
.slip article{display:flex;flex-direction:column;max-height:86dvh}
.slip header,.slip footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:16px 22px}
.slip header{border-bottom:1px solid #e3ecf1}
.slip h3{margin:5px 0 0;font-size:21px}
.slip h3 small{display:inline;font-weight:400;font-size:13px}
.slip header small{margin:0;color:#627489}
.slip-body{overflow:auto;padding:18px 22px;overflow-wrap:anywhere}
.slip footer{border-top:1px solid #e3ecf1;font-size:13px;color:#627489}
.totals{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));background:#f2f6f9;border-radius:12px;color:#536479;font-size:13px}
.totals div{padding:14px}
.totals b{display:block;font-size:clamp(15px,2vw,21px);margin-top:6px;font-variant-numeric:tabular-nums}
.totals div:last-child{background:#def5ef;color:#076658;border-radius:12px}
.slip .detail{padding:8px 0;align-items:center}
.slip .detail+.detail{border-top:1px dashed #e3ecf1}
.slip .detail b{margin-left:auto}
.slip .detail small{display:block;color:var(--muted);font-size:12px;margin-top:2px}
.slip-body>section{margin-top:12px}
.slip .leave-summary{display:flex;align-items:baseline;gap:8px;margin-top:8px;padding:6px 10px;border:1px solid #e3ecf1;border-radius:8px;background:#f7fafb;font-size:12px}
.slip .leave-summary h4{margin:0;flex:none;font-size:12px;color:#506175;font-weight:600}
.slip .leave-chips{display:flex;flex-wrap:wrap;gap:2px 12px;color:#192c40}
.slip .leave-chip small{display:inline;margin-top:0;color:var(--muted)}
@media(max-width:580px){.slip header,.slip footer,.slip-body{padding:12px}.totals{grid-template-columns:1fr 1fr}.totals div{padding:10px}.totals div:last-child{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center}.totals div:last-child b{font-size:19px;margin:0}}
.breakdown{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 28px;margin-bottom:8px}
.breakdown-group{padding:12px 14px;border:1px solid #e3ecf1;border-radius:10px;background:#fff;min-width:0}
.breakdown-group h4{margin:0 0 10px;font-size:13px;color:#192c40;display:flex;align-items:baseline;gap:6px}
.breakdown-group h4 small{color:var(--muted);font-size:12px;font-weight:400}
.breakdown-group .detail-grid{grid-template-columns:1fr;gap:7px;margin-bottom:0}
.detail-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px 18px;margin-bottom:8px}
.detail{display:flex;justify-content:space-between;gap:10px;color:#506175;font-size:13px}
.detail b{color:#192c40;font-variant-numeric:tabular-nums}
@media(max-width:850px){
  .payroll .table-wrap{max-height:none;overflow:visible;border:0}
  .payroll table,.payroll tbody{display:block}
  .payroll thead{display:none}
  .payroll tr{display:block;border:1px solid var(--border);padding:12px 14px;border-radius:12px;margin-bottom:12px}
  .payroll .grid td{display:flex;align-items:baseline;gap:12px;padding:6px 0;border-bottom:1px dashed #e6edf2;white-space:normal;text-align:left}
  .payroll .grid td:last-child{border-bottom:0}
  .payroll .grid td[data-label]::before{content:attr(data-label);flex:none;width:96px;color:var(--muted);font-size:12px}
  .payroll .grid td[data-label] small{display:inline;margin-left:6px}
  .payroll .grid td.who{display:block;padding:0 0 10px}
  .payroll .grid td.actions{justify-content:flex-end;padding-top:8px}
  .payroll .grid td.unit[colspan]{display:block}
  .payroll tr.history{background:#f7fbfc}
  .payroll tr.history>td{display:block}
  .breakdown{grid-template-columns:1fr;gap:12px}
  .payroll td.money{text-align:left}
  .payroll-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
  .filters{gap:10px}.filters .search{width:100%}.tabs{gap:16px}
  .payroll .panel-head{flex-wrap:wrap;justify-content:flex-start}
  .payroll .panel-head>div{width:100%}
  .history-row{gap:6px}
}
@media(max-width:600px){
  .payroll-metrics{grid-template-columns:1fr}
  .month-pick{align-items:stretch}
  .run-head{align-items:stretch}
  .run-actions .btn{width:100%}
  .payroll-actions .btn{width:100%}
}
</style>
