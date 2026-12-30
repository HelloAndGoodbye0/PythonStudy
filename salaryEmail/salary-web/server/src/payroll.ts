import { adjustmentNameError, validAdjustmentName } from '../../shared/payroll'
import { payrollWorkbook } from './payrollWorkbook'
import { emailChanges, leavePayPolicyChanged, lockedLeaveIssue, sameAttendance, sourceIssue } from './payrollSource'
import { applyPolicy, policyFor, validateRules } from '../../shared/insurance'
import crypto from 'node:crypto'
import type { Express } from 'express'
import { payrollLeaveDetails, summarizeLeavePay, validateLeavePayRules, type LeavePay, type LeavePayPolicy, type PayrollLeaveDetail } from '../../shared/leavePay'
import { minutes } from '../../shared/attendance'
import { globalPenaltyRules } from './attendance'
import {
  calculateRow,
  profileFor, personalBase, normalizeProfile,
  toCents,
  type PayrollAdjustment,
  type PayrollRun,
  type PayrollRow,
  type SalaryProfile,
} from '../../shared/salary'
import type { PenaltyRules } from '../../shared/attendancePenalty'
import type { Employee } from '../../shared/types'
import { loadSettings } from './config'
import { resolveEmails } from './review'
import { store } from './store'

const monthPattern = /^20\d\d-(0[1-9]|1[0-2])$/
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
const now = (previous?: string) => new Date(Math.max(Date.now(), (Date.parse(previous || '') || 0) + 1)).toISOString()

function draftConflict(run: PayrollRun | undefined, updatedAt: unknown) {
  if (!run) return '草稿已删除，请刷新列表'
  if (run.status !== 'draft') return '工资条已锁定，请刷新后查看'
  if (!updatedAt || updatedAt !== run.updatedAt) return '草稿已修改，请刷新后重新核对金额'
  return ''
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
  ensure(['fixed', 'days', 'hours', 'daily', 'hourly'].includes(method), '请选择计薪方式')
  for (const key of ['base', 'position', 'allowance', 'fullAttendance']) {
    ensure(toCents(body[key + 'Cents'] ?? body[key] ?? 0) >= 0, '工资标准不可为负数')
  }
  const deductionsRaw = Array.isArray(body?.deductions) ? body.deductions : []
  ensure(deductionsRaw.length <= 30, '固定扣款最多 30 项')
  const deductions = deductionsRaw.map((d: any) => {
    const key = String(d?.key ?? '').trim()
    ensure(key && key.length <= 30, '请填写扣款项目名称')
    if (d?.mode === 'baseRate') {
      const rate = Number(d?.rate)
      ensure(Number.isFinite(rate) && rate > 0 && rate <= 100, '请填写 0~100 之间的缴纳比例')
      ensure(Math.abs(rate * 100 - Math.round(rate * 100)) < 1e-6, '缴纳比例最多保留两位小数')
      let personalBaseCents:number
      try {
        personalBaseCents=personalBase(d.personalBase)
      } catch {
        throw Error(key+' 请填写大于零的个人基数，最多两位小数')
      }
      return { key, mode: 'baseRate' as const, rate, personalBaseCents, amountCents: 0 }
    }
    const amountCents = toCents(d?.amountCents ?? d?.amount ?? 0)
    ensure(amountCents >= 0, '扣款金额不能为负数')
    return { key, mode: 'fixed' as const, amountCents }
  })
  ensure(new Set(deductions.map((d: { key: string }) => d.key)).size === deductions.length, '扣款名称重复')
  const incomesRaw = Array.isArray(body?.incomes) ? body.incomes : []
  ensure(incomesRaw.length <= 32, '自定义薪资项目最多 32 项')
  const builtinIncomes = ['基本工资', '全勤奖']
  const incomeKeys = new Set<string>()
  const incomes = incomesRaw.map((d: any) => {
    const key = String(d?.key ?? '').trim()
    ensure(key && key.length <= 30, '请填写薪资项目名称')
    ensure(!builtinIncomes.includes(key), `薪资项目「${key}」与固定项目重名`)
    ensure(!incomeKeys.has(key), `薪资项目「${key}」重复`)
    incomeKeys.add(key)
    if (d.rate != null) {
      const rate = Number(d.rate)
      ensure(
        rate > 0 && rate <= 100 && Number(rate.toFixed(2)) === rate,
        '收入比例应大于 0 且不超过 100%，最多两位小数',
      )
      return { key, rate, amountCents: 0 }
    }
    const amountCents = toCents(d?.amountCents ?? d?.amount ?? 0)
    ensure(amountCents >= 0, '薪资项目金额不能为负数')
    if (d.method != null) ensure(['fixed', 'days', 'hours'].includes(d.method), '收入折算方式无效')
    return { key, amountCents, ...(d.absenceBase===true&&!d.method?{absenceBase:true}:{}), ...(d.method ? { method: d.method } : {}) }
  })
  return normalizeProfile({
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
    insurance: validateRules(body.insurance ?? [], true),
    note: String(body?.note ?? '').slice(0, 200),
    updatedAt: now(),
  })
}

