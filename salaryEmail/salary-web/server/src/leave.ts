import { randomUUID } from 'node:crypto'
import type { Express, Response } from 'express'
import { approvedLeaveRows, changedLockedLeaveRequests, leaveBoundary, leaveMinutesForMonth, leaveTypes, type LeaveRequest } from '../../shared/leave'
import { dates, defaults, minutes, workday, type Period } from '../../shared/attendance'
import type { Contact } from '../../shared/types'
import {
  annualLeaveUsedMinutes, defaultLeaveQuotaConfig, quotaDaysFor, quotaMinutesFor,
  validateLeaveQuotaConfig, type LeaveQuotaConfig,
} from '../../shared/leaveQuota'
import { compLeaveBalance } from '../../shared/overtime'
import { store } from './store'

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message)
}

function manager(res: Response) {
  return res.locals.role === 'admin' || res.locals.role === 'hr'
}

export function hasApprovalAccess(res: Response) {
  if (manager(res)) return true
  const employee = store.contacts.find(c => c.id === res.locals.employeeId && c.active)
  if (!employee || !store.leaveAccount(employee.id)) return false
  const reviewer = store.leaveReviewers()[employee.department]
  return reviewer?.primary === employee.id || reviewer?.backup === employee.id
}

export function isBackupApprover(res: Response) {
  const employee = store.contacts.find(c => c.id === res.locals.employeeId && c.active)
  if (!employee || !store.leaveAccount(employee.id)) return false
  const reviewer = store.leaveReviewers()[employee.department]
  return reviewer?.backup === employee.id && reviewer.primary !== employee.id
}

export function canReview(res: Response, request: { employeeId: string; department: string }) {
  const id = res.locals.employeeId
  if (id === request.employeeId) return false
  if (manager(res)) return true
  if (!id) return false
  const reviewer = store.leaveReviewers()[request.department]
  const primary = store.contacts.find(c => c.id === reviewer?.primary && c.active && c.department === request.department)
  if (primary && primary.id !== request.employeeId && store.leaveAccount(primary.id)) return id === primary.id
  return reviewer?.backup === id && store.contacts.some(c => c.id === id && c.active && c.department === request.department)
}

export function describeActor(res: Response) {
  const contact = store.contacts.find(c => c.id === res.locals.employeeId)
  return contact ? contact.name + ' · ' + contact.empNo : res.locals.role === 'hr' ? '人事' : '管理员'
}

export function validDate(value: unknown): value is string {
  return typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value) && dates(value.slice(0, 7)).includes(value)
}

function leaveInterval(input: Record<string, unknown>): Pick<LeaveRequest, 'from' | 'to' | 'startTime' | 'endTime' | 'startHalf' | 'endHalf'> {
  const { from, to, startTime, endTime, startHalf, endHalf } = input
  ensure(validDate(from) && validDate(to) && from <= to, '请选择有效的请假日期')
  ensure(Date.parse(to) - Date.parse(from) <= 365 * 86400000, '一次申请最多可跨 366 天')
  if (startTime !== undefined || endTime !== undefined) {
    ensure(typeof startTime === 'string' && Number.isFinite(minutes(startTime)) &&
      typeof endTime === 'string' && Number.isFinite(minutes(endTime)), '请选择有效的开始和结束时间')
    ensure(from !== to || startTime < endTime, '结束时间必须晚于开始时间')
    return { from, to, startTime, endTime }
  }
  ensure((startHalf === 'am' || startHalf === 'pm') && (endHalf === 'am' || endHalf === 'pm') &&
    !(from === to && startHalf === 'pm' && endHalf === 'am'), '请选择有效的请假时段')
  return { from, to, startHalf, endHalf }
}

function effectiveLeaveMinutes(request: LeaveRequest, person: Contact, periods: Map<string, Period>) {
  const month = new Date(request.from.slice(0, 7) + '-01T00:00:00Z')
  let total = 0
  while (month.toISOString().slice(0, 7) <= request.to.slice(0, 7)) {
    const key = month.toISOString().slice(0, 7)
    total += leaveMinutesForMonth(request, key, person, periods.get(key), defaults)
    month.setUTCMonth(month.getUTCMonth() + 1)
  }
  return total
}

