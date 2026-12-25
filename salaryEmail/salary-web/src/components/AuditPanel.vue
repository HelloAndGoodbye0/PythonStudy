<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { api, type AuditEntry } from '../api'
import Icon from './Icon.vue'

const emit = defineEmits<{ (e: 'error', message: string): void }>()

const entries = ref<AuditEntry[]>([])
const busy = ref(false)
const error = ref('')
const keyword = ref('')
const role = ref('')
const day = ref('')
const page = ref(1)
const size = 20
const roleLabels: Record<string, string> = {
  admin: '管理员',
  hr: '人事',
  finance: '财务',
  employee: '员工',
  scheduler: '定时任务',
  unknown: '历史角色未知',
  guest: '未登录',
}
/** 旧版本按原始请求记录，这里补一份可读名称，仍可展开查看原文 */
const legacy: Record<string, string> = {
  'POST /auth/login': '登录请求',
  'POST /auth/logout': '退出登录',
  'PUT /settings': '保存邮件设置',
  'POST /settings/test': '发送测试邮件',
  'POST /import': '导入工资表',
  'DELETE /employees': '移除当前工资表',
  'DELETE /contacts': '删除员工档案',
  'POST /contacts': '维护员工资料',
  'POST /departments': '维护部门',
  'POST /employees/bind': '修改收件邮箱',
  'POST /employees/resolve': '重新匹配邮箱',
  'POST /simulate': '模拟发送',
  'POST /test-slip': '测试单人工资条',
  'POST /send': '提交发送任务',
  'POST /batch': '保存或确认工资批次',
  'POST /reconcile': '核对发送结果',
  'PUT /schedule': '修改预约',
  'POST /schedule/run': '立即执行预约',
  'POST /auth/password': '修改登录密码',
}
const text = (value: string) => value.toLowerCase()
const matches = (q: string, value: string) => text(value).includes(text(q).trim())
function describe(raw: string) {
  const bare = raw.replace(/^(?:admin|hr|finance|guest) /, '')
  const m = bare.match(/^([A-Z]+) (\/\S+) (\d{3})$/)
  if (!m) {
    return raw.replace(/^人工核对 (\S+) (success|failed)$/, (_, id, s) =>
      '人工核对 ' + String(id).slice(0, 8) + (s === 'success' ? ' · 已提交' : ' · 未提交'),
    )
  }
  const label =
    legacy[m[1] + ' ' + m[2]] ||
    (m[1] === 'POST' && m[2].endsWith('/cancel') ? '中止发送' : m[1] + ' ' + m[2])
  return label + (Number(m[3]) >= 400 ? ' · 失败（' + m[3] + '）' : '')
}
const failed = (raw: string) => /失败|failed/.test(raw) || /\s(?:4\d\d|5\d\d)$/.test(raw)
const isLegacy = (raw: string) =>
  /^(?:admin|hr|finance|guest) [A-Z]+ \/\S+ \d{3}$/.test(raw) ||
  /^[A-Z]+ \/\S+ \d{3}$/.test(raw) ||
  /^人工核对 /.test(raw)
const filtered = computed(() =>
  entries.value.filter(
    (a) =>
      (!role.value || a.role === role.value) &&
      (!day.value || new Date(a.time).toLocaleDateString('sv-SE') === day.value) &&
      matches(keyword.value, [a.actor, a.action, describe(a.action), a.batch].join(' ')),
  ),
)
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / size)))
const rows = computed(() => filtered.value.slice((page.value - 1) * size, page.value * size))
function reset() {
  keyword.value = ''
  role.value = ''
  day.value = ''
}
watch([keyword, role, day], () => (page.value = 1))
watch(pages, (n) => {
  if (page.value > n) page.value = n
})
const time = (v: string) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—')
const code = (id: string) => id?.slice(0, 8) || '—'
async function load() {
  busy.value = true
  error.value = ''
  try {
    entries.value = (await api.audit()).entries
  } catch (e: any) {
    error.value = e.message
    emit('error', e.message)
  } finally {
    busy.value = false
  }
}
onMounted(load)
</script>

