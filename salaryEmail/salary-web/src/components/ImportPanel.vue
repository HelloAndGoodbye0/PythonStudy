<script setup lang="ts">
import Icon from './Icon.vue'
import { ref } from 'vue'
import { api } from '../api'
import type { ImportResult } from '../../shared/types'

const props = defineProps<{ replaceMode?:boolean; source: string | null; importedAt:string|null }>()
const emit = defineEmits<{
  (e: 'imported', v: ImportResult): void
  (e: 'cleared'): void
  (e: 'error', v: string): void
}>()

const fileInput = ref<HTMLInputElement | null>(null)
const over = ref(false)
const loading = ref(false)
const headers = ref<string[]>([])
const warnings = ref<string[]>([])
/** 识别结果（前端展示用） */
const detected = ref<{ name: string; email: string; empNo: string }>({
  name: '',
  email: '',
  empNo: '',
})

/** 这一列被识别成了什么，用于在列清单里标出来 */
function roleOf(h: string) {
  if (h === detected.value.name) return '姓名列'
  if (h === detected.value.empNo) return '工号列'
  if (h === detected.value.email) return '邮箱列'
  return ''
}

function apply(res: ImportResult) {
  headers.value = res.headers
  detected.value = {
    name: res.nameColumn,
    email: res.emailColumn,
    empNo: res.empNoColumn,
  }
  warnings.value = res.warnings
  emit('imported', res)
}

async function upload(file: File) {
  if(loading.value) return
  if(props.source&&!confirm('替换当前工资表将取消预约，原批次仍保留在历史中。继续导入吗？')) return
  loading.value = true
  try {
    apply(await api.importFile(file))
  } catch (e: any) {
    emit('error', e.message)
  } finally {
    loading.value = false
  }
}

function onDrop(e: DragEvent) {
  over.value = false
  const f = e.dataTransfer?.files?.[0]
  if (f) upload(f)
}

function onPick(e: Event) {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0]
  if (f) upload(f)
  el.value = ''
}

async function clearData() {
  if (!confirm('确认移除当前工作表并取消预约？历史批次、工资明细和发送日志仍会保留。')) return
  await api.clear()
  headers.value = []
  warnings.value = []
  emit('cleared')
}
</script>

<template>

  <div class="card import-card" :class="{compact:source&&!replaceMode}">
    <div class="panel-head">
      <h3>{{source?'当前工资表':'请选择要发送的工资表'}}</h3>
      <a href="/salary-template.csv" download="工资表模板.csv" class="text-btn"><Icon name="download" :size="16"/>下载模板</a>
    </div>
    <input ref="fileInput" type="file" accept=".xlsx,.xlsm,.csv" hidden @change="onPick" />
    <div class="import-body">
      <button type="button" class="drop" :class="{over}" :disabled="loading"
        @dragover.prevent="over=true" @dragleave.prevent="over=false" @drop.prevent="onDrop" @click="fileInput?.click()">
        <img src="/upload.svg" alt=""/>
        <span class="copy">
          <strong>{{loading?'正在解析工资表…':source||'拖拽工资表到此处'}}</strong>
          <span class="mini">{{source&&importedAt?new Date(importedAt).toLocaleString('zh-CN')+' 导入':'支持 XLSX、XLSM、CSV 格式，最大 10 MB'}}</span>
          <span class="btn primary"><Icon name="upload" :size="16"/>{{source?'更换文件':'选择文件'}}</span>
        </span>
      </button>
      <div v-if="!source" class="steps">
        <h4>发送流程</h4>
        <div><i>1</i><span><b>导入工资表</b>按工号匹配员工和邮箱</span></div>
        <div><i>2</i><span><b>核对工资及员工</b>勾选员工，或点击「选中待发送」</span></div>
        <div><i>3</i><span><b>确认发送</b>先模拟演练，或核对后直接发送</span></div>
        <div><i>4</i><span><b>发送结果</b>导出报告，核对失败人员</span></div>
      </div>
      <div v-else><p>更换后保留历史记录，取消当前预约。</p><button class="text-btn remove" @click="clearData">移除工作表</button></div>
    </div>
    <details v-if="headers.length" style="margin-top:12px">
      <summary>查看识别结果 · {{headers.length}} 列</summary>
      <div class="mini muted" style="margin-bottom: 6px">
        表格里的列（{{ headers.length }}）：
        <span v-for="(h, i) in headers" :key="h"
          ><span :style="roleOf(h) ? { color: 'var(--success)', fontWeight: 600 } : undefined">{{
            h
          }}</span
          ><span v-if="roleOf(h)" class="mini muted">「{{ roleOf(h) }}」</span
          ><span v-if="i < headers.length - 1"> · </span></span
        >
      </div>

      <div class="mini muted">
        用于匹配：姓名列「<b>{{ detected.name || '—' }}</b>」· 工号列「<b>{{
          detected.empNo || '—'
        }}</b>」· 邮箱列「<b>{{ detected.email || '无 → 全部按通讯录匹配' }}</b>」
      </div>
    </details>

    <div v-if="warnings.length" class="alerts">
      <b>导入提醒</b>
      <ul>
        <li v-for="w in warnings" :key="w">{{ w }}</li>
      </ul>
    </div>
  </div>
</template>
