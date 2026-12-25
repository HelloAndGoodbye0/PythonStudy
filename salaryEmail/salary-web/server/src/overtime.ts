import { randomUUID } from 'node:crypto'
import type { Express, Response } from 'express'
import { defaults, minutes } from '../../shared/attendance'
import { compLeaveBalance, defaultOvertimeConfig, overtimeMinutes, type OvertimeRequest } from '../../shared/overtime'
import { canReview, describeActor, hasApprovalAccess, isBackupApprover, validDate } from './leave'
import { store } from './store'

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message)
}

function manager(res: Response) {
  return res.locals.role === 'admin' || res.locals.role === 'hr'
}

function validTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(minutes(value))
}

function computeMinutes(
  date: string, startTime: string, endTime: string,
  person: ReturnType<typeof store.contacts.find>,
  toDate = date, strict = false,
) {
  ensure(person && person.department, '请使用有所属部门的员工账号提交')
  ensure(validDate(date) && validDate(toDate) && toDate >= date &&
    validTime(startTime) && validTime(endTime), '请选择有效的加班日期和时间')
  if (strict) ensure(date + startTime < toDate + endTime, '结束日期和时间必须晚于开始日期和时间')
  return overtimeMinutes(date, startTime, endTime, person, store.attendance(date.slice(0, 7)), defaults,
    toDate, store.overtimeConfig() ?? defaultOvertimeConfig)
}

export function registerOvertime(app: Express) {
  app.get('/api/overtime/duration', (req, res) => {
    const person = store.contacts.find(c => c.active && c.id === res.locals.employeeId)
    const from = String(req.query.from ?? req.query.date ?? '')
    const to = String(req.query.to ?? from)
    const value = computeMinutes(from, String(req.query.startTime ?? ''), String(req.query.endTime ?? ''),
      person, to, req.query.to !== undefined)
    res.json({ minutes: value })
  })

  app.get('/api/overtime/requests', (req, res) => {
    const id = res.locals.employeeId
    const requests = store.overtimeRequests().filter(r => manager(res) ||
      r.employeeId === id || canReview(res, r))
    const periods = store.allAttendance()
    res.json({
      hasApprovalAccess: hasApprovalAccess(res),
      isBackupApprover: isBackupApprover(res),
      compQuota: id ? compLeaveBalance(id, store.overtimeRequests(), store.leaveRequests(),
        m => periods.find(p => p.month === m), defaults, store.contacts) : null,
      requests: requests.map(r => ({ ...r, canReview: canReview(res, r) })),
    })
  })

  app.post('/api/overtime/requests', (req, res) => {
    const person = store.contacts.find(c => c.active && c.id === res.locals.employeeId)
    ensure(person && person.department, '请使用有所属部门的员工账号提交')
    const from = String(req.body?.from ?? req.body?.date ?? '')
    const to = String(req.body?.to ?? from)
    const startTime = req.body?.startTime
    const endTime = req.body?.endTime
    const reason = String(req.body?.reason ?? '').trim()
    ensure(reason.length <= 400, '加班事由最多 400 字')
    const value = computeMinutes(from, startTime, endTime, person, to, req.body?.to !== undefined)
    ensure(value > 0, '所选时段没有可计入加班的工时，请核对日期、班次和起止时间')
    ensure(value <= 720, '单次加班最多 12 小时，请拆分申请')
    const duplicate = store.overtimeRequests().some(r => r.employeeId === person.id && r.date === from &&
      ['pending', 'approved'].includes(r.status))
    ensure(!duplicate, '该日期已存在待审批或已批准的加班申请')
    const request: OvertimeRequest = {
      id: randomUUID(), employeeId: person.id, name: person.name, department: person.department,
      date: from, ...(to !== from ? { toDate: to } : {}),
      startTime: String(startTime), endTime: String(endTime), minutes: value, reason, status: 'pending',
      history: [{ at: new Date().toISOString(), actor: describeActor(res), action: '提交加班', note: '' }],
    }
    store.saveOvertimeRequest(request)
    res.status(201).json({ ok: true })
  })

  app.post('/api/overtime/requests/:id', (req, res) => {
    const request = store.overtimeRequests().find(r => r.id === req.params.id)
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
    } else if (reviewer && (action === 'approve' || action === 'reject') && request.status === 'pending') {
      request.status = action === 'approve' ? 'approved' : 'rejected'
      label = action === 'approve' ? '批准加班' : '驳回加班'
    } else {
      return res.status(409).json({ error: '申请状态已变化，或你没有该操作权限' })
    }
    request.history.push({ at: new Date().toISOString(), actor: describeActor(res), action: label, note })
    store.saveOvertimeRequest(request)
    if (reviewer)
      store.audit(
        res.locals.employeeId || res.locals.role,
        label + ' ' + request.name + ' ' + request.date + (request.toDate && request.toDate !== request.date ? ' 至 ' + request.toDate : '') +
          ' · ' + request.startTime + '–' + request.endTime,
        '',
      )
    res.json({ ok: true })
  })
}
