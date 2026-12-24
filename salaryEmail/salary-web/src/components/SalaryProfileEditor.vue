<script setup lang="ts">
import { computed, watch, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { METHODS, deductionAmountCents, personalBase, toCents, type SalaryProfile } from '../../shared/salary'
import type { Contact } from '../../shared/types'
import {insuranceAmount,policyFor,type Policy,type Rule} from '../../shared/insurance'
import Icon from './Icon.vue'

const props = defineProps<{
  policies:Policy[]
  contact: Contact
  profile: SalaryProfile | null
  mode: 'create' | 'edit'
  defaultMonth?: string
  busy: boolean
  error: string
}>()
const emit = defineEmits<{ save: [Record<string, unknown>]; cancel: []; 'clear-error': [] }>()

const modal = ref<HTMLDialogElement>()
const form = ref<HTMLFormElement>()
const submitted = ref(false)
const yuan = (cents: number) => (cents / 100).toFixed(2)
const nextMonth = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)
const initialMonth = /^20\d\d-(0[1-9]|1[0-2])$/.test(props.defaultMonth || '') ? props.defaultMonth! : nextMonth

const draft = ref({
  employeeId: props.contact.id,
  effectiveFrom: props.profile?.effectiveFrom || initialMonth,
  method: props.profile?.method || 'fixed',
  base: props.profile ? yuan(props.profile.baseCents) : '0',
  fullAttendance: props.profile ? yuan(props.profile.fullAttendanceCents) : '0',
  note: props.profile?.note || '',
})
type DeductionMode = 'fixed' | 'baseRate'
type DeductionRow = { key: string; mode: DeductionMode; base:string; amount: string; rate: string }

const incomes = ref(
  (props.profile?.incomes || []).map((d) => ({ key: d.key, absenceBase:!!d.absenceBase, amount: d.rate?String(d.rate):yuan(d.amountCents),method:d.rate?'rate':d.method||'' })),
)
const insurance=ref<Rule[]>((props.profile?.insurance??[]).map(r=>({...r})))
const previewMonth=ref([draft.value.effectiveFrom,initialMonth].sort().at(-1)!)
watch(()=>draft.value.effectiveFrom,m=>{if(m)previewMonth.value=m})
const policy=computed(()=>policyFor(props.policies,previewMonth.value))
const managed=(key:string)=>policy.value?.rules.some(r=>r.key===key.trim())
function override(key:string){return insurance.value.find(r=>r.key===key)}
function incompatible(r:Rule){
 const old=override(r.key)
 return old&&!old.skip&&(r.amount!==undefined?(old.base!==undefined||old.rate!==undefined):old.amount!==undefined)
}
function setMode(key:string,mode:string){
 insurance.value=insurance.value.filter(r=>r.key!==key)
 if(mode!=='company')insurance.value.push({key,skip:mode==='skip'})
}
function updateRule(key:string,field:'base'|'rate'|'amount',event:Event){
 const input=event.target as HTMLInputElement
 override(key)![field]=input.value===''?undefined:input.valueAsNumber
}
function personalRules(){
 return insurance.value.filter(r=>r.skip||r.amount!==undefined||r.base!==undefined||r.rate!==undefined)
}
function previewFee(r:Rule){
 const custom=override(r.key)
 if(r.amount!==undefined)return custom?.skip?'0.00':(custom?.amount??r.amount).toFixed(2)
 return custom?.skip?'0.00':yuan(insuranceAmount(custom?.base || r.base!,custom?.rate || r.rate!))
}
const deductions = ref<DeductionRow[]>(
  (props.profile?.deductions || []).map((d) => ({
    key: d.key,
    mode: d.mode === 'baseRate' ? 'baseRate' : 'fixed',
    base: d.personalBaseCents ? yuan(d.personalBaseCents) : '',
    amount: yuan(d.amountCents || 0),
    rate: d.mode === 'baseRate' && d.rate ? String(d.rate) : '',
  })),
)
const incomeKeys = ['岗位工资', '津贴', '绩效奖金', '交通补贴', '住房补贴', '工龄工资']
const quickDeductions: { key: string; mode: DeductionMode }[] = [
  { key: '养老保险', mode: 'baseRate' },
  { key: '医疗保险', mode: 'baseRate' },
  { key: '失业保险', mode: 'baseRate' },
  { key: '住房公积金', mode: 'baseRate' },
  { key: '个人所得税', mode: 'fixed' },
]
const builtinIncomes = ['基本工资', '全勤奖']