function recalculate(row: PayrollRow, standard: number, penaltyRules?: PenaltyRules) {
  const missing=row.profile.deductions.find(d=>d.mode==='baseRate'&&!d.personalBaseCents)
  ensure(!missing,row.name+' 的'+missing?.key+'未设置个人基数，请先补充薪资档案')
  const result = calculateRow({
    profile: row.profile,
    attendance: row.attendance,
    adjustments: row.adjustments,
    standardMinutes: standard,
    penaltyRules,
  })
  row.items = result.items
  row.gross = (result.grossCents / 100).toFixed(2)
  row.deduction = (result.deductionCents / 100).toFixed(2)
  row.net = (result.netCents / 100).toFixed(2)
}

function buildRow(
  a: any,
  profile: SalaryProfile,
  standard: number,
  adjustments: PayrollAdjustment[] = [],
  penaltyRules?: PenaltyRules,
  leavePay?: LeavePay,
  leaveDetails?: PayrollLeaveDetail[],
): PayrollRow {
  const row: PayrollRow = {
    employeeId: a.id,
    empNo: a.empNo,
    name: a.name,
    department: a.department,
    profile: structuredClone(profile),
    attendance: {
      expected: a.expected,
      present: a.present,
      worked: a.worked,
      absent: a.absent,
      late: a.late,
      lateCount: a.lateCount,
      early: a.early,
      earlyCount: a.earlyCount,
      missedCount: a.missedCount,
      makeupCount: a.makeupCount ?? 0,
      policyAbsent: a.policyAbsent ?? 0,
      policyAbsentPartial: a.policyAbsentPartial ?? 0,
      lateEvents: a.lateEvents ?? [],
      leaveCount: a.leaveCount ?? 0,
      ...(leavePay ? {leavePay} : {}),
      ...(leaveDetails?.length ? { leaveDetails } : {}),
      pending: a.pending,
    },
    adjustments: structuredClone(adjustments),
    items: [],
    gross: '0.00',
    deduction: '0.00',
    net: '0.00',
  }
  recalculate(row, standard, penaltyRules)
  return row
}

function actor(res: import('express').Response): string {
  return res.locals.employeeId || res.locals.role
}
function reviewable(run: PayrollRun, who: string) {
  return !store.reviewRequired() || (!!run.makers?.length && !run.makers.includes(who))
}
function viewRun(run: PayrollRun, who:string, versions?:PayrollRun[]) {
  return { ...run, blocked:sourceIssue(run,versions), canLock:reviewable(run,who),
    emailChanges:run.status==='locked' ? emailChanges(run) : [] }
}
function recordMaker(run: PayrollRun, who:string) {
  run.makers = [...new Set([...(run.makers || []), who, run.insurancePolicy?.savedBy,
    ...run.rows.map(row=>row.profile.savedBy)].filter((id):id is string=>!!id))]
}
function payrollAudit(run:PayrollRun, who:string, action:string) {
  store.audit(who, action + ' ' + run.month + ' V' + run.version + ' · ' + run.rows.length + ' 人 · ' + run.id, '')
}

