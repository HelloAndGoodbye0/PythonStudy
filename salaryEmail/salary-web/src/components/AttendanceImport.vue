<script setup lang="ts">
import { computed, ref } from 'vue'
import { req } from '../api'
import type { Period, Preview, View } from '../../shared/attendance'
const props = defineProps<{ period: Period; url: string; switchMonth: (target:string) => Promise<void> }>()
const emit = defineEmits<{ done: [v: View]; loading: [busy: boolean] }>()
const replacing = computed(() => props.period.punches.length > 0 || props.period.resolutions.length > 0)
const file = ref<File>()
const line = ref(1),
  sheet = ref(''),
  sheets = ref<string[]>([])
const format = ref('auto'),
  remember = ref(true)
const labels: Record<string, string> = {
  empNo: '工号',
  name: '姓名（可选）',
  stamp: '打卡时间',
  date: '日期',
  start: '上班时间',
  end: '下班时间',
  device: '设备编号（可选）',
  punchType: '打卡类型（可选）',
  note: '备注（可选）',
}
const map = ref<Record<string, number>>({})
const result = ref<Preview & { token: string }>()
const busy = ref(false),
  error = ref(''),
  dirty = ref(false)
const mode = computed(() => (format.value === 'auto' ? result.value?.format : format.value))
const fields = computed(() => [
  'empNo',
  'name',
  ...(mode.value === 'pair' ? ['date', 'start', 'end'] : mode.value === 'flow' ? ['stamp', 'date'] : []),
  'punchType',
  'device',
  'note',
])
function reset() {
  map.value = {}
  result.value = undefined
  dirty.value = true
}
function pick(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  sheet.value = ''
  sheets.value = []
  reset()
  if (file.value) read()
}
async function changeMonth(target: string) {
  if (busy.value) return
  busy.value = true
  emit('loading', true)
  try {
    await props.switchMonth(target)
    result.value = undefined
    busy.value = false
    await read()
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
    emit('loading', false)
  }
}
async function read(commit = false) {
  if (!file.value || busy.value) return
  busy.value = true
  emit('loading', true)
  error.value = ''
  try {
    const fd = new FormData()
    fd.append('file', file.value)
    for (const [k, v] of Object.entries({
      version: props.period.version,
      revision: props.period.revision ?? '',
      line: line.value,
      sheet: sheet.value,
      format: format.value,
      mapping: JSON.stringify(map.value),
      remember: remember.value,
    }))
      fd.append(k, String(v))
    if (commit && result.value) fd.append('token', result.value.token)
    const path = props.url + '/import'
    if (commit) {
      const v = await req<View>(path, { method: 'POST', body: fd })
      emit('done', v)
    } else {
      const r = await req<Preview & { token: string }>(path, { method: 'POST', body: fd })
      result.value = r
      map.value = { ...r.mapping }
      sheet.value = r.sheet
      sheets.value = r.sheets
      dirty.value = false
    }
  } catch (e: any) {
    error.value = e.message
    dirty.value = true
  } finally {
    busy.value = false
    emit('loading', false)
  }
}
</script>
<template>
  <fieldset :disabled="busy" class="importer">
    <div class="toolbar">
      <a class="btn" :href="url + '/export?template=1'">下载 Excel 模板</a>
      <label
        >表头行 <input type="number" v-model.number="line" min="1" @input="reset" style="width: 72px"
      /></label>
      <select aria-label="文件格式" v-model="format" @change="reset">
        <option value="auto">自动识别格式</option>
        <option value="flow">打卡流水</option>
        <option value="pair">上下班记录</option>
        <option value="wide">整月横表</option>
      </select>
      <select
        v-if="sheets.length > 1"
        v-model="sheet"
        aria-label="工作表"
        @change="() => {
          reset()
          read() }
        "
      >
        <option v-for="s in sheets" :key="s">{{ s }}</option>
      </select>
    </div>
    <p class="muted">
      选择 {{ period.month }} 的 Excel 或 UTF-8
      CSV，以工号匹配当月名单。时间按北京时间填写，横表每格用空格或换行分隔多个时间。
    </p>
    <div class="toolbar">
      <input type="file" accept=".csv,.xlsx,.xlsm" aria-label="选择考勤文件" @change="pick" />
      <button class="btn" :disabled="!file" @click="read()">{{ busy ? '处理中…' : '重新预览' }}</button>
    </div>
    <template v-if="result">
      <b>字段匹配 · {{ mode === 'flow' ? '打卡流水' : mode === 'pair' ? '上下班记录' : '整月横表' }}</b>
      <div class="mapping">
        <label v-for="key in fields" :key="key"
          >{{ key === 'date' && mode === 'flow' ? '日期（时间中含日期可不选）' : labels[key] }}
          <select v-model="map[key]" @change="dirty = true">
            <option :value="-1">不匹配</option>
            <option v-for="(h, i) in result.headers" :key="i" :value="i">
              {{ i + 1 }} · {{ h || '空表头' }}
            </option>
          </select>
        </label>
      </div>
      <p v-if="dirty" class="alerts">配置已改变，请重新预览。</p>
      <template v-else>
        <div class="alerts" v-if="result.suggestedMonth" role="alert">
          <b>{{result.errors[0]}}</b>
          <p>没有写入打卡记录。切换月份后会使用目标月份的员工名单重新匹配。</p>
          <button class="btn primary" @click="changeMonth(result.suggestedMonth)">切换到 {{result.suggestedMonth}} 并重新预览</button>
        </div>
        <div class="alerts" v-else-if="result.errors.length" role="alert">
          未导入，请修正后重试（最多显示 30 条）
          <div v-for="(e, i) in result.errors" :key="i">{{ e }}</div>
        </div>
        <p v-if="!result.suggestedMonth">
          表内员工 {{ result.matched }} 人 · 有效打卡 {{ result.added }} 条 · 跳过表内重复
          {{ result.duplicates }} 条
        </p>
        <div v-if="replacing && !result.errors.length && result.added" class="alerts" role="alert">
          <b>将覆盖 {{ period.month }} 整月数据</b>
          <p>确认后清除原有 {{ period.punches.length }} 条打卡（含补卡和作废记录）及
            {{ period.resolutions.length }} 条异常核对。新表未包含的员工和日期也会清空。其他月份不受影响。</p>
        </div>
        <div class="samples" v-if="result.sample.length">
          <span v-for="(v, i) in result.sample" :key="i"
            >{{ v.name }}　{{ v.date }} {{ v.time }}</span
          >
        </div>
        <div class="toolbar" v-if="!result.suggestedMonth">
          <label><input type="checkbox" v-model="remember" />记住本次列名匹配</label>
          <span class="spacer" />
          <button class="btn primary" :disabled="!!result.errors.length || !result.added" @click="read(true)">
            {{ replacing ? '确认覆盖整月' : '确认导入' }} {{ result.added }} 条
          </button>
        </div>
      </template>
    </template>
    <div class="alerts" v-if="error" role="alert">{{ error }}</div>
  </fieldset>
</template>
<style scoped>
.importer {
  border: 0;
  padding: 0;
  min-width: 0;
  margin: 0;
}
.toolbar {
  flex-wrap: wrap;
}
input,
select {
  max-width: 100%;
}
.mapping,
.samples {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
  gap: 10px;
  padding: 12px 0;
}
.mapping label {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.samples {
  background: #f3f8f9;
  padding: 12px;
  border-radius: 9px;
  font-size: 13px;
}
a {
  text-decoration: none;
}
</style>