function attendanceByMonth() {
  return new Map(store.allAttendance().map(period => [period.month, period]))
}

const noEffectiveLeave = '所选时段没有可计入考勤的工作时间，请核对日期和班次'

function conflicting(candidate: LeaveRequest, all: LeaveRequest[]) {
  const start = (r: LeaveRequest) => r.from + leaveBoundary(r, 'start', store.attendance(r.from.slice(0, 7))?.rules ?? defaults)
  const end = (r: LeaveRequest) => r.to + leaveBoundary(r, 'end', store.attendance(r.to.slice(0, 7))?.rules ?? defaults)
  const candidateStart = start(candidate)
  const candidateEnd = end(candidate)
  return all.some(r => r.id !== candidate.id && r.employeeId === candidate.employeeId &&
    ['pending', 'approved', 'cancel_pending'].includes(r.status) &&
    candidateStart < end(r) && start(r) < candidateEnd)
}

function lockedEmployeePeriods(employeeId: string) {
  return store.allAttendance().filter(p =>
    p.locked && p.snapshot && p.snapshot.daily.some(d => d.person === employeeId))
}

function leaveQuotaConfig(): LeaveQuotaConfig {
  const saved = store.leaveQuotaConfig()
  if (saved) return saved
  const config = defaultLeaveQuotaConfig(randomUUID())
  store.saveLeaveQuotaConfig(config)
  return config
}

function quotaSummary(employeeId: string, year: string, config: LeaveQuotaConfig, periods = store.allAttendance()) {
  const person = store.contacts.find(c => c.id === employeeId)
  const totalMinutes = quotaMinutesFor(year, employeeId, person?.hireDate, config)
  const usedMinutes = annualLeaveUsedMinutes(
    store.leaveRequests(), employeeId, year, m => periods.find(p => p.month === m), defaults, store.contacts,
  )
  const perDay = config.hoursPerDay * 60
  const remainingMinutes = Math.max(0, totalMinutes - usedMinutes)
  return {
    year, employeeId, hireDate: person?.hireDate ?? '',
    days: quotaDaysFor(year, employeeId, person?.hireDate, config),
    hoursPerDay: config.hoursPerDay,
    minutes: totalMinutes, usedMinutes, remainingMinutes,
    usedDays: Math.round(usedMinutes / perDay * 100) / 100,
    remainingDays: Math.round(remainingMinutes / perDay * 100) / 100,
  }
}

function checkAnnualQuota(request: LeaveRequest, hireDate?: string) {
  if (request.type !== '年假') return
  const employeeId = request.employeeId
  const config = leaveQuotaConfig()
  const periods = store.allAttendance()
  const existing = store.leaveRequests().filter(row => row.id !== request.id)
  for (let year = Number(request.from.slice(0, 4)); year <= Number(request.to.slice(0, 4)); year++) {
    const y = String(year)
    const total = quotaMinutesFor(y, employeeId, hireDate, config)
    const used = annualLeaveUsedMinutes(existing, employeeId, y,
      m => periods.find(p => p.month === m), defaults, store.contacts, [request])
    if (used > total) {
      const days = quotaDaysFor(y, employeeId, hireDate, config)
      const usedDays = (used / (config.hoursPerDay * 60)).toFixed(2)
      throw Error(`年假额度不足：${y} 年度额度 ${days} 天，已用（含本次）${usedDays} 天`)
    }
  }
}

function compQuotaFor(employeeId: string) {
  const periods = store.allAttendance()
  return compLeaveBalance(employeeId, store.overtimeRequests(), store.leaveRequests(),
    m => periods.find(p => p.month === m), defaults, store.contacts)
}

function checkCompQuota(request: LeaveRequest) {
  if (request.type !== '调休') return
  const periods = store.allAttendance()
  const existing = store.leaveRequests().filter(row => row.id !== request.id)
  const balance = compLeaveBalance(request.employeeId, store.overtimeRequests(), existing,
    m => periods.find(p => p.month === m), defaults, store.contacts, [request])
  if (balance.usedMinutes > balance.earnedMinutes)
    throw Error(`调休额度不足：已折算 ${balance.earnedHours} 小时，已用（含本次）${balance.usedHours} 小时`)
}