export function registerPayroll(app: Express) {
  app.get('/api/payroll/review-setting', (_req,res) => {
    if (res.locals.role !== 'admin') return res.status(403).json({error:'仅管理员可查看复核设置'})
    res.json({enabled:store.reviewRequired()})
  })
  app.post('/api/payroll/review-setting', (req,res) => {
    if (res.locals.role !== 'admin') return res.status(403).json({error:'仅管理员可以设置工资条复核规则'})
    ensure(typeof req.body.enabled === 'boolean','请选择复核方式')
    store.setReviewRequired(req.body.enabled)
    store.audit(actor(res), (req.body.enabled?'开启':'关闭') + '工资条必须由他人复核','')
    res.json({ok:true})
  })
  app.get('/api/payroll/leave-pay', (_req, res) => res.json(store.globalLeavePayPolicy() ?? null))
  app.post('/api/payroll/leave-pay', (req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可维护请假计薪规则' })
    const { rules, revision } = req.body ?? {}
    const current = store.globalLeavePayPolicy()
    ensure(current?.revision === revision, '设置已更新，请刷新后重试')
    const validated = validateLeavePayRules(rules)
    if (current && JSON.stringify(current.rules) === JSON.stringify(validated)) return res.json(current)
    const policy: LeavePayPolicy = { rules: validated, revision: crypto.randomUUID() }
    store.saveLeavePayPolicy(policy)
    store.audit(actor(res),'修改请假计薪规则 · '+validated.map(rule=>rule.type).join('、'),'')
    res.json(policy)
  })

  app.get('/api/payroll/insurance', (_req, res) => res.json(store.insurancePolicies()))
  app.post('/api/payroll/insurance', (req, res) => {
    const { month, rules, revision } = req.body
    ensure(typeof month === 'string' && monthPattern.test(month), '请选择生效月份')
    const current = store.insurancePolicies().find((p) => p.month === month)
    ensure(current?.revision === revision, '设置已更新，请刷新后重试')
    const checked = validateRules(rules)
    store.saveInsurance({ month, rules: checked, revision: crypto.randomUUID(), savedBy:actor(res) })
    store.audit(actor(res), '修改公司扣款规则 ' + month + ' · ' + [...new Set([...(current?.rules ?? []),...checked].map(r=>r.key))].join('、'), '')
    res.json(store.insurancePolicies())
  })
  app.get('/api/payroll/progress', (_req,res)=>res.json(store.payrollProgress()))
  app.get('/api/payroll/months', (_req, res) => res.json({ months: store.lockedAttendanceMonths() }))

  app.get('/api/payroll/profiles', (_req, res) => res.json({ profiles: store.payrollProfiles() }))

  app.get('/api/payroll/profiles/:employeeId/history', (req, res) => {
    res.json({ history: store.payrollProfileHistory(req.params.employeeId) })
  })

  app.post('/api/payroll/profiles', (req, res) => {
    const profile = parseProfile(req.body)
    const original = store.payrollProfiles().find(p=>p.employeeId===profile.employeeId && p.effectiveFrom===profile.effectiveFrom)
    const labels = { baseCents:'基本工资', method:'计薪方式', fullAttendanceCents:'全勤奖', incomes:'收入项目', deductions:'扣款项目', insurance:'社保', note:'备注' }
    const fields = Object.entries(labels).filter(([k])=>!original || JSON.stringify(Reflect.get(original,k))!==JSON.stringify(Reflect.get(profile,k))).map(([,label])=>label)
    profile.savedBy = actor(res)
    store.savePayrollProfile(profile)
    store.audit(actor(res), (original?'修改':'新增')+'薪资档案 '+profile.empNo+' '+profile.name+' '+profile.effectiveFrom+' · '+(fields.join('、')||'重新保存'), '')
    res.json({ ok: true, profile })
  })

  app.delete('/api/payroll/profiles/:employeeId/:effectiveFrom', (req, res) => {
    const previous = store.payrollProfiles().find(p=>p.employeeId===req.params.employeeId && p.effectiveFrom===req.params.effectiveFrom)
    ensure(previous,'薪资档案不存在')
    store.removePayrollProfile(req.params.employeeId, req.params.effectiveFrom)
    store.audit(actor(res),'删除薪资档案 '+previous.empNo+' '+previous.name+' '+previous.effectiveFrom,'')
    res.json({ ok: true })
  })

  app.get('/api/payroll/runs', (req, res) => {
    const month = String(req.query.month ?? '').trim()
    if (month) ensure(monthPattern.test(month), '月份格式无效')
    const runs = store.payrollRuns(month || undefined)
    res.json({ runs:runs.map(r=>viewRun(r,actor(res),runs)),reviewRequired:store.reviewRequired() })
  })

  app.post('/api/payroll/generate', (req, res) => {
    const month = String(req.body?.month ?? '').trim()
    ensure(monthPattern.test(month), '请选择工资月份')
    const period = store.attendance(month)
    ensure(period?.locked && period.snapshot, '请先选择已锁定出勤数据的月份')
    const leaveIssue = lockedLeaveIssue(period)
    ensure(!leaveIssue, leaveIssue)
    const penaltyRules = globalPenaltyRules()
    const newVersion = req.body?.newVersion === true
    const existing = store.payrollRuns(month)
    const draftId = req.body?.draftId
    if (draftId !== undefined)
      ensure(typeof draftId === 'string' && !!draftId && !newVersion, '请指定需要重新核算的草稿')
    const pending = existing.find(r => r.status === 'draft')
    if (pending && (newVersion || draftId === undefined))
      return res.status(409).json({ error: '本月已有 V' + pending.version + ' 草稿，请继续核算该草稿' })
    const draft = existing.find(r => r.id === draftId)
    if (draftId !== undefined) {
      const issue = draftConflict(draft, req.body.updatedAt)
      if (issue) return res.status(409).json({ error: issue })
    }
    if (existing.length && !draft && !newVersion) throw Error('本月已有锁定工资条，请选择生成新版本')

    const excluded = store.contacts.filter(
      (c) => c.active && !period.snapshot!.summary.some((a) => a.id === c.id),
    )
    if (excluded.length)
      ensure(
        Array.isArray(req.body.excluded) &&
          JSON.stringify([...req.body.excluded].sort()) === JSON.stringify(excluded.map((c) => c.id).sort()),
        '请核对未参与算薪的在职员工并重新确认',
      )
    const excludedNames = excluded.map((c) => c.empNo + ' ' + c.name)
    const profiles = store.payrollProfiles()
    const insurancePolicy = policyFor(store.insurancePolicies(), month)
    const leavePayPolicy = store.globalLeavePayPolicy()
    const standard = standardMinutes(period)
    const rows: PayrollRow[] = period.snapshot!.summary.map((a) => {
      ensure(a.expected > 0, a.name + ' 应出勤为零，请核对在岗区间和日历')
      const profile = profileFor(profiles, a.id, month)
      ensure(profile, a.name + ' 缺少当月有效的薪资档案')
      const previous = draft?.rows.find((r) => r.employeeId === a.id)
      const approvedLeaves = (period.approvedLeaves ?? []).filter(leave => leave.person === a.id)
      return buildRow(
        a,
        {
          ...profile,
          deductions: applyPolicy(profile, insurancePolicy),
          empNo: a.empNo,
          name: a.name,
          department: a.department,
        },
        standard,
        previous?.adjustments ?? [],
        penaltyRules,
        leavePayPolicy && summarizeLeavePay(
          approvedLeaves,
          period.snapshot!.daily.filter(day => day.person === a.id),
          a.leaveCount ?? 0,
          leavePayPolicy,
          standard,
        ),
        payrollLeaveDetails(approvedLeaves, leavePayPolicy),
      )
    })
    if (draft && !newVersion) {
      draft.insurancePolicy = insurancePolicy
      draft.leavePayPolicy = leavePayPolicy
      draft.penaltyRules = penaltyRules
      draft.excluded = excludedNames
      draft.rows = rows
      draft.source = { month, version: period.version, locked: period.locked!, contentHash: period.contentHash }
      draft.standardMinutes = standard
      draft.updatedAt = now(draft.updatedAt)
      recordMaker(draft,actor(res))
      store.savePayrollRun(draft)
      payrollAudit(draft,actor(res),'重新核算')
      return res.json({ ...viewRun(draft,actor(res)), reused: true })
    }
    const run: PayrollRun = {
      id: crypto.randomUUID(),
      month,
      version: store.nextPayrollVersion(month, existing),
      excluded: excludedNames,
      insurancePolicy,
      leavePayPolicy,
      penaltyRules,
      status: 'draft',
      source: { month, version: period.version, locked: period.locked!, contentHash: period.contentHash },
      standardMinutes: standard,
      rows,
      createdAt: now(),
      updatedAt: now(),
    }
    recordMaker(run,actor(res))
    store.savePayrollRun(run)
    payrollAudit(run,actor(res),'生成草稿')
    res.json({ ...viewRun(run,actor(res)), reused: false })
  })

  app.get('/api/payroll/runs/:id/export', async (req, res, next) => {
    const run = store.payrollRun(req.params.id)
    const employeeId = req.query.employeeId
    const target = run && typeof employeeId === 'string' ? run.rows.find((row) => row.employeeId === employeeId) : undefined
    const scope = employeeId === undefined ? '整月' : '个人 ' + (target ? target.empNo + ' ' + target.name : '未匹配员工')
    const state = run?.status === 'locked' ? '已锁定' : '草稿'
    const summary = (run ? run.month + ' V' + run.version + ' · ' + state + ' · ' : '') + scope
    let recorded = false
    const record = (result: string) => {
      if (recorded) return
      recorded = true
      store.audit(actor(res), '导出工资条 ' + summary + ' · ' + result, '')
    }
    try {
      if (!run) {
        record('失败（工资条不存在）')
        return res.status(404).json({ error: '工资条不存在' })
      }
      if (req.query.updatedAt !== undefined && req.query.updatedAt !== run.updatedAt) {
        record('失败（工资条已更新，需刷新）')
        return res.status(409).json({ error: '工资条已更新，请刷新后重新导出' })
      }
      const rows = employeeId === undefined ? run.rows : run.rows.filter(row => row.employeeId === employeeId)
      if (!rows.length) {
        record('失败（没有可导出的员工工资条）')
        return res.status(404).json({ error: '没有可导出的员工工资条' })
      }
      const bytes = await payrollWorkbook({ ...run, blocked: sourceIssue(run) }, rows)
      res.once('finish', () => record('成功 · ' + rows.length + ' 行'))
      res.once('close', () => record('失败（传输中断）'))
      if (res.destroyed) return record('失败（传输中断）')
      res.set('Cache-Control', 'private, no-store')
        .attachment('payroll-' + run.month + '-V' + run.version + '-' + run.status + '.xlsx')
        .send(Buffer.from(bytes))
    } catch (error) {
      record('失败（生成或发送文件异常）')
      next(error)
    }
  })

  app.get('/api/payroll/runs/:id', (req, res) => {
    const run = store.payrollRun(req.params.id)
    if (!run) return res.status(404).json({ error: '工资条不存在' })
    res.json(viewRun(run,actor(res)))
  })

  app.delete('/api/payroll/runs/:id', (req, res) => {
    const run = store.payrollRun(req.params.id)
    if (!run) return res.status(404).json({ error: '该工资条已删除或不存在，请刷新列表' })
    if (run.status !== 'draft') return res.status(409).json({ error: '已锁定的工资条不能删除' })
    if (typeof req.query.updatedAt !== 'string' || !store.deletePayrollDraft(run.id, req.query.updatedAt))
      return res.status(409).json({ error: '草稿已更新，请刷新并重新核对后再删除' })
    store.audit(res.locals.employeeId || res.locals.role, `删除工资条草稿 ${run.month} V${run.version} · ${run.rows.length} 人 · ${run.id}`, '')
    res.json({ ok: true })
  })

  app.post('/api/payroll/runs/:id/adjust', (req, res) => {
    const run = store.payrollRun(req.params.id)
    const issue = draftConflict(run, req.body?.updatedAt)
    if (issue || !run) return res.status(409).json({ error: issue })
    const employeeId = String(req.body?.employeeId ?? '').trim()
    const row = run.rows.find((r) => r.employeeId === employeeId)
    ensure(row, '员工不在本期工资条中')
    const key = String(req.body?.key ?? '').trim()
    ensure(key && key.length <= 30, '请填写调整项名称')
    ensure(validAdjustmentName(key), adjustmentNameError)
    const amountCents = toCents(req.body?.amount ?? 0)
    ensure(amountCents !== 0, '调整金额不能为零')
    const reason = String(req.body?.reason ?? '')
      .trim()
      .slice(0, 200)
    ensure(reason, '请填写调整原因')
    const adjustment: PayrollAdjustment = { employeeId, key, amountCents, reason }
    const old = row.adjustments.findIndex((a) => a.key === key)
    const previousCents = old >= 0 ? row.adjustments[old].amountCents : undefined
    ;(run.adjustmentsLog ??= []).push({
      ...adjustment,
      name: row.name,
      actor: res.locals.employeeId ? '财务 · ' + res.locals.employeeId : res.locals.role,
      at: now(),
      beforeCents: previousCents ?? 0,
    })
    if (old >= 0) row.adjustments[old] = adjustment
    else row.adjustments.push(adjustment)
    recalculate(row, run.standardMinutes, run.penaltyRules)
    run.updatedAt = now(run.updatedAt)
    recordMaker(run,actor(res))
    store.savePayrollRun(run)
    const yuan = (cents: number) =>
      (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    payrollAudit(
      run,
      actor(res),
      '修改调整项 ' + row.empNo + ' ' + row.name + ' ' + key + ' ' + yuan(amountCents) + ' 元 · ' +
        (previousCents === undefined ? '' : '原 ' + yuan(previousCents) + ' 元 · ') +
        (reason.length > 50 ? reason.slice(0, 50) + '…' : reason),
    )
    res.json({ ok: true, row })
  })

  app.post('/api/payroll/runs/:id/adjust/remove', (req, res) => {
    const run = store.payrollRun(req.params.id)
    const issue = draftConflict(run, req.body?.updatedAt)
    if (issue || !run) return res.status(409).json({ error: issue })
    const employeeId = String(req.body?.employeeId ?? '').trim()
    const key = String(req.body?.key ?? '').trim()
    const row = run.rows.find((r) => r.employeeId === employeeId)
    ensure(row, '员工不在本期工资条中')
    const removed = row.adjustments.find((a) => a.key === key)
    ensure(removed, '调整项不存在')
    ;(run.adjustmentsLog ??= []).push({
      ...removed,
      name: row.name,
      actor: res.locals.employeeId ? '财务 · ' + res.locals.employeeId : res.locals.role,
      at: now(),
      beforeCents: removed.amountCents,
      amountCents: 0,
      reason: '撤销调整',
    })
    const before = row.adjustments.length
    row.adjustments = row.adjustments.filter((a) => a.key !== key)
    ensure(row.adjustments.length !== before, '调整项不存在')
    recalculate(row, run.standardMinutes, run.penaltyRules)
    run.updatedAt = now(run.updatedAt)
    recordMaker(run,actor(res))
    store.savePayrollRun(run)
    payrollAudit(
      run,
      actor(res),
      '撤销调整项 ' + row.empNo + ' ' + row.name + ' ' + key + ' ' +
        (removed.amountCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' 元',
    )
    res.json({ ok: true, row })
  })

  app.post('/api/payroll/runs/:id/lock', (req, res) => {
    const run = store.payrollRun(req.params.id)
    const issue = draftConflict(run, req.body?.updatedAt)
    if (issue || !run) return res.status(409).json({ error: issue })
    const period = store.attendance(run.month)
    ensure(
      sameAttendance(run, period),
      '出勤数据已变化，请重新生成工资条',
    )
    const leaveIssue = lockedLeaveIssue(period)
    ensure(!leaveIssue, leaveIssue)
    ensure(!leavePayPolicyChanged(run, period), '请假计薪规则已变更，请重新生成工资条')
    ensure(run.rows.length > 0, '工资条没有员工')
    const profiles = store.payrollProfiles()
    ensure(
      policyFor(store.insurancePolicies(), run.month)?.revision === run.insurancePolicy?.revision,
      '公司统一扣款设置已变更，请重新生成工资条',
    )
    if (run.penaltyRules)
      ensure(
        globalPenaltyRules().revision === run.penaltyRules.revision,
        '考勤扣款规则已变更，请重新生成工资条',
      )
    for (const row of run.rows) {
      ensure(!row.profile.deductions.some(d=>d.mode==='baseRate'&&!d.personalBaseCents),row.name+' 的比例扣款缺少个人基数，请补充档案并重算')
      ensure(row.attendance.expected > 0 && !row.attendance.pending, row.name + ' 考勤异常，请重新核算')
      ensure(
        profileFor(profiles, row.employeeId, run.month)?.updatedAt === row.profile.updatedAt,
        row.name + ' 薪资档案已变化，请重新核算',
      )
    }
    const missing = store.contacts
      .filter((c) => c.active && !run.rows.some((r) => r.employeeId === c.id))
      .map((c) => c.empNo + ' ' + c.name)
    ensure(
      JSON.stringify(missing.sort()) === JSON.stringify([...(run.excluded ?? [])].sort()),
      '人员范围已变化，请重新生成并确认',
    )
    ensure(
      !store.payrollRuns(run.month).some((r) => r.status === 'locked' && r.version > run.version),
      '已有更高锁定版本',
    )
    ensure(
      run.rows.every((r) => toCents(r.net) > 0),
      '存在实发金额非正数的员工，请先核对',
    )
    ensure(reviewable(run,actor(res)),run.makers?.length?'您参与了制单，请由其他财务人员或管理员复核锁定':'旧草稿缺少制单记录，请先重新核算')
    run.reviewer = actor(res)
    const contacts = new Map(store.contacts.map(c=>[c.id,c.email.trim()]))
    run.recipients = Object.fromEntries(run.rows.map(row=>[row.employeeId,contacts.get(row.employeeId) ?? '']))
    run.status = 'locked'
    run.lockedAt = now()
    run.updatedAt = now(run.updatedAt)
    store.savePayrollRun(run)
    payrollAudit(run,actor(res),'复核锁定')
    res.json({ ok: true, run })
  })

  app.post('/api/payroll/runs/:id/use', (req, res) => {
    const run = store.payrollRun(req.params.id)
    ensure(run, '工资条不存在')
    ensure(run.status === 'locked', '只能使用已锁定的工资条')
    const issue = sourceIssue(run)
    ensure(!issue, issue)
    const changes = emailChanges(run)
    if (changes.length && JSON.stringify(req.body?.confirmedChanges) !== JSON.stringify(changes))
      return res.status(409).json({error:'收件邮箱有变更，请刷新并逐项确认后再载入'})
    ensure(changes.every(change=>!!change.after),'员工邮箱缺失，请补充后再载入')
    const people = new Map(store.contacts.map(c=>[c.id,c]))
    const list: Employee[] = run.rows.map((r) => {
      const contact = people.get(r.employeeId)
      ensure(
        contact && contact.empNo === r.empNo && contact.name === r.name,
        r.name + ' 员工身份已变化，请核对',
      )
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
        ...(r.attendance.leavePay?.records.length ? { leaveRecords: r.attendance.leavePay.records } : {}),
      }
    })
    resolveEmails(list, loadSettings())
    ensure(list.every((e,i)=>e.email === people.get(run.rows[i].employeeId)?.email.trim()),'收件邮箱匹配异常，请核对员工档案')
    store.setEmployees(list, `薪资管理系统 · ${run.month} 工资条 V${run.version}`, run)

    payrollAudit(run,actor(res),'载入待发送' + (changes.length ? ' · 已确认邮箱变更 ' + changes.map(c=>c.empNo+' '+c.name).join('、') : ''))
    res.json({
      ok: true,
      month: run.month,
      version: run.version,
      count: list.length,
      revision: store.batch?.revision,
    })
  })
}
