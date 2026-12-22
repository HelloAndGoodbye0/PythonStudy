import { batchIssue } from './payrollSource'
import { classify, payroll } from '../../shared/payroll'
import crypto from 'node:crypto'
import { store } from './store'
import { loadSettings } from './config'
import { checkEmployees, toNumber, monthOf } from './check'
import { mainValue, renderSubject } from './render'
import type { Employee, Settings, Contact } from '../../shared/types'

export const EMAIL_RE = /^[^\s@,;<>:"\\()\[\]，；]+@[a-z0-9.-]+\.[a-z]{2,}$/i
export function fingerprint() {
  const { smtpPass, ...settings } = loadSettings()
  return crypto.createHash('sha256').update(JSON.stringify(settings)).digest('hex')
}
export function subjectOf(e: Employee, s: Settings) {
  const b = store.batch
  return renderSubject(s.subjectTemplate, e.sheet, e.name, b?.month || e.sheet, b?.type || '工资条')
}
function directory() {
  const byNo = new Map<string, Contact[]>(),
    byName = new Map<string, Contact[]>()
  for (const c of store.contacts) {
    const no = c.empNo.trim(),
      name = c.name.trim()
    if (no) byNo.set(no, [...(byNo.get(no) || []), c])
    byName.set(name, [...(byName.get(name) || []), c])
  }
  return (e: Employee): { error?: string; hit?: Contact } => {
    const names = byName.get(e.name.trim()) || []
    const matches = e.empNo ? byNo.get(e.empNo) || [] : names
    if (matches.length > 1) return { error: '身份不唯一，请检查工号' }
    if (e.empNo && !matches.length && names.length) return { error: '同名员工的工号不符' }
    const hit = matches[0]
    if (hit && !hit.active) return { error: '员工已停用' }
    if (hit && hit.name.trim() !== e.name.trim()) return { error: '工号对应姓名不符' }
    return { hit }
  }
}
export function resolveEmails(list: Employee[], s: Settings) {
  const match = directory(),
    warnings: string[] = []
  let unmatched = 0
  for (const e of list) {
    const { hit, error } = match(e)
    const contact = s.useContacts && hit
    e.email = error ? '' : contact ? contact.email.trim() : (e.sheetEmail || '').trim()
    e.emailSource = contact ? 'contact' : e.email ? 'sheet' : 'none'
    e.valid = EMAIL_RE.test(e.email)
    if (!e.valid) unmatched++
    if (error) warnings.push(e.name + '：' + error)
  }
  if (unmatched) warnings.push(unmatched + ' 人需要核对邮箱或身份')
  return { warnings, unmatched }
}
export function review(b = store.batch) {
  const list = store.employees
  const reference = b?.month ? store.previous(b.month, b.type) : null
  const prev = reference?.employees ?? []
  const report = checkEmployees(
    list,
    prev.length
      ? {
          month: reference!.month,
          count: prev.length,
          at: '',
          amount: prev.reduce((n, e) => n + (toNumber(mainValue(e)) || 0), 0),
        }
      : null,
  )
  report.stats.month = b?.month || ''
  function issue(text: string, warn = false) {
    report.issues.push({ kind: 'review', level: warn ? 'warn' : 'error', text })
    if (!warn) report.ok = false
  }
  if (!b || !/^\d{4}-(0[1-9]|1[0-2])$/.test(b.month)) issue('请选择工资月份')
  const sourceError=batchIssue()
  if(sourceError)issue(sourceError)
  const match = directory(),
    seen = new Set<string>()
  const owners = new Map<string, Set<string>>()
  for (const c of store.contacts) {
    const addr = c.email.trim().toLowerCase()
    if (!addr) continue
    const ids = owners.get(addr) ?? new Set<string>()
    ids.add(c.id)
    owners.set(addr, ids)
  }
  const key = (e: Employee) => (e.empNo ? 'id:' + e.empNo : 'name:' + e.name)
  const previous = new Map(prev.map((e) => [key(e), e]))
  report.changes = []
  const s = loadSettings()
  if (s.bcc) issue('所有工资条将密送至 ' + s.bcc, true)
  if (b && b.version > 1) issue('更正版本将单独发送，请核对是否已发过原版', true)
  const fileMonth = monthOf(store.meta.source || '')
  if (fileMonth && fileMonth !== b?.month) issue('文件名月份与所选月份不一致', true)
  const categories = new Map<string, NonNullable<typeof report.classifications>[number]>()
  for (const e of list) {
    const { fields, structured } = classify(e.items)
    let category = categories.get(e.sheet)
    if (!category) {
      category = {sheet:e.sheet, structured, income:[], deduction:[], other:[], summary:[]}
      categories.set(e.sheet, category)
    }
    for (const [item, kind] of fields) {
      if (kind === 'info' || kind === 'note' || kind === 'separator') continue
      if (!category[kind].includes(item.key)) category[kind].push(item.key)
    }
    const { hit, error } = match(e)
    const label = e.name + '（' + (e.empNo || '无工号') + '）'
    const recipients = owners.get(e.email.trim().toLowerCase())
    if (recipients && (!hit || recipients.size !== 1 || !recipients.has(hit.id)))
      issue(label + '收件邮箱属于其他员工或被多人共用')
    if (!e.name || error) issue(label + (error || '缺少姓名'))
    if (!EMAIL_RE.test(e.email) && e.valid) issue(label + '邮箱无效')
    if (e.emailSource === 'contact' && (!hit || hit.email !== e.email))
      issue(label + '通讯录已变动，请重新匹配')
    if (hit && hit.email !== e.email) issue(label + '邮箱与通讯录不符，请核实后更新通讯录')
    if (e.sheetEmail && e.email !== e.sheetEmail) issue(label + '表中邮箱和实际收件人不同', true)
    const identity = e.empNo || 'name:' + e.name
    if (seen.has(identity)) issue(label + '工号重复或同名缺少工号')
    seen.add(identity)
    if (!e.empNo || e.emailSource === 'manual') issue(label + '请核对身份及收件邮箱', true)
    const m = monthOf(e.sheet)
    if (m && m !== b?.month) issue(label + '工作表与工资月份不一致')
    const balance = payroll(e.items, e.hasIncomeColumns)
    if (balance.error) issue(label + balance.error)
    const amount = toNumber(mainValue(e))
    if (
      amount === null ||
      e.items.some((i) => /^#(DIV\/0!|REF!|N\/A|VALUE!|NAME\?|NUM!|NULL!)/.test(i.value))
    )
      issue(label + '缺少有效实发/合计金额或存在公式错误')
    const old = previous.get(key(e))
    previous.delete(key(e))
    const before = old ? toNumber(mainValue(old)) : null
    const flags: string[] = []
    if (!old && prev.length) flags.push('本期新增')
    if (old && old.email !== e.email) flags.push('邮箱变更')
    if (old && old.name !== e.name) flags.push('姓名变更')
    if (amount === null) flags.push('金额异常')
    else if (amount <= 0) flags.push('零或负数')
    if (before !== null && amount !== null && Math.abs(amount - before) > Math.abs(before) * 0.3)
      flags.push('变动超30%')
    report.changes.push({
      name: e.name,
      empNo: e.empNo || '',
      email: e.email,
      oldEmail: old?.email || '',
      amount,
      previous: before,
      flags,
    })
    if (prev.length && !old) issue(label + '上期无记录', true)
    if (old) {
      if (old.email !== e.email) issue(label + '邮箱较上期变更', true)
      const before = toNumber(mainValue(old))
      if (before !== null && amount !== null && Math.abs(amount - before) > Math.abs(before) * 0.3)
        issue(label + '金额较上期变化超过 30%（' + before + ' → ' + amount + '）', true)
    }
  }
  for (const e of previous.values()) {
    report.changes.push({
      name: e.name,
      empNo: e.empNo || '',
      email: '',
      oldEmail: e.email,
      amount: null,
      previous: toNumber(mainValue(e)),
      flags: ['本期缺少'],
    })
  }
  report.classifications = [...categories.values()]
  if (previous.size) issue('上期有 ' + previous.size + ' 人未出现在本期，请核对人员变动', true)
  return report
}
export function requireApproved(revision?: string) {
  const b = store.batch
  if (!b?.approved || revision !== b.revision || b.fingerprint !== fingerprint())
    throw Error('批次未确认或已变动，请刷新并核对')
  const report = review()
  if (!report.ok) throw Error(report.issues.find((i) => i.level === 'error')!.text)
  return b
}
