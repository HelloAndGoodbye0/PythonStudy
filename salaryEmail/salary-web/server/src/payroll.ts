import crypto from 'node:crypto'
import type { Express } from 'express'
import { minutes } from '../../shared/attendance'
import {
  calculateRow,
  toCents,
  type PayrollAdjustment,
  type PayrollRun,
  type PayrollRow,
  type SalaryProfile,
} from '../../shared/salary'
import type { Employee } from '../../shared/types'
import { loadSettings } from './config'
import { resolveEmails } from './review'
import { store } from './store'

const monthPattern = /^20\d\d-(0[1-9]|1[0-2])$/
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
const now = () => new Date().toISOString()

function profileFor(profiles: SalaryProfile[], employeeId: string) {
  return profiles
    .filter((p) => p.employeeId === employeeId)
    .sort(
      (a, b) =>
        (a.updatedAt || '').localeCompare(b.updatedAt || '') || a.effectiveFrom.localeCompare(b.effectiveFrom),
    )
    .at(-1)
}

function standardMinutes(run: { rules: { start: string; lunch: string; resume: string; end: string } }) {
  const r = run.rules
  return minutes(r.end) - minutes(r.start) - (minutes(r.resume) - minutes(r.lunch))
}

function parseProfile(body: any): SalaryProfile {
  const employeeId = String(body?.employeeId ?? '').trim()
  const effectiveFrom = String(body?.effectiveFrom ?? '').trim()
  ensure(monthPattern.test(effectiveFrom), '请选择有效的生效月份')
  const contact = store.contacts.find((c) => c.id === employeeId)
  ensure(contact, '请选择通讯录中的员工')
  const method = String(body?.method ?? 'fixed')
  ensure(['fixed', 'days', 'hours'].includes(method), '请选择计薪方式')
  const deductionsRaw = Array.isArray(body?.deductions) ? body.deductions : []
  ensure(deductionsRaw.length <= 30, '固定扣款最多 30 项')
  const deductions = deductionsRaw.map((d: any) => {
    const key = String(d?.key ?? '').trim()
    ensure(key && key.length <= 30, '请填写扣款项目名称')
    if (d?.mode === 'baseRate') {
      const rate = Number(d?.rate)
      ensure(Number.isFinite(rate) && rate > 0 && rate <= 100, '请填写 0~100 之间的缴纳比例')
      ensure(Math.abs(rate * 100 - Math.round(rate * 100)) < 1e-6, '缴纳比例最多保留两位小数')
      return { key, mode: 'baseRate' as const, rate, amountCents: 0 }
    }
    const amountCents = toCents(d?.amountCents ?? d?.amount ?? 0)
    ensure(amountCents >= 0, '扣款金额不能为负数')
    return { key, mode: 'fixed' as const, amountCents }
  })
  const incomesRaw = Array.isArray(body?.incomes) ? body.incomes : []
  ensure(incomesRaw.length <= 30, '自定义薪资项目最多 30 项')
  const builtinIncomes = ['基本工资', '岗位工资', '津贴', '全勤奖']
  const incomeKeys = new Set<string>()
  const incomes = incomesRaw.map((d: any) => {
    const key = String(d?.key ?? '').trim()
    ensure(key && key.length <= 30, '请填写薪资项目名称')
    ensure(!builtinIncomes.includes(key), `薪资项目「${key}」与固定项目重名`)
    ensure(!incomeKeys.has(key), `薪资项目「${key}」重复`)
    incomeKeys.add(key)
    const amountCents = toCents(d?.amountCents ?? d?.amount ?? 0)
    ensure(amountCents >= 0, '薪资项目金额不能为负数')
    return { key, amountCents }
  })
  return {
    employeeId,
    empNo: contact.empNo,
    name: contact.name,
    department: contact.department,
    effectiveFrom,
    method: method as SalaryProfile['method'],
    baseCents: toCents(body?.baseCents ?? body?.base ?? 0),
    positionCents: toCents(body?.positionCents ?? body?.position ?? 0),
    allowanceCents: toCents(body?.allowanceCents ?? body?.allowance ?? 0),
    fullAttendanceCents: toCents(body?.fullAttendanceCents ?? body?.fullAttendance ?? 0),
    incomes,
    deductions,
    note: String(body?.note ?? '').slice(0, 200),
    updatedAt: now(),
  }
}