function deductionPreview(d: DeductionRow) {
  const rate=Number(d.rate)
  if(!Number.isFinite(rate)||rate<=0||rate>100||Number(rate.toFixed(2))!==rate)return ''
  try {
    return yuan(deductionAmountCents({key:d.key,mode:'baseRate',amountCents:0,rate,personalBaseCents:personalBase(d.base)}))
  }catch{return ''}
}

const errors = computed(() => {
  const out: Record<string, string> = {}
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(draft.value.effectiveFrom)) out.effectiveFrom = '请选择有效的生效月份'
  for (const key of ['base', 'fullAttendance'] as const) {
    try {
      if (toCents(draft.value[key]) < 0) out[key] = '金额不能为负数'
    } catch {
      out[key] = '请填写最多两位小数的金额'
    }
  }
  incomes.value.forEach((d, i) => {
    const key = d.key.trim()
    if (!key) out['income-key-' + i] = '请填写薪资项目名称'
    else if (builtinIncomes.includes(key)) out['income-key-' + i] = `「${key}」是固定项目，无需重复添加`
    try {
      if(d.method==='rate' && !(Number(d.amount)>0 && Number(d.amount)<=100)) out['income-'+i]='请填写 0 到 100 之间的正比例'
      if (toCents(d.amount) < 0) out['income-' + i] = '薪资金额不能为负数'
    } catch {
      out['income-' + i] = '金额格式无效'
    }
  })
  if (new Set(incomes.value.map((d) => d.key.trim())).size !== incomes.value.length)
    incomes.value.forEach((d, i) => {
      const key = d.key.trim()
      if (key && incomes.value.findIndex((x) => x.key.trim() === key) !== i)
        out['income-key-' + i] = '薪资项目不能重名'
    })
  deductions.value.forEach((d, i) => {
    if (!d.key.trim()) out['deduction-key-' + i] = '请填写扣款名称'
    else if(managed(d.key)&&!props.profile?.deductions.some(old=>old.key===d.key.trim()))out['deduction-key-'+i]='公司已设置该项目，请在个人例外中调整'
    if (d.mode === 'baseRate') {
      try { personalBase(d.base) } catch { out['deduction-base-' + i]='请填写大于零的个人基数，最多两位小数' }
      const rate = Number(d.rate)
      if (!String(d.rate).trim() || !Number.isFinite(rate) || rate <= 0 || rate > 100)
        out['deduction-rate-' + i] = '请填写 0~100 之间的缴纳比例'
      else if (Math.abs(rate * 100 - Math.round(rate * 100)) > 1e-6)
        out['deduction-rate-' + i] = '缴纳比例最多保留两位小数'
    } else {
      try {
      if (toCents(d.amount) < 0) out['deduction-' + i] = '扣款金额不能为负数'
      } catch {
        out['deduction-' + i] = '金额格式无效'
      }
    }
  })
  if (new Set(deductions.value.map((d) => d.key.trim())).size !== deductions.value.length)
    deductions.value.forEach((_, i) => (out['deduction-key-' + i] = '扣款项目不能重名'))
  return out
})
const companyTotal=computed(()=>{
  const rules=policy.value?.rules??[]
  if(rules.some(incompatible)||rules.some(r=>{
    const rule=override(r.key)
    return rule&&!rule.skip&&[rule.base,rule.rate,rule.amount].some(v=>v!==undefined&&(!Number.isFinite(v)||v<0))
  }))return null
  return rules.reduce((sum,r)=>sum+Math.round(Number(previewFee(r))*100),0)
})
const estimate=computed(()=>{
  if(Object.keys(errors.value).length||companyTotal.value===null||!previewMonth.value)return null
  const daily=['daily','hourly'].includes(draft.value.method)
  const base=toCents(draft.value.base)
  const gross=base+toCents(draft.value.fullAttendance)+incomes.value.reduce((sum,d)=>
    sum+(d.method==='rate'?Math.round(base*Math.round(Number(d.amount)*100)/10000):toCents(d.amount)),0)
  const fees=companyTotal.value+deductions.value.reduce((sum,d)=>managed(d.key)?sum:
    sum+toCents(d.mode==='baseRate'?deductionPreview(d):d.amount),0)
  return {gross:daily?'按出勤计算':yuan(gross),fees:yuan(fees),net:daily?'待核算':yuan(gross-fees)}
})
const issue = (key: string) => (submitted.value ? errors.value[key] : undefined)

