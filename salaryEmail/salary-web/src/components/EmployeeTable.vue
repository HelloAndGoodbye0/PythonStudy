<script setup lang="ts">
import Icon from './Icon.vue'
import { computed, ref,watch } from 'vue'
import type { EmployeeSummary } from '../../shared/types'

const props = defineProps<{ busy:boolean; employees: EmployeeSummary[]; selected: string[] }>()
const emit = defineEmits<{
  (e: 'update:selected', v: string[]): void
  (e: 'preview', id: string): void
  (e: 'send-one', id: string): void
  (e: 'send-selected', ids: string[]): void
  (e: 'bind', id: string): void
  (e: 'resolve'): void
}>()

const keyword = ref('')
const status=defineModel<string>('status',{required:true})
const sheet = ref('all')

const sheets = computed(() => [...new Set(props.employees.map((e) => e.sheet))])

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return props.employees.filter((e) => {
    if (kw && !`${e.empNo||''} ${e.name} ${e.email}`.toLowerCase().includes(kw)) return false
    if (sheet.value !== 'all' && e.sheet !== sheet.value) return false
    if (status.value === 'invalid') return !e.valid
    if(status.value==='attention') return !e.valid||e.lastStatus==='failed'||e.lastStatus==='unknown'
    if (status.value === 'pending') return e.valid&&e.lastStatus === null
    if (status.value === 'success') return e.lastStatus === 'success'
    if (status.value === 'failed') return e.lastStatus === 'failed'
    return true
  })
})

const eligible=(e:EmployeeSummary)=>e.valid&&(!e.lastStatus||e.lastStatus==="failed")
const visibleIds = computed(() => filtered.value.filter(eligible).map((e) => e.id))
const allChecked = computed(
  () => visibleIds.value.length > 0 && visibleIds.value.every((id) => props.selected.includes(id)),
)
const selectionNotice = ref('')
watch([() => keyword.value.trim().toLowerCase(), sheet, status], () => {
  if (!props.selected.length) return
  selectionNotice.value = '筛选条件已变更，已清空原先勾选的 ' + props.selected.length + ' 人。请重新选择。'
  setSelected([])
})
watch(() => props.selected.length, count => { if (count) selectionNotice.value = '' })
watch(()=>props.employees,()=>{if(!sheets.value.includes(sheet.value))sheet.value='all'})
const selectedSet = computed(() => new Set(props.selected))
const unmatched = computed(() => props.employees.filter((e) => !e.valid).length)

function setSelected(ids: string[]) {
  emit('update:selected', ids)
}

function toggle(id: string) {
  setSelected(
    props.selected.includes(id) ? props.selected.filter((x) => x !== id) : [...props.selected, id],
  )
}

function toggleAll() {
  if (allChecked.value) setSelected(props.selected.filter((id) => !visibleIds.value.includes(id)))
  else setSelected(visibleIds.value)
}

function pickBy(pred: (e: EmployeeSummary) => boolean) {
  setSelected(filtered.value.filter(eligible).filter(pred).map(e=>e.id))
}

const sourceText: Record<string, string> = {
  contact: '员工档案',
  sheet: '表格',
  manual: '手动',
  none: '未匹配',
}
const pending = computed(()=>filtered.value.filter(e=>e.valid&&!e.lastStatus))
const nextHint = computed(()=>{
  if(props.selected.length) return '已选 '+props.selected.length+' 人，下一步核对邮箱和金额'
  if(!filtered.value.length) return '请更改搜索或筛选条件'
  if(filtered.value.every(e=>e.lastStatus==='success')) return '当前列表已全部发送，无需再次发送'
  if(!filtered.value.some(e=>e.valid)) return '请先为员工补全邮箱'
  return pending.value.length?'请勾选员工，或点击「选中待发送」':'请先核对发送状态，再勾选员工'
})
const selectedCount = computed(() => props.selected.length)
</script>

