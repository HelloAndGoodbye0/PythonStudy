<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import MailPreview from './MailPreview.vue'
import { api } from '../api'
import { classify, separator } from '../../shared/payroll'
import { renderHtml, renderSubject } from '../../shared/render'
import type { SlipStyle } from '../../shared/types'
const style = defineModel<SlipStyle>('styleData', { required: true })
const subject = defineModel<string>('subject', { required: true })
const footer = defineModel<string>('footer', { required: true })
const fields = ref<string[]>([])
const error = ref('')
onMounted(async () => {
  try {
    fields.value = await api.fields()
  } catch {
    error.value = '读取工资字段失败，请刷新'
  }
})
const sample:Record<string,string> = {
  工号:'TEST006', 部门:'客服部', 基本工资:'4800', 岗位工资:'750', 绩效奖金:'650',
  全勤奖:'0', 加班补贴:'320', 应发合计:'6520', 减:'', 养老保险:'420',
  医疗保险:'105', 失业保险:'26.25', 住房公积金:'350', 个人所得税:'18',
  请假扣款:'125', 其他扣款:'50', 扣款合计:'1094.25', 实发总计:'5425.75', 备注:'请假及餐费扣款',
}
const keys = computed(() => fields.value.length ? fields.value : Object.keys(sample))
const options = computed(() => [...new Set([...keys.value, '扣款合计'])])
const preview = computed(() => {
  const demo = {
    id: 'sample',
    sheet: '明细',
    name: '示例员工',
    email: '',
    valid: true,
    items: keys.value.map((key) => ({
      key,
      value: sample[key] ?? (key.includes('实发') ? '5425.75' : '示例'),
      bold: /合计|实发|^减$/.test(key),
    })),
  }
  for (const item of demo.items) if (separator.test(item.key)) item.value = ''
  for (const [item,kind] of classify(demo.items).fields) {
    if (item.value === '示例' && (kind === 'deduction' || kind === 'income')) item.value = '0'
  }
  const title = renderSubject(subject.value, demo.sheet, demo.name)
    .replaceAll('{month}', '2026-10')
    .replaceAll('{type}', '月度工资')
  return renderHtml(demo, title, footer.value, style.value)
})
function toggle(k: string) {
  style.value.hidden = style.value.hidden.includes(k)
    ? style.value.hidden.filter((x) => x !== k)
    : [...style.value.hidden, k]
}
function logo(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 50 * 1024) {
    error.value = '请使用不超过 50 KB 的 PNG 或 JPG'
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    style.value.logo = String(reader.result)
    error.value = ''
  }
  reader.readAsDataURL(file)
}
</script>
<template>
  <div class="editor">
    <div>
      <label class="field"
        >公司名称<input type="text" maxlength="80" v-model="style.company" placeholder="可留空"
      /></label>
      <div class="toolbar">
        主题色
        <button
          v-for="c in ['#008575', '#1d4ed8', '#30415f', '#7843a5', '#a64328']"
          :key="c"
          class="swatch"
          :style="{ background: c }"
          :aria-label="c"
          @click="style.color = c"
        >
          {{ style.color === c ? '✓' : '' }}
        </button>
        <input type="color" v-model="style.color" aria-label="自定义颜色" />
      </div>
      <div class="toolbar">
        <label class="btn sm"
          >上传 Logo<input hidden type="file" accept="image/png,image/jpeg" @change="logo"
        /></label>
        <button class="btn sm" v-if="style.logo" @click="style.logo = ''">移除</button
        ><small>PNG / JPG，最大 50 KB</small>
      </div>
      <p v-if="error" class="alerts">{{ error }}</p>
      <label class="field"
        >主题<input type="text" v-model="subject" maxlength="200" /><small
          >{month} 月份 · {type} 类型 · {name} 姓名 · {sheet} 工作表</small
        ></label
      >
      <label class="field">页脚及联系方式<textarea rows="3" maxlength="2000" v-model="footer" /></label>
      <b>显示字段</b>
      <p class="mini muted">
        {{
          fields.length
            ? '按当前工资表列名设置，实发金额始终保留。'
            : '当前使用示例列名，导入工资表后可按实际列名调整。'
        }}
      </p>
      <div class="toolbar">
        <label class="check" v-for="k in options" :key="k"
          ><input
            type="checkbox"
            :checked="!style.hidden.includes(k)"
            :disabled="k.includes('实发')"
            @change="toggle(k)"
          />{{ k }}</label
        >
      </div>
      <button v-if="style.hidden.length" class="text-btn" @click="style.hidden = []">
        恢复全部字段（已隐藏 {{ style.hidden.length }} 项）
      </button>
    </div>
    <div>
      <p class="mini muted">实时预览 · 使用虚拟金额</p>
      <MailPreview title="模板实时预览" :html="preview" />
    </div>
  </div>
</template>
<style scoped>
.editor {
  display: grid;
  grid-template-columns: minmax(0,1fr) minmax(0,1.15fr);
  gap: 28px;
  margin-bottom: 18px;
}
.field {
  margin-bottom: 14px;
}
.swatch {
  height: 26px;
  width: 26px;
  border: 0;
  border-radius: 50%;
  color: white;
}
small {
  color: var(--muted);
}
@media (max-width: 800px) {
  .editor {
    grid-template-columns: 1fr;
  }
}
</style>