function addIncome(key = '') {
  incomes.value.push({ key, absenceBase:['岗位工资','津贴'].includes(key),amount: '0',method:'' })
}
function removeIncome(i: number) {
  incomes.value.splice(i, 1)
}
function addDeduction(key = '', mode: DeductionMode = 'fixed') {
  deductions.value.push({ key, mode, base:'', amount: '0', rate: '' })
}
function removeDeduction(i: number) {
  deductions.value.splice(i, 1)
}
function cancel() {
  if (!props.busy && confirm('放弃本次薪资档案修改？')) emit('cancel')
}
async function submit() {
  if (props.busy) return
  submitted.value = true
  if (Object.keys(errors.value).length) {
    await nextTick()
    form.value?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
    return
  }
  emit('save', {
    ...draft.value,
    insurance:personalRules(),
    incomes: incomes.value
      .filter((d) => toCents(d.amount) > 0)
      .map((d) => d.method==='rate'?{key:d.key.trim(),rate:Number(d.amount)}:{ key: d.key.trim(), amount: d.amount,absenceBase:!d.method&&d.absenceBase,method:d.method||undefined }),
    deductions: deductions.value
      .filter((d) =>
        d.mode === 'baseRate' ? Number(d.rate) > 0 : toCents(d.amount) > 0,
      )
      .map((d) =>
        d.mode === 'baseRate'
          ? { key: d.key.trim(), mode: 'baseRate', personalBase:d.base, rate: Number(d.rate) }
          : { key: d.key.trim(), mode: 'fixed', amount: d.amount },
      ),
  })
}
onMounted(() => modal.value?.showModal())
onBeforeUnmount(() => modal.value?.close())
</script>