function recalculate(row: PayrollRow, standard: number) {
  const result = calculateRow({
    profile: row.profile,
    attendance: row.attendance,
    adjustments: row.adjustments,
    standardMinutes: standard,
  })
  row.items = result.items
  row.gross = (result.grossCents / 100).toFixed(2)
  row.deduction = (result.deductionCents / 100).toFixed(2)
  row.net = (result.netCents / 100).toFixed(2)
}

function buildRow(a: any, profile: SalaryProfile, standard: number, adjustments: PayrollAdjustment[] = []): PayrollRow {
  const row: PayrollRow = {
    employeeId: a.id,
    empNo: a.empNo,
    name: a.name,
    department: a.department,
    profile: structuredClone(profile),
    attendance: {
      expected: a.expected,
      present: a.present,
      days: a.days,
      worked: a.worked,
      absent: a.absent,
      lateCount: a.lateCount,
      earlyCount: a.earlyCount,
      pending: a.pending,
    },
    adjustments: structuredClone(adjustments),
    items: [],
    gross: '0.00',
    deduction: '0.00',
    net: '0.00',
  }
  recalculate(row, standard)
  return row
}

export function registerPayroll(app: Express) {
  app.get('/api/payroll/months', (_req, res) => res.json({ months: store.lockedAttendanceMonths() }))

  app.get('/api/payroll/profiles', (_req, res) => res.json({ profiles: store.payrollProfiles() }))

  app.get('/api/payroll/profiles/:employeeId/history', (req, res) => {
    res.json({ history: store.payrollProfileHistory(req.params.employeeId) })
  })

  app.post('/api/payroll/profiles', (req, res) => {
    const profile = parseProfile(req.body)
    ensure(profile.baseCents >= 0 && profile.positionCents >= 0 && profile.allowanceCents >= 0 && profile.fullAttendanceCents >= 0, '薪资项目不能为负数')
    store.savePayrollProfile(profile)
    res.json({ ok: true, profile })
  })

  app.delete('/api/payroll/profiles/:employeeId/:effectiveFrom', (req, res) => {
    store.removePayrollProfile(req.params.employeeId, req.params.effectiveFrom)
    res.json({ ok: true })
  })

  app.get('/api/payroll/runs', (req, res) => {
    const month = String(req.query.month ?? '').trim()
    if (month) ensure(monthPattern.test(month), '月份格式无效')
    res.json({ runs: store.payrollRuns(month || undefined) })
  })

  app.post('/api/payroll/generate', (req, res) => {
    const month = String(req.body?.month ?? '').trim()
    ensure(monthPattern.test(month), '请选择工资月份')
    const period = store.attendance(month)
    ensure(period?.locked && period.snapshot, '请先选择已锁定出勤数据的月份')
    const newVersion = req.body?.newVersion === true
    const existing = store.payrollRuns(month)
    const draft = existing.find((r) => r.status === 'draft')
    if (existing.length && !draft && !newVersion) throw Error('本月已有锁定工资条，请选择生成新版本')

    const profiles = store.payrollProfiles()
    const standard = standardMinutes(period)
    const rows: PayrollRow[] = period.snapshot!.summary.map((a) => {
      const profile = profileFor(profiles, a.id)
      ensure(profile, a.name + ' 缺少薪资档案')
      const previous = draft?.rows.find((r) => r.employeeId === a.id)
      return buildRow(a, profile, standard, previous?.adjustments ?? [])
    })
    if (draft && !newVersion) {
      draft.rows = rows
      draft.source = { month, version: period.version, locked: period.locked! }
      draft.standardMinutes = standard
      draft.updatedAt = now()
      store.savePayrollRun(draft)
      return res.json({ ...draft, reused: true })
    }
    const run: PayrollRun = {
      id: crypto.randomUUID(),
      month,
      version: Math.max(0, ...existing.map((r) => r.version)) + 1,
      status: 'draft',
      source: { month, version: period.version, locked: period.locked! },
      standardMinutes: standard,
      rows,
      createdAt: now(),
      updatedAt: now(),
    }
    store.savePayrollRun(run)
    res.json({ ...run, reused: false })
  })

  app.get('/api/payroll/runs/:id', (req, res) => {
    const run = store.payrollRun(req.params.id)
    if (!run) return res.status(404).json({ error: '工资条不存在' })
    res.json(run)
  })

  app.post('/api/payroll/runs/:id/adjust', (req, res) => {
    const run = store.payrollRun(req.params.id)
    ensure(run, '工资条不存在')
    ensure(run.status === 'draft', '已锁定的工资条不能修改，请生成新版本')
    const employeeId = String(req.body?.employeeId ?? '').trim()
    const row = run.rows.find((r) => r.employeeId === employeeId)
    ensure(row, '员工不在本期工资条中')
    const key = String(req.body?.key ?? '').trim()
    ensure(key && key.length <= 30, '请填写调整项名称')
    const amountCents = toCents(req.body?.amount ?? 0)
    ensure(amountCents !== 0, '调整金额不能为零')
    const reason = String(req.body?.reason ?? '').trim().slice(0, 200)
    ensure(reason, '请填写调整原因')
    const adjustment: PayrollAdjustment = { employeeId, key, amountCents, reason }
    const old = row.adjustments.findIndex((a) => a.key === key)
    if (old >= 0) row.adjustments[old] = adjustment
    else row.adjustments.push(adjustment)
    recalculate(row, run.standardMinutes)
    run.updatedAt = now()
    store.savePayrollRun(run)
    res.json({ ok: true, row })
  })

  app.post('/api/payroll/runs/:id/adjust/remove', (req, res) => {
    const run = store.payrollRun(req.params.id)
    ensure(run, '工资条不存在')
    ensure(run.status === 'draft', '已锁定的工资条不能修改，请生成新版本')
    const employeeId = String(req.body?.employeeId ?? '').trim()
    const key = String(req.body?.key ?? '').trim()
    const row = run.rows.find((r) => r.employeeId === employeeId)
    ensure(row, '员工不在本期工资条中')
    const before = row.adjustments.length
    row.adjustments = row.adjustments.filter((a) => a.key !== key)
    ensure(row.adjustments.length !== before, '调整项不存在')
    recalculate(row, run.standardMinutes)
    run.updatedAt = now()
    store.savePayrollRun(run)
    res.json({ ok: true, row })
  })

  app.post('/api/payroll/runs/:id/lock', (req, res) => {
    const run = store.payrollRun(req.params.id)
    ensure(run, '工资条不存在')
    ensure(run.status === 'draft', '工资条已锁定')
    const period = store.attendance(run.month)
    ensure(
      period?.locked && period.version === run.source.version && period.locked === run.source.locked,
      '出勤数据已变化，请重新生成工资条',
    )
    ensure(run.rows.length > 0, '工资条没有员工')
    ensure(run.rows.every((r) => toCents(r.net) > 0), '存在实发金额非正数的员工，请先核对')
    run.status = 'locked'
    run.lockedAt = now()
    run.updatedAt = now()
    store.savePayrollRun(run)
    res.json({ ok: true, run })
  })

  app.post('/api/payroll/runs/:id/use', (req, res) => {
    const run = store.payrollRun(req.params.id)
    ensure(run, '工资条不存在')
    ensure(run.status === 'locked', '只能使用已锁定的工资条')
    const list: Employee[] = run.rows.map((r) => {
      const contact = store.contacts.find((c) => c.id === r.employeeId || c.empNo === r.empNo)
      return {
        id: crypto.randomUUID(),
        sheet: run.month + ' 工资条',
        name: r.name,
        email: contact?.email ?? '',
        sheetEmail: contact?.email ?? '',
        valid: false,
        items: structuredClone(r.items),
        hasIncomeColumns: true,
        emailSource: 'contact',
        empNo: r.empNo,
      }
    })
    resolveEmails(list, loadSettings())
    store.setEmployees(list, `薪资管理系统 · ${run.month} 工资条 V${run.version}`)
    store.revise({ month: run.month, type: '月度工资', version: run.version })
    res.json({ ok: true, month: run.month, version: run.version, count: list.length, revision: store.batch?.revision })
  })
}