<template>

  <div class="card roster" id="roster">
    <div class="panel-head">
      <h3>选择员工 <span class="count">{{filtered.length}}</span></h3>
      <span class="mini muted" aria-live="polite">{{nextHint}}</span>
      <span class="spacer"/>

      <button class="text-btn" v-if="employees.length" @click="emit('resolve')"><Icon name="refresh" :size="15"/>重新匹配</button>

    </div>
    <div v-if="employees.length" class="toolbar">
      <label class="search"><Icon name="search" :size="16"/><input v-model="keyword" type="text" placeholder="搜索工号、姓名或邮箱"/></label>
      <select v-model="sheet">
        <option value="all">全部工资条</option>
        <option v-for="s in sheets" :key="s" :value="s">{{ s }}</option>
      </select>
      <select v-model="status">
        <option value="all">全部状态</option>
        <option value="attention">需处理</option>
        <option value="pending">待发送</option>
        <option value="success">已发送</option>
        <option value="failed">发送失败</option>
        <option value="invalid">邮箱待处理</option>
      </select>
      <button v-if="pending.length && !pending.every(e=>selectedSet.has(e.id))" class="btn sm" :class="{primary:!selectedCount}" @click="pickBy(e=>e.valid&&!e.lastStatus)">选中待发送（{{pending.length}} 人）</button>
      <button v-if="filtered.some(e=>e.lastStatus==='failed')" class="btn sm" @click="pickBy((e) => e.lastStatus === 'failed')">选中失败</button>

      <button v-if="selectedCount" class="btn sm" @click="setSelected([])">清空选择</button>
      <span class="spacer"/>
      <span class="mini muted">已选 {{selectedCount}} 人 · 下一步仅核对，不发邮件</span>
      <span v-if="selectionNotice" class="selection-notice mini" role="status">{{selectionNotice}}</span>
    </div>
    <div v-if="unmatched" class="alerts" style="margin-bottom:12px">
      有 <b>{{ unmatched }}</b> 人还没有可用邮箱，请点该行「补邮箱」手动指定，或到「员工管理」更新员工档案。
    </div>

    <div class="table-wrap">
      <table class="grid">
        <thead>
          <tr>
            <th style="width: 36px"><input type="checkbox" aria-label="全选当前结果" :disabled="busy || !visibleIds.length" :checked="allChecked" @change="toggleAll" /></th>
            <th>工号</th><th>姓名</th>
            <th>邮箱</th>
            <th>来源</th>
            <th>工资条</th>
            <th style="text-align: right">实发金额</th>
            <th>发送状态</th>
            <th style="width: 170px">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in filtered" :key="e.id" :class="{picked:selectedSet.has(e.id)}">
            <td><input type="checkbox" :aria-label="'选择'+e.name" :disabled="!eligible(e)" :checked="selectedSet.has(e.id)" @change="toggle(e.id)" /></td>
            <td>{{e.empNo||"—"}}</td><td>{{ e.name || '(无姓名)' }}</td>
            <td>
              {{ e.email || '—' }}
              <span v-if="!e.valid" class="mini" style="color: var(--danger)">待补</span>
            </td>
            <td>
              <span class="badge" :class="e.emailSource === 'none' ? 'warn' : 'pending'">
                {{ sourceText[e.emailSource] || '—' }}
              </span>
            </td>
            <td>{{ e.sheet }}</td>
            <td class="num">{{ e.total || '—' }}</td>
            <td>
              <span v-if="!e.valid" class="badge warn">待处理</span>
              <span
                v-else-if="e.lastStatus === 'success'"
                class="badge success"
                :title="e.lastTime ? '发送时间 ' + new Date(e.lastTime).toLocaleString('zh-CN') : ''"
              >
                已发送
              </span>
              <span
                v-else-if="e.lastStatus === 'failed'"
                class="badge failed"
                :title="
                  (e.lastError || '') +
                  (e.lastTime ? '（' + new Date(e.lastTime).toLocaleString('zh-CN') + '）' : '')
                "
              >
                失败
              </span>
              <span v-else-if="e.lastStatus==='unknown'||e.lastStatus==='sending'" class="badge warn">{{e.lastStatus==='unknown'?'待核对':'发送中'}}</span>
              <span v-else class="badge pending">未发送</span>
            </td>
            <td>
              <div class="row-actions">
                <button class="btn sm" @click="emit('preview', e.id)">预览 / 测试</button>
                <button class="btn sm" v-if="eligible(e)" :disabled="busy" @click="emit('send-one', e.id)">单独核对</button>
                <button class="btn sm" v-if="e.valid&&e.lastStatus==='success'" :disabled="busy" @click="emit('send-one',e.id)">单独重发核对</button>
                <button class="btn sm" @click="emit('bind', e.id)">{{e.valid?'改邮箱':'补邮箱'}}</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="selectedCount" class="review-actions">
      <b>已选 {{selectedCount}} 人 · 下一步仅核对，不发邮件</b><span class="spacer"/>
      <button class="btn primary" :disabled="busy" @click="emit('send-selected', props.selected)">
        {{busy?'检查中…':'下一步：确认发送'}} →
      </button>
    </div>
    <div v-if="!filtered.length" class="empty"><Icon name="inbox" :size="38"/>{{employees.length?'没有符合筛选条件的员工':'选择工资条后，员工明细将显示在这里'}}</div>
  </div>
</template>

<style scoped>
.selection-notice{flex-basis:100%;color:#805020}
</style>