<template>
  <dialog ref="modal" class="editor" aria-labelledby="salary-editor-title" @cancel.prevent="cancel">
    <header>
      <span class="symbol"><Icon name="wallet" :size="22" /></span>
      <div>
        <h2 id="salary-editor-title">{{ mode === 'create' ? '新增薪资档案' : '编辑薪资档案' }}</h2>
        <p>{{ contact.name }} · {{ contact.empNo }} · {{ contact.department }}</p>
      </div>
      <button class="dismiss" aria-label="关闭" :disabled="busy" @click="cancel">×</button>
    </header>
    <form id="salary-profile-form" ref="form" novalidate autocomplete="off" @submit.prevent="submit" @input="emit('clear-error')">
      <fieldset :disabled="busy">
        <legend>计薪方式</legend>
        <div class="fields">
          <label><span>生效月份</span><input type="month" v-model="draft.effectiveFrom"/><small>同月保存更新该月，变更月份新增版本</small></label>
          <label><span>计薪方式</span>
            <select v-model="draft.method">
              <option v-for="(label, key) in METHODS" :key="key" :value="key">{{ label }}</option>
            </select>
          </label>
        </div>
        <p class="hint" v-if="['daily','hourly'].includes(draft.method)">请填写日薪或时薪单价。跟随档案的自定义项目按月固定，比例扣款按每项个人基数计算。</p>
        <p v-else class="hint">按到岗天数时，部分出勤也计一天。按工时则按实际正常分钟折算。固定月薪的缺勤会在扣款区单独列示。</p>
      </fieldset>

      <fieldset :disabled="busy">
        <legend>固定薪资项目（元）</legend>
        <div class="fields">
          <label><span>{{draft.method==='daily'?'日薪单价':draft.method==='hourly'?'时薪单价':'基本工资'}}</span><input v-model="draft.base"  inputmode="decimal" :aria-invalid="!!issue('base')" />
            <small v-if="issue('base')">{{ issue('base') }}</small></label>
          <label><span>全勤奖</span><input v-model="draft.fullAttendance" inputmode="decimal" :aria-invalid="!!issue('fullAttendance')" />
            <small v-if="issue('fullAttendance')">{{ issue('fullAttendance') }}</small></label>
        </div>
      </fieldset>
      <fieldset :disabled="busy">
        <legend>其他收入项目（选填）</legend>
        <div v-for="(d, i) in incomes" :key="i" class="line-item income-row extra-income">
          <input v-model="d.key" maxlength="30" placeholder="自定义薪资项目名称" :aria-invalid="!!issue('income-key-' + i)" />
          <input v-model="d.amount" inputmode="decimal" placeholder="0.00" :aria-invalid="!!issue('income-' + i)" />
          <select v-model="d.method" aria-label="收入折算"><option value="">跟随档案</option><option value="fixed">固定金额</option><option value="days">按到岗天数</option><option value="hours">按正常工时</option><option value="rate">基本工资 × %</option></select>
          <button type="button" class="text-btn remove" @click="removeIncome(i)">删除</button>
          <label v-if="draft.method==='fixed'&&!d.method" class="absence-base"><input type="checkbox" v-model="d.absenceBase"/> 计入缺勤扣款基数</label>
          <small v-if="issue('income-key-' + i) || issue('income-' + i)">{{ issue('income-key-' + i) || issue('income-' + i) }}</small>
        </div>
        <div class="quick">
          <button v-for="k in incomeKeys" :key="k" type="button" class="btn sm" :disabled="incomes.some(d => d.key === k)" @click="addIncome(k)">＋{{ k }}</button>
          <button type="button" class="btn sm" @click="addIncome()">＋ 新增项目</button>
        </div>
      </fieldset>

      <fieldset :disabled="busy">
        <legend>公司扣款与个人例外</legend>
        <details :open="insurance.length>0">
          <summary>{{previewMonth}} · {{policy?.rules.length||0}} 项 · {{companyTotal===null?'需核对':('¥'+yuan(companyTotal))}}　{{insurance.length?'查看个人设置':'按公司标准 · 展开调整'}}</summary>
        <label>查看公司标准月份 <input type="month" v-model="previewMonth"/></label>
        <p class="hint">留空的基数或比例自动沿用公司标准。个人例外随本档案生效，查看月份仅用于预览。</p>
        <p class="hint" v-if="!policy?.rules.length">该月未启用公司标准，请前往「薪资核算 → 社保与自定义扣款」。</p>
        <div v-for="r in policy?.rules" :key="r.key" class="personal">
         <b>{{r.key}}</b>
         <button v-if="incompatible(r)" type="button" class="text-btn" @click="setMode(r.key,'company')">计算方式已变化，重置为公司标准</button>
         <select :aria-label="r.key+'缴费方式'" :value="override(r.key)?.skip?'skip':override(r.key)?'custom':'company'" @change="setMode(r.key,($event.target as HTMLSelectElement).value)">
         <option value="company">跟随公司</option><option value="custom">单独设置</option><option value="skip">不缴纳</option></select>
         <span>公司 <template v-if="r.amount!==undefined">{{r.amount}} 元</template><template v-else>{{r.base}} 元 × {{r.rate}}%</template></span><strong>¥{{previewFee(r)}}</strong>
         <template v-if="override(r.key)&&!override(r.key)?.skip">
         <label v-if="r.amount!==undefined">个人金额（元）<input type="number" step="0.01" :placeholder="String(r.amount)" :value="override(r.key)?.amount" @input="updateRule(r.key,'amount',$event)"/></label>
         <template v-else>
         <label>个人基数（元）<input type="number" min="0.01" step="0.01" :placeholder="String(r.base)" :value="override(r.key)?.base" @input="updateRule(r.key,'base',$event)"/></label>
         <label>个人比例（%）<input type="number" min="0.01" max="100" step="0.01" :placeholder="String(r.rate)" :value="override(r.key)?.rate" @input="updateRule(r.key,'rate',$event)"/></label>
         </template></template>
        </div>
        </details>
      </fieldset>
      <fieldset :disabled="busy">
        <legend>其他扣款</legend>
        <p class="hint" v-if="deductions.some(d=>managed(d.key))">下方同名旧扣款在公司规则启用期间不重复计算，停用后恢复。</p>
        <div v-for="(d, i) in deductions" :key="i" class="line-item deduction-row" :class="{percentage:d.mode==='baseRate'}">
          <input v-model="d.key" maxlength="30" placeholder="扣款名称" :aria-invalid="!!issue('deduction-key-' + i)" />
          <select v-model="d.mode" aria-label="扣款计算方式">
            <option value="fixed">固定金额</option>
            <option value="baseRate">个人基数 × 比例</option>
          </select>
          <input v-if="d.mode==='baseRate'" v-model="d.base" inputmode="decimal" placeholder="个人基数（元）" aria-label="个人基数（元）" required :aria-invalid="!!issue('deduction-base-'+i)" />
          <span v-if="d.mode === 'baseRate'" class="rate-input">
            <input
              v-model="d.rate"
              inputmode="decimal"
              placeholder="比例"
              aria-label="缴纳比例"
              :aria-invalid="!!issue('deduction-rate-' + i)"
            /><em>%</em>
          </span>
          <input
            v-else
            v-model="d.amount"
            inputmode="decimal"
            placeholder="0.00"
            aria-label="扣款金额"
            :aria-invalid="!!issue('deduction-' + i)"
          />
          <button type="button" class="text-btn remove" @click="removeDeduction(i)">删除</button>
          <small v-if="issue('deduction-base-' + i) || issue('deduction-key-' + i) || issue('deduction-' + i) || issue('deduction-rate-' + i)">
            {{ issue('deduction-base-' + i) || issue('deduction-key-' + i) || issue('deduction-' + i) || issue('deduction-rate-' + i) }}
          </small>
          <small v-else-if="d.mode === 'baseRate' && deductionPreview(d)" class="note">
            个人基数 {{ d.base }} 元 × {{ d.rate }}% = {{ deductionPreview(d) }} 元
          </small>
        </div>
        <div class="quick">
          <button
            v-for="q in quickDeductions.filter(item=>!managed(item.key))"
            :key="q.key"
            type="button"
            class="btn sm"
            :disabled="managed(q.key)||deductions.some(d => d.key === q.key)"
            @click="addDeduction(q.key, q.mode)"
          >＋{{ q.key }}</button>
          <button type="button" class="btn sm" @click="addDeduction()">＋自定义扣款</button>
        </div>
        <p class="hint">
          比例扣款须逐项填写个人基数和比例。调整基本工资不会改变这些扣款。
        </p>
      </fieldset>

      <fieldset :disabled="busy">
        <label><span>备注 <em>{{ draft.note.length }} / 200</em></span>
          <textarea v-model="draft.note" rows="2" maxlength="200" placeholder="选填，例如调薪原因" /></label>
      </fieldset>
    </form>
    <div v-if="error" class="warning" role="alert">{{ error }}</div>
    <div class="estimate" aria-live="polite">
      <template v-if="estimate">
        <span>{{previewMonth}} 全勤试算（元）<small>不含当月调整</small></span>
        <span>应发<b>{{estimate.gross}}</b></span><span>扣款<b>{{estimate.fees}}</b></span><span>实发<b>{{estimate.net}}</b></span>
      </template>
      <span v-else>请补全项目并核对金额、比例和公司规则后查看试算</span>
    </div>
    <footer>
      <span><i>*</i> 必填项</span>
      <button class="btn" :disabled="busy" @click="cancel">取消</button>
      <button class="btn primary" :disabled="busy" form="salary-profile-form">{{ busy ? '保存中…' : '保存档案' }}</button>
    </footer>
  </dialog>