export function registerLeave(app: Express) {
  app.get('/api/leave/quota', (req, res) => {
    const id = res.locals.employeeId
    const year = String(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7).slice(0, 4))
    if (!id) return res.json({ year, mine: null, comp: null, config: leaveQuotaConfig() })
    res.json({ year, mine: quotaSummary(id, year, leaveQuotaConfig()), comp: compQuotaFor(id),
      ...(res.locals.role === 'employee' ? {} : { config: leaveQuotaConfig() }) })
  })
  app.get('/api/leave/quota/overview', (req, res) => {
    if (res.locals.role === 'employee') return res.status(403).json({ error: '仅管理员、人事或财务可查看额度总览' })
    const year = typeof req.query.year === 'string' && /^20\d\d$/.test(req.query.year)
      ? req.query.year : new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4)
    const config = leaveQuotaConfig()
    const periods = store.allAttendance()
    const overtimes = store.overtimeRequests()
    const leaveRequests = store.leaveRequests()
    res.json({
      year, config,
      employees: store.contacts.filter(c => c.active).map(c => ({
        id: c.id, name: c.name, empNo: c.empNo, department: c.department,
        ...quotaSummary(c.id, year, config, periods),
        comp: compLeaveBalance(c.id, overtimes, leaveRequests,
          m => periods.find(p => p.month === m), defaults, store.contacts),
      })),
    })
  })
  app.get('/api/leave/quota-config', (_req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可查看年假额度规则' })
    res.json(leaveQuotaConfig())
  })
  app.post('/api/leave/quota/hire-date', (req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可维护入职日期' })
    const { employeeId, hireDate } = req.body ?? {}
    const person = store.contacts.find(c => c.id === employeeId)
    ensure(person, '员工不存在')
    ensure(typeof hireDate === 'string' && /^20\d\d-\d\d-\d\d$/.test(hireDate) &&
      new Date(hireDate + 'T00:00:00Z').toISOString().slice(0, 10) === hireDate, '入职日期格式不正确')
    const before = person.hireDate || '未填写'
    store.updateContact(person.id, { hireDate })
    if (before !== hireDate)
      store.audit(
        res.locals.employeeId || res.locals.role,
        '修改入职日期 ' + person.empNo + ' ' + person.name + ' · ' + before + ' → ' + hireDate,
        '',
      )
    res.json({ ok: true })
  })
  app.post('/api/leave/quota-config', (req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可维护年假额度配置' })
    const current = leaveQuotaConfig()
    ensure(current.revision === req.body?.revision, '设置已更新，请刷新后重试')
    const validated = validateLeaveQuotaConfig(req.body, current.revision)
    if (JSON.stringify({ ...validated, revision: current.revision }) === JSON.stringify(current)) return res.json(current)
    const config: LeaveQuotaConfig = { ...validated, revision: randomUUID() }
    store.saveLeaveQuotaConfig(config)
    // 额度规则和单人额度调整共用一个接口，按实际改动分别记录
    const who = (id: string) => {
      const person = store.contacts.find(c => c.id === id)
      return person ? person.empNo + ' ' + person.name : id
    }
    const days = (n: number) => (n > 0 ? '+' + n : String(n))
    const before = new Map(current.adjustments.map(a => [a.employeeId + '|' + a.year, a.days]))
    const after = new Map(validated.adjustments.map(a => [a.employeeId + '|' + a.year, a.days]))
    const changes: string[] = []
    for (const [key, value] of after) {
      const old = before.get(key)
      if (old === value) continue
      const [id, year] = key.split('|')
      changes.push(who(id) + ' ' + year + ' 年 ' + (old === undefined ? '设置 ' + days(value) : old + ' → ' + days(value)) + ' 天')
    }
    for (const [key, value] of before) {
      if (after.has(key)) continue
      const [id, year] = key.split('|')
      changes.push(who(id) + ' ' + year + ' 年 清除调整（原 ' + days(value) + ' 天）')
    }
    const detail: string[] = []
    if (
      validated.hoursPerDay !== current.hoursPerDay ||
      JSON.stringify(validated.tiers) !== JSON.stringify(current.tiers)
    )
      detail.push(
        '修改年假额度规则（每天折算 ' + validated.hoursPerDay + ' 小时 · ' + validated.tiers.length + ' 档）',
      )
    if (changes.length)
      detail.push(
        '年假额度调整 ' + changes.slice(0, 5).join('、') + (changes.length > 5 ? ' 等 ' + changes.length + ' 人' : ''),
      )
    store.audit(res.locals.employeeId || res.locals.role, detail.join('；') || '更新年假额度配置', '')
    res.json(config)
  })
  app.get('/api/leave/my-attendance', (_req, res) => {
    const id = res.locals.employeeId
    ensure(id, '仅员工个人账号可查看本人考勤')
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
    const month = today.slice(0, 7)
    const current = store.attendance(month)
    const rules = current?.rules ?? defaults
    const context: Period = {
      month, rules, calendar: current?.calendar ?? {},
      people: store.contacts.filter(c => c.id === id),
      punches: [], leaves: [], resolutions: [], events: [], version: 0,
    }
    const leave = approvedLeaveRows(context, store.leaveRequests().filter(r =>
      r.employeeId === id && r.from <= today && r.to >= today)).filter(row => row.date === today)
    res.json({
      months: lockedEmployeePeriods(id).map(p => p.month),
      today: {
        date: today,
        workday: workday(context, today),
        leave: leave.map(row => ({ type: row.type, hours: row.hours })),
        rules: { start: rules.start, lunch: rules.lunch, resume: rules.resume, end: rules.end },
      },
    })
  })
  app.get('/api/leave/my-attendance/:month', (req, res) => {
    const id = res.locals.employeeId
    ensure(id, '仅员工个人账号可查看本人考勤')
    const month = req.params.month
    ensure(/^20\d\d-(0[1-9]|1[0-2])$/.test(month), '请选择有效月份')
    const p = store.attendance(month)
    ensure(p?.locked && p.snapshot, '该月考勤尚未锁定')
    const daily = p.snapshot.daily.filter(d => d.person === id)
    ensure(daily.length, '本月没有你的考勤记录')
    const s = p.snapshot.summary.find(row => row.id === id)
    res.json({
      month,
      version: p.version,
      locked: p.locked,
      rules: { start: p.rules.start, lunch: p.rules.lunch, resume: p.rules.resume, end: p.rules.end },
      summary: s && {
        expected: s.expected, present: s.present, worked: s.worked,
        late: s.late, lateCount: s.lateCount, early: s.early, earlyCount: s.earlyCount,
        absent: s.absent, makeupCount: s.makeupCount, leaveCount: s.leaveCount,
      },
      daily: daily.map(d => ({
        date: d.date, status: d.status, work: d.work, times: d.times,
        worked: d.worked, late: d.late, early: d.early, absent: d.absent,
        policyAbsent: d.policyAbsent, makeupCount: d.makeupCount,
        approvedLeave: d.approvedLeave ?? [],
      })),
    })
  })
  app.get('/api/leave/requests', (_req, res) => {
    const periods = manager(res) ? store.allAttendance() : store.allAttendance().filter(p => p.locked)
    const allRequests = store.leaveRequests()
    const requests = allRequests.filter(r => manager(res) ||
      r.employeeId === res.locals.employeeId || canReview(res, r))
    const changedByMonth = periods.map(period => ({
      month: period.month, changed: changedLockedLeaveRequests(period, allRequests),
    }))
    const schedules = attendanceByMonth()
    const people = new Map(store.contacts.map(person => [person.id, person]))
    res.json({
      hasApprovalAccess: hasApprovalAccess(res),
      isBackupApprover: isBackupApprover(res),
      annualQuota: res.locals.employeeId
        ? quotaSummary(res.locals.employeeId, new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4), leaveQuotaConfig())
        : null,
      compQuota: res.locals.employeeId ? compQuotaFor(res.locals.employeeId) : null,
      requests: requests.map(r => {
        const person = people.get(r.employeeId)
        return {
          ...r,
          canReview: canReview(res, r),
          lockedMonths: changedByMonth.filter(row => row.changed.has(r.id)).map(row => row.month),
          effectiveMinutes: r.status === 'pending' && person ? effectiveLeaveMinutes(r, person, schedules) : undefined,
        }
      }),
      historical: manager(res) ? periods.flatMap(p => (p.leaves ?? []).map(row => ({
        ...row, name: p.people.find(person => person.id === row.person)?.name || row.person,
      }))) : [],
    })
  })

  app.get('/api/leave/duration', (req, res) => {
    const person = store.contacts.find(c => c.active && c.id === res.locals.employeeId)
    ensure(person?.department, '请使用有所属部门的员工账号填写请假')
    const interval = leaveInterval(req.query)
    const request: LeaveRequest = {
      ...interval, id: '', employeeId: person.id, name: person.name, department: person.department,
      type: '', reason: '', status: 'pending', history: [],
    }
    res.json({ minutes: effectiveLeaveMinutes(request, person, attendanceByMonth()) })
  })

  app.post('/api/leave/requests', (req, res) => {
    const person = store.contacts.find(c => c.active && c.id === res.locals.employeeId)
    ensure(person && person.department, '请使用有所属部门的员工账号提交')
    const { type } = req.body ?? {}
    const reason = String(req.body?.reason ?? '').trim()
    const interval = leaveInterval(req.body ?? {})
    ensure(leaveTypes.includes(type), '请选择假别')
    ensure(reason.length <= 400, '请假事由最多 400 字')
    const request: LeaveRequest = {
      id: randomUUID(), employeeId: person.id, name: person.name, department: person.department,
      ...interval, type, reason, status: 'pending',
      history: [{ at: new Date().toISOString(), actor: describeActor(res), action: '提交请假', note: '' }],
    }
    ensure(effectiveLeaveMinutes(request, person, attendanceByMonth()) > 0, noEffectiveLeave)
    ensure(!conflicting(request, store.leaveRequests()), '该时段已存在请假申请')
    checkAnnualQuota(request, person.hireDate)
    checkCompQuota(request)
    store.saveLeaveRequest(request)
    res.status(201).json({ ok: true })
  })

  app.post('/api/leave/requests/:id', (req, res) => {
    const request = store.leaveRequests().find(r => r.id === req.params.id)
    if (!request) return res.status(404).json({ error: '申请不存在' })
    const owner = request.employeeId === res.locals.employeeId
    const reviewer = canReview(res, request)
    if (!owner && !reviewer) return res.status(403).json({ error: '无权操作此申请' })
    const action = req.body?.action
    const note = String(req.body?.note ?? '').trim()
    ensure(note.length <= 400, '意见最多 400 字')
    let label: string
    if (owner && action === 'withdraw' && request.status === 'pending') {
      request.status = 'withdrawn'
      label = '撤回申请'
    } else if (owner && action === 'requestCancel' && request.status === 'approved') {
      request.status = 'cancel_pending'
      label = '申请撤销'
    } else if (reviewer && (action === 'approve' || action === 'reject') &&
      (request.status === 'pending' || request.status === 'cancel_pending')) {
      const cancellation = request.status === 'cancel_pending'
      if (action === 'approve' && !cancellation) {
        const person = store.contacts.find(c => c.id === request.employeeId && c.active)
        ensure(person, '员工已停用或删除')
        ensure(effectiveLeaveMinutes(request, person, attendanceByMonth()) > 0, noEffectiveLeave)
        checkAnnualQuota(request, person.hireDate)
        checkCompQuota(request)
        ensure(!conflicting(request, store.leaveRequests()), '该时段已存在其他申请')
      }
      request.status = action === 'approve' ? (cancellation ? 'cancelled' : 'approved')
        : (cancellation ? 'approved' : 'rejected')
      label = action === 'approve' ? (cancellation ? '同意撤销' : '批准请假')
        : (cancellation ? '驳回撤销' : '驳回请假')
    } else {
      return res.status(409).json({ error: '申请状态已变化，或你没有该操作权限' })
    }
    request.history.push({ at: new Date().toISOString(), actor: describeActor(res), action: label, note })
    store.saveLeaveRequest(request)
    // 只记录审批类操作：员工本人撤回/申请撤销属于自助操作，不进入操作记录
    if (reviewer)
      store.audit(
        res.locals.employeeId || res.locals.role,
        label + ' ' + request.name + ' ' + request.type + ' ' + request.from +
          (request.to !== request.from ? ' 至 ' + request.to : ''),
        '',
      )
    res.json({ ok: true })
  })
}