<template>
  <section class="card audit">
    <div class="bar">
      <div>
        <h3>操作记录</h3>
        <p class="note">
          记录管理员、人事与财务对员工档案、考勤、薪资和工资条发送的敏感操作，保留最近 1000 条。点击操作内容可查看原始记录。
        </p>
      </div>
      <button class="btn sm" :disabled="busy" @click="load()">
        <Icon name="refresh" :size="15" />{{ busy ? '加载中…' : '刷新' }}
      </button>
    </div>
    <p v-if="error" class="alerts" role="alert">{{ error }}，请刷新重试。</p>
    <div v-else-if="busy" class="empty" role="status">正在读取操作记录…</div>
    <template v-else>
      <div class="toolbar">
        <label class="search"
          ><Icon name="search" :size="16" /><input
            v-model="keyword"
            type="text"
            placeholder="搜索操作人、操作内容或批次"
        /></label>
        <select v-model="role" aria-label="操作人角色">
          <option value="">全部角色</option>
          <option v-for="(label, key) in roleLabels" :key="key" :value="key">{{ label }}</option>
        </select>
        <input v-model="day" type="date" aria-label="操作日期" />
        <button class="text-btn" @click="reset">重置筛选</button>
        <span class="spacer" /><span class="muted">共 {{ filtered.length }} 条</span>
      </div>
      <div v-if="filtered.length" class="table-wrap">
        <table class="grid">
          <thead>
            <tr>
              <th style="width: 165px">操作时间</th>
              <th style="width: 200px">操作人</th>
              <th>操作内容</th>
              <th style="width: 110px">关联批次</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(a, i) in rows" :key="a.time + '-' + i">
              <td>{{ time(a.time) }}</td>
              <td>
                <b>{{ a.actor }}</b>
                <small
                  ><span class="badge" :class="{ unknown: a.role === 'unknown' }">{{
                    roleLabels[a.role] || a.role
                  }}</span></small
                >
              </td>
              <td class="wrap">
                <details v-if="isLegacy(a.action)">
                  <summary :class="{ failed: failed(a.action) }">{{ describe(a.action) }}</summary>
                  <code>{{ a.action }}</code>
                </details>
                <span v-else :class="{ failed: failed(a.action) }">{{ a.action }}</span>
              </td>
              <td>
                <span class="muted">{{ a.batch ? code(a.batch) : '—' }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="empty">
        <Icon name="inbox" :size="38" />{{
          entries.length ? '没有符合条件的操作记录，请调整筛选条件' : '暂无操作记录'
        }}
      </div>
      <div v-if="filtered.length" class="bar footer">
        <span class="mini muted">仅管理员可见 · 覆盖考勤、薪资、工资条与员工档案的敏感操作</span>
        <div class="pager">
          <span>共 {{ filtered.length }} 条</span
          ><button class="btn sm" :disabled="page <= 1" @click="page--">上一页</button>
          <span>{{ page }} / {{ pages }}</span
          ><button class="btn sm" :disabled="page >= pages" @click="page++">下一页</button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.bar,
.pager {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.bar {
  justify-content: space-between;
  margin-bottom: 16px;
}
.bar h3 {
  margin: 0 0 4px;
}
.note,
small,
.pager,
.muted {
  color: var(--muted);
  font-size: 12px;
}
.note {
  margin: 0;
  max-width: 640px;
}
small {
  display: block;
  margin-top: 4px;
}
.audit td small .badge {
  font-size: 12px;
  padding: 1px 7px;
}
.audit td small .badge.unknown {
  color: var(--muted);
  border-style: dashed;
}
input[type='date'] {
  border: 1px solid var(--border);
  padding: 7px 9px;
  font: inherit;
  border-radius: 8px;
}
.audit td.wrap {
  min-width: 200px;
  max-width: 420px;
  overflow-wrap: anywhere;
}
.wrap summary {
  color: var(--text);
  cursor: pointer;
}
.wrap summary.failed {
  color: var(--danger, #e8463a);
}
.wrap code {
  color: var(--muted);
  font-size: 12px;
}
.footer {
  margin: 18px 0 0;
}
@media (max-width: 720px) {
  .audit td.wrap {
    min-width: 0;
    max-width: none;
  }
}
</style>