</template>

<style scoped>
.editor{padding:0;border:0;border-radius:18px;color:#20364a;width:min(780px,94vw);max-height:94dvh;box-shadow:0 22px 80px #10263338;font-size:14px}
.editor[open]{display:flex;flex-direction:column}
.editor::backdrop{background:#10243570}
summary{cursor:pointer;color:var(--primary);font-size:13px;padding:10px;background:#f1f8f6;border-radius:8px;margin-bottom:12px}
.estimate{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:#eff9f6;padding:12px 24px;color:#44645d;font-size:12px;font-variant-numeric:tabular-nums}
.estimate b,.estimate small{display:block;margin-top:4px}
.estimate b{font-size:16px;color:#183844}
.estimate span:last-child b{color:var(--primary)}
@media(max-width:560px){.estimate{padding:8px 14px}.estimate span:first-child{width:100%}.estimate small{display:inline;margin-left:8px}.estimate b{font-size:13px}}
header,footer,.symbol{display:flex;align-items:center}
header,footer{gap:12px;padding:18px 26px;flex:none}
header{background:#f3faf8;border-bottom:1px solid #deeee8;overflow-wrap:anywhere}
h2,p{margin:0}
h2{font-size:19px}
p,footer span,em{font-size:12px;color:#607487;line-height:1.55;font-weight:400}
p{margin-top:3px}
.symbol{background:#daf3eb;color:#007763;padding:11px;border-radius:13px}
.dismiss{margin-left:auto;background:none;color:#607487;font-size:25px;border:0;cursor:pointer}
form{padding:20px 26px;overflow:auto;overscroll-behavior:contain;min-height:0}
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
.editor input[readonly]{background:#f3f6f9;color:#607487;cursor:default}
.editor small{color:#b23529;font-size:12px}
.editor small.note{color:#607487}
.hint{color:#607487;font-size:12px;margin-top:10px}
.line-item{display:grid;gap:8px;align-items:center;margin-bottom:8px}
.income-row{grid-template-columns:1fr 105px 130px auto}
.deduction-row{grid-template-columns:minmax(0,1fr) 132px 104px auto}
.deduction-row.percentage{grid-template-columns:minmax(0,1fr) 155px 132px 88px auto}
.income-row .absence-base{grid-column:1/-1;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)}
.income-row .absence-base input{width:auto}
.extra-income{margin-top:12px}
.line-item small{grid-column:1/-1}
.rate-input{position:relative;display:block;min-width:0}
.rate-input input{padding-right:28px}
.rate-input em{position:absolute;right:11px;top:50%;transform:translateY(-50%);float:none;color:#607487;font-size:13px;pointer-events:none}
.quick{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.warning{padding:9px 26px;color:#914513;background:#fff6e7;font-size:13px}
footer{border-top:1px solid #deeee8}
footer span{margin-right:auto}
.remove{color:#b23529}
@media(max-width:540px){
  .fields{grid-template-columns:1fr}
  .income-row{grid-template-columns:1fr 90px}
  .deduction-row{grid-template-columns:1fr 96px auto}
  .deduction-row.percentage{grid-template-columns:1fr 85px auto}
  .deduction-row.percentage select{grid-column:1/-1}
  .deduction-row>input:first-child{grid-column:1/-1}
  header,footer,form{padding:14px 16px}
}
.personal{display:flex;flex-wrap:wrap;align-items:center;gap:12px;font-size:13px;border-top:1px solid #e2eceb;padding:12px 0}
.personal input{width:115px}
.personal strong{margin-left:auto;color:var(--primary)}
</style>
