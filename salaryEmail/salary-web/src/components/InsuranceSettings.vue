<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue'
import { req } from '../api'
import { policyFor, insuranceKeys, insuranceAmount, validateRules, type Policy } from '../../shared/insurance'
const policies = defineModel<Policy[]>({ required: true })
const emit=defineEmits<{month:[string]}>()
const props=defineProps<{initialMonth?:string}>()
const month = ref(props.initialMonth||new Date(Date.now() + 28800000).toISOString().slice(0, 7))
watch(month,m=>{if(m)emit('month',m)})
const policy = computed(() => policyFor(policies.value, month.value))
const extras = ref<{ key: string; mode: string; base: string; rate: string; amount: string }[]>([])
async function addProject() {
  extras.value.push({ key: '', mode: 'fixed', base: '', rate: '', amount: '' })
  await nextTick()
  document.querySelector<HTMLInputElement>('.insurance .extra:last-of-type input')?.focus()
}
const rows = ref<{ key: string; enabled: boolean; base: string; rate: string }[]>([])
const busy = ref(false),
  message = ref(''),
  error = ref('')
const previousMonth = computed(() => {
  if (!month.value) return ''
  const [year, m] = month.value.split('-').map(Number)
  return new Date(Date.UTC(year, m - 2, 1)).toISOString().slice(0, 7)
})
const previous = computed(() => policyFor(policies.value, previousMonth.value))
const copied = ref(false)
function fill(source?: Policy) {
  extras.value = (source?.rules ?? [])
    .filter((r) => !insuranceKeys.includes(r.key))
    .map((r) => ({
      key: r.key,
      mode: r.amount !== undefined ? 'fixed' : 'rate',
      amount: String(r.amount ?? ''),
      base: String(r.base ?? ''),
      rate: String(r.rate ?? ''),
    }))
  rows.value = insuranceKeys.map((key) => {
    const r = source?.rules.find((t) => t.key === key)
    return { key, enabled: !!r, base: String(r?.base ?? ''), rate: String(r?.rate ?? '') }
  })
}
function copyPrevious() {
  if (!previous.value) return
  fill(previous.value)
  copied.value = true
  message.value = error.value = ''
}
function reset() {
  fill(policy.value)
  copied.value = false
  message.value = error.value = ''
}
watch([month, policies], reset, { immediate: true, flush: 'sync' })
async function save() {
  error.value = message.value = ''
  try {
    if (extras.value.some((r) => insuranceKeys.includes(r.key.trim())))
      throw Error('社保项目请直接在上方勾选')
    const rules = validateRules([
      ...rows.value
        .filter((r) => r.enabled)
        .map((r) => ({ key: r.key, base: Number(r.base), rate: Number(r.rate) })),
      ...extras.value.map((r) =>
        r.mode === 'fixed'
          ? { key: r.key.trim(), amount: Number(r.amount) }
          : { key: r.key.trim(), base: Number(r.base), rate: Number(r.rate) },
      ),
    ])
    if (!month.value) throw Error('请选择生效月份')
    if (
      !confirm(
        '确认从 ' +
          month.value +
          ' 起应用公司统一扣款设置？同名个人旧扣款将由启用的规则替代。已有草稿需重新生成，锁定工资不变。',
      )
    )
      return
    busy.value = true
    const revision = policies.value.find((p) => p.month === month.value)?.revision
    policies.value = await req<Policy[]>('/api/payroll/insurance', {
      method: 'POST',
      body: JSON.stringify({ month: month.value, rules, revision }),
    })
    await nextTick()
    message.value = '已保存，请重新生成受影响月份的工资草稿'
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <details open class="card insurance">
    <summary>
      社保与自定义扣款
      <small>{{
        policy?.rules.length ? policy.month + ' 起执行 ' + policy.rules.length + ' 项' : '未启用统一扣款'
      }}</small>
    </summary>
    <fieldset :disabled="busy">
      <div class="quick">
        <label>生效月份 <input type="month" v-model="month" /></label>
        <button type="button" class="btn sm" :disabled="!previous?.rules.length" @click="copyPrevious">
          沿用上月标准{{ previousMonth ? '（' + previousMonth + '）' : '' }}
        </button>
        <button type="button" v-if="copied" class="text-btn" @click="reset">恢复原设置</button>
      </div>
      <p role="status" class="source" v-if="month">
        <template v-if="copied"
          >已带入 {{ previousMonth }} 的标准，请核对后保存为 {{ month }} 的设置。上月数据不会改变。</template
        >
        <template v-else-if="policy?.rules.length && policy.month !== month"
          >{{ month }} 已自动沿用 {{ policy.month }} 起执行的标准，无需重复保存。</template
        >
        <template v-else-if="!previous?.rules.length"
          >上月未启用公司统一扣款标准，暂无可复制的设置。</template
        >
        <template v-else>{{ month }} 已有独立设置，可用上月标准替换，保存后生效。</template>
      </p>
      <span v-if="policies.length">已保存月份 </span>
      <button v-for="p in policies" :key="p.month" class="text-btn" @click="month = p.month">
        {{ p.month }}
      </button>
      <h4>社保个人缴费</h4>
      <p>填写个人缴费部分。启用后全员默认采用统一标准，员工档案可单独调整。未启用的险种仍按薪资档案中的设置扣款。</p>
      <div class="insurance-row" v-for="(r, i) in rows" :key="r.key">
        <label><input type="checkbox" v-model="r.enabled" /> {{ r.key }}</label>
        <label
          >基数（元）<input
            type="number"
            min="0.01"
            step="0.01"
            :aria-label="r.key + '基数'"
            v-model="r.base"
            :disabled="!r.enabled"
        /></label>
        <label
          >个人比例（%）<input
            type="number"
            min="0.01"
            max="100"
            step="0.01"
            :aria-label="r.key + '比例'"
            v-model="r.rate"
            :disabled="!r.enabled"
        /></label>
        <strong>{{
          r.enabled && Number(r.base) > 0 && Number(r.rate) > 0
            ? '¥' + (insuranceAmount(+r.base, +r.rate) / 100).toFixed(2)
            : '—'
        }}</strong>
        <button
          v-if="i === 0"
          class="text-btn"
          :disabled="!r.base || !r.enabled"
          @click="rows.forEach((t) => (t.base = r.base))"
        >
          基数应用到三项
        </button>
      </div>
      <div class="quick extra-head">
        <h4>自定义扣款</h4>
        <button type="button" class="btn sm" @click="addProject">＋ 新增项目</button>
      </div>
      <p>住房公积金可按基数和比例计算，住宿费可设固定金额。项目名称用于匹配个人例外，改名后请重新核对。</p>
      <div class="insurance-row extra" v-for="(item, i) in extras" :key="i">
        <label>项目名称<input v-model="item.key" maxlength="30" placeholder="如住房公积金" /></label>
        <select aria-label="扣款计算方式" v-model="item.mode">
          <option value="fixed">固定金额</option>
          <option value="rate">基数 × 比例</option>
        </select>
        <label v-if="item.mode === 'fixed'"
          >金额（元）<input type="number" min="0.01" step="0.01" v-model="item.amount"
        /></label>
        <template v-else>
          <label>基数（元）<input type="number" min="0.01" step="0.01" v-model="item.base" /></label>
          <label>比例（%）<input type="number" min="0.01" max="100" step="0.01" v-model="item.rate" /></label>
          <strong>¥{{ (insuranceAmount(Number(item.base), Number(item.rate)) / 100).toFixed(2) }}</strong>
        </template>
        <button type="button" class="text-btn" @click="extras.splice(i, 1)">移除</button>
      </div>
      <p>同月保存会更新该月设置，后续月份沿用至下一版生效。停用后同名旧扣款恢复生效。</p>
      <p class="alerts" v-if="error">{{ error }}</p>
      <button class="btn primary" @click="save">保存公司统一扣款设置</button> {{ message }}
    </fieldset>
  </details>
</template>
<style scoped>
.insurance {
  padding: 18px;
  margin-bottom: 16px;
}
summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--primary);
}
small {
  margin-left: 10px;
  color: var(--muted);
}
fieldset {
  border: none;
  padding: 16px 0 0;
  min-width: 0;
  font-size: 14px;
}
.quick {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.source {
  color: var(--primary);
  background: #edf8f5;
  border-radius: 8px;
  padding: 10px 14px;
}
.extra-head {
  justify-content: space-between;
}
.extra input:not([type='number']) {
  width: 150px;
}
.insurance-row {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 12px 0;
  border-top: 1px solid #e1ebec;
}
label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
input[type='number'] {
  width: 110px;
}
strong {
  min-width: 84px;
}
p {
  line-height: 1.6;
  color: var(--muted);
}
</style>
