import type { Express, RequestHandler } from 'express'
import { createHash, randomUUID } from 'node:crypto'
import {
  analyze,
  dates,
  defaults,
  employed,
  minutes,
  makeupSlot,
  workday,
  type Period,
  type Person,
  type Resolution,
  type Shift,
} from '../../shared/attendance'
import { defaultPenaltyRules, normalizePenaltyRules, type PenaltyRules } from '../../shared/attendancePenalty'
import { defaultOvertimeConfig, validateOvertimeConfig, type OvertimeConfig } from '../../shared/overtime'
import { clock, punchKey, readAttendance, workbook } from './attendanceFiles'
import { approvedLeaveRows, changedLockedLeaveRequests } from '../../shared/leave'
import { store } from './store'

const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
/** 按员工档案的入职 / 离职日期推导本月在岗名单；保留本月已有打卡、核对或请假记录的离职人员以便历史可读。 */
function monthPeople(month: string, p?: Period): Person[] {
  const first = month + '-01',
    last = dates(month).at(-1)!
  const referenced = (id: string) =>
    !!p &&
    (p.punches.some((v) => v.person === id) ||
      p.resolutions.some((v) => v.person === id) ||
      (p.leaves ?? []).some((v) => v.person === id))
  const result: Person[] = []
  for (const c of store.contacts) {
    const old = p?.people.find((x) => x.id === c.id)
    let from = c.hireDate && c.hireDate > first ? c.hireDate : undefined
    let to = c.leaveDate && c.leaveDate < last ? c.leaveDate : undefined
    // 兼容历史月份已有的手工在岗区间：取档案日期与历史区间的交集，档案日期变化仍可收窄范围。
    if (old?.from && (!from || old.from > from)) from = old.from
    if (old?.to && (!to || old.to < to)) to = old.to
    const person: Person = {
      id: c.id,
      empNo: c.empNo,
      name: c.name,
      department: c.department,
    }
    if (from) person.from = from
    if (to) person.to = to
    const inMonth = (!person.from || person.from <= last) && (!person.to || person.to >= first)
    if (inMonth || referenced(c.id)) result.push(person)
  }
  for (const old of p?.people ?? []) if (!result.some((x) => x.id === old.id)) result.push(old)
  return result
}
// 完整名单只用于匹配下一份文件。旧月份从原始导入记录还原范围，作废打卡不移除员工。
function attendanceScope(p: Period): Period {
  const ids = new Set(
    p.snapshot?.summary.map((c) => c.id) ??
      p.importedIds ??
      p.punches.filter((v) => v.source.startsWith('文件导入')).map((v) => v.person),
  )
  if (!ids.size) for (const c of p.people) ids.add(c.id)
  const lastImport = p.events.findIndex((e) => e.action.startsWith('整月导入 '))
  const approvedLeaves = p.locked ? p.approvedLeaves ?? [] :
    approvedLeaveRows(p, store.leaveRequests().filter(r => r.from.slice(0, 7) <= p.month && r.to.slice(0, 7) >= p.month))
  return {
    ...p,
    approvedLeaves: approvedLeaves.filter(v => ids.has(v.person)),
    people: p.people.filter((c) => ids.has(c.id)),
    punches: p.punches.filter((v) => ids.has(v.person)),
    leaves: (p.leaves ?? []).filter((v) => ids.has(v.person)),
    resolutions: p.resolutions.filter((v) => ids.has(v.person)),
    events: lastImport < 0 ? p.events : p.events.slice(0, lastImport + 1),
    importedPeople: ids.size,
  }
}
function currentAnalysis(p: Period) {
  const local = new Date(Date.now() + 8 * 3600000).toISOString()
  return analyze(p, local.slice(0, 10), minutes(local.slice(11, 16)))
}
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
function initial(month: string): Period {
  const p: Period = {
    month,
    people: monthPeople(month),
    rules: structuredClone(defaults),
    penaltyRules: globalPenaltyRules(),
    calendar: {},
    punches: [],
    leaves: [],
    resolutions: [],
    events: [],
    version: 0,
  }
  return p
}
function load(key: string) {
  ensure(/^20\d\d-(0[1-9]|1[0-2])$/.test(key), '请选择有效考勤月份')
  const p = store.attendance(key) ?? initial(key)
  if (p.locked) return p
  p.people = monthPeople(key, p)
  return p
}
/** 扣款规则为公司统一配置；首次使用时从已有月份迁移，之后所有月份共用同一版本。 */
export function globalPenaltyRules(): PenaltyRules {
  const saved = store.attendancePenaltyRules()
  if (saved) return saved
  const migrated = store.allAttendance().find((p) => p.penaltyRules)?.penaltyRules
  const rules = migrated ?? defaultPenaltyRules(randomUUID(), new Date().toISOString())
  store.saveAttendancePenaltyRules(rules)
  return rules
}
// 旧月份保留原始记录，接口只返回考勤字段。
function attendanceRules(r: Shift) {
  const {
    start, lunch, resume, end, grace, early, punches, weekdays,
    lateToAbsentAfter, makeupOnDutyLimit, makeupOffDutyLimit,
  } = r
  return {
    start, lunch, resume, end, grace, early, punches, weekdays,
    lateToAbsentAfter, makeupOnDutyLimit, makeupOffDutyLimit,
  }
}
function attendanceFields<T extends object>(row: T) {
  const copy = { ...row } as T & { leave?: number; ot?: number; byType?: unknown; restOt?: number }
  delete copy.leave
  delete copy.ot
  delete copy.byType
  delete copy.restOt
  return copy
}
function results(p: Period) {
  if (!p.snapshot) return currentAnalysis(p)
  return {
    ...p.snapshot,
    summary: p.snapshot.summary.map(attendanceFields),
    daily: p.snapshot.daily.map((d) => ({
      ...attendanceFields(d),
      status: !d.approvedLeave?.length && /请假|已批加班/.test(d.status) ? '历史确认' : d.status,
    })),
  }
}
function view(raw: Period) {
  const p = attendanceScope(raw)
  return {
    hasRoster: raw.people.length > 0,
    pendingLeaveSync: raw.locked ? changedLockedLeaveRequests(raw, store.leaveRequests()).size : 0,
    period: {
      ...p,
      snapshot: undefined,
      versions: undefined,
      requests: undefined,
      rules: attendanceRules(p.rules),
      penaltyRules: globalPenaltyRules(),
      events: p.events.filter(
        (e) => !/^.*? (登记\S+ \d{4}-\d\d-\d\dT|\S+ \d{4}-\d\d-\d\dT\S+ 已(通过|驳回|撤销))/.test(e.action),
      ),
    },
    analysis: results(p),
    mapping: store.attendanceMapping(),
  }
}
// Compare effective inputs and the frozen result, excluding upload metadata and operation times.
function fingerprint(p: Period) {
  const scope = attendanceScope(p)
  const snapshot = results(scope)
  const rules = attendanceRules(p.rules)
  const sorted = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).sort()
  const payload = {
    month: p.month,
    rules: { ...rules, weekdays: [...rules.weekdays].sort() },
    calendar: dates(p.month).map(day => workday(p, day)),
    daily: sorted(snapshot.daily.map(({ onDutyLate, requiredMinutes, ...row }) => row)),
    summary: sorted(snapshot.summary),
    leaves: sorted(scope.leaves.map(l => [l.person, l.date, l.hours, l.type])),
    resolutions: sorted(scope.resolutions.map(r => [r.person, r.date, r.kind, r.worked, r.late, r.early, r.absent])),
    makeup: sorted(scope.punches.filter(v => !v.voidReason && v.makeupType)
      .map(v => [v.person, v.date, v.time, v.makeupType])),
  }
  const approved = scope.approvedLeaves ?? []
  const content = approved.length ? { ...payload, approved } : payload
  return createHash('sha256').update(JSON.stringify(content)).digest('hex')
}

function save(key: string, p: Period, action: string, mapping?: Record<string, string>, locking = false) {
  const previous = store.attendance(key)
  ensure(previous?.revision === p.revision && (previous?.version ?? 0) === p.version, '考勤数据已更新，请刷新后重试')
  if (locking) {
    const hash = fingerprint(p)
    const versions = p.versions ??= {}
    const known = versions[hash]
    p.contentHash = hash
    p.version = known?.version ?? (Math.max(p.version, ...Object.values(versions).map(v => v.version)) + 1)
    versions[hash] ??= { version: p.version, firstLocked: p.locked! }
    action += (known ? ' · 内容一致，复用 V' : ' · V') + p.version
  }
  p.revision = randomUUID()
  p.events.unshift({ time: new Date().toISOString(), action })
  store.saveAttendance(key, p, mapping)
}
function rules(r: Shift) {
  const [a, b, c, d] = [r.start, r.lunch, r.resume, r.end].map(minutes)
  ensure(a < b && b < c && c < d, '请按上班、午休、返岗、下班的顺序设置同日班次')
  ensure(
    [r.grace, r.early].every((v) => Number.isInteger(v) && v >= 0 && v <= 120) && [2, 4].includes(r.punches),
    '请检查打卡次数和宽限时间',
  )
  ensure(
    Number.isInteger(r.lateToAbsentAfter) && r.lateToAbsentAfter >= 0 && r.lateToAbsentAfter <= 480,
    '迟到转旷工阈值无效',
  )
  ensure(
    [r.makeupOnDutyLimit, r.makeupOffDutyLimit].every((v) => Number.isInteger(v) && v >= 0 && v <= 31),
    '补签次数无效',
  )
  ensure(
    Array.isArray(r.weekdays) &&
      r.weekdays.length &&
      r.weekdays.every((n) => Number.isInteger(n) && n >= 0 && n < 7),
    '请设置每周工作日',
  )
}
function change(p: Period, b: any): string {
  const d = b.date,
    days = dates(p.month),
    scope = attendanceScope(p),
    person = scope.people.find((c) => c.id === b.person)
  const clear = (id: string, from: string, to: string) => {
    p.resolutions = p.resolutions.filter((r) => r.person !== id || r.date < from || r.date > to)
  }
  if (b.action === 'settings') {
    ensure(b.rules && typeof b.rules === 'object', '请先填写班次')
    rules(b.rules)
    ensure(
      b.calendar && Object.entries(b.calendar).every(([k, v]) => days.includes(k) && typeof v === 'boolean'),
      '日历日期无效',
    )
    p.rules = attendanceRules(b.rules)
    p.calendar = b.calendar
    p.resolutions = []
    return '更新考勤规则和工作日历，重新核对异常'
  }
  if (b.action === 'penaltyRules') {
    ensure(b.rules && typeof b.rules === 'object', '请填写考勤异常扣款规则')
    const rules = normalizePenaltyRules(b.rules, randomUUID(), new Date().toISOString())
    store.saveAttendancePenaltyRules(rules)
    p.penaltyRules = rules
    return '更新公司统一考勤异常扣款规则'
  }
  if (b.action === 'lock') {
    ensure(scope.people.length, '没有员工可供结算')
    ensure(p.month < today().slice(0, 7), '自然月结束后才可锁定正式考勤')
    ensure(
      scope.people.every((c) => c.empNo) &&
        new Set(scope.people.map((c) => c.empNo)).size === scope.people.length,
      '请先补全员工工号并排除重复',
    )
    ensure(
      scope.people.some((c) => dates(p.month).some((d) => employed(c, d) && workday(p, d))),
      '没有有效工作日，请核对当月名单及工作日历',
    )
    const a = currentAnalysis(scope)
    p.penaltyRules = globalPenaltyRules()
    ensure(a.summary.every(s=>s.expected>0),"存在应出勤为零的员工，请核对在岗区间和工作日历")
    ensure(!a.pending, '仍有考勤异常待核对')
    ensure(b.confirmed === true, '请先核对汇总')
    p.approvedLeaves = scope.approvedLeaves
    p.locked = new Date().toISOString()
    p.snapshot = a
    return '确认并锁定月度考勤'
  }
  if (b.action === 'unlock') {
    ensure(p.locked, '本月未锁定')
    // Preserve the last locked snapshot from installations predating content versions.
    if (!p.contentHash && p.snapshot) {
      const versions = p.versions ??= {}
      versions[fingerprint(p)] = { version: p.version, firstLocked: p.locked }
    }
    delete p.contentHash
    delete p.locked
    delete p.snapshot
    return '解锁月份'
  }
  ensure(['resolve', 'undo', 'void', 'punch'].includes(b.action), '不支持该考勤操作')
  ensure(person, '请选择员工')
  ensure(days.includes(d) && employed(person, d), '日期超出当月在岗区间')
  const label = person.empNo + ' ' + d + ' '
  if (b.action === 'resolve') {
    const row = currentAnalysis(scope).daily.find((v) => v.person === person.id && v.date === d)
    ensure(row?.pending, '请刷新异常列表')
    ensure(['确认出勤', '确认缺勤', '认可打卡', '自定义核对'].includes(b.kind), '请选择处理方式')
    if (b.kind === '认可打卡')
      ensure(!row.work || (row.worked > 0 && !row.status.includes('缺卡')), '缺卡请先补卡或核实出勤')
    else ensure(row.work, '休息日只能核对打卡')
    const fix: Resolution = { person: person.id, date: d, kind: b.kind }
    let detail = ''
    if (b.kind === '自定义核对') {
      const remaining = row.requiredMinutes ?? 0
      const names = { worked: '出勤', late: '迟到', early: '早退', absent: '缺勤' } as const
      const values = {} as Record<keyof typeof names, number>
      for (const key of Object.keys(names) as (keyof typeof names)[]) {
        const value = b[key]
        ensure(Number.isInteger(value) && value >= 0 && value <= remaining,
          '自定义核对的' + names[key] + '分钟须为 0 到 ' + remaining + ' 之间的整数')
        values[key] = value
      }
      ensure(values.worked + values.absent <= remaining,
        '自定义出勤与缺勤分钟之和不能超过当天剩余应出勤 ' + remaining + ' 分钟')
      Object.assign(fix, values)
      detail = ` 出勤 ${values.worked} / 迟到 ${values.late} / 早退 ${values.early} / 缺勤 ${values.absent} 分`
    }
    p.resolutions.push(fix)
    return label + b.kind + detail
  }
  if (b.action === 'undo') {
    clear(person.id, d, d)
    return label + '撤回核对'
  }
  const time = clock(String(b.time))
  ensure(time, '请填写有效打卡时间')
  const midday = (minutes(p.rules.lunch) + minutes(p.rules.resume)) / 2
  const inferredType = minutes(time.slice(0, 5)) < midday ? 'onDuty' : 'offDuty'
  if (b.action === 'punch')
    ensure(b.makeupType === undefined || b.makeupType === inferredType, '补签类型与打卡时间不符')
  const makeupType =
    b.makeupType === 'onDuty' || b.makeupType === 'offDuty' ? b.makeupType : inferredType
  const record = {
    person: person.id,
    date: d,
    time,
    source: '手动补卡',
    makeupType: b.action === 'punch' ? makeupType : undefined,
  }
  const old = p.punches.find((v) => !v.voidReason && punchKey(v) === punchKey(record))
  if (b.action === 'punch') {
    if (makeupType === 'offDuty') {
      const row = currentAnalysis(scope).daily.find(v => v.person === person.id && v.date === d)
      ensure(!row?.onDutyLate, '该员工当天有上班迟到待处理，请使用上班补签额度')
    }
    const alreadyMadeUp = p.punches.some(v =>
      !v.voidReason && v.makeupType && v.person === person.id && v.date === d &&
      makeupSlot(p.rules, v.time) === makeupSlot(p.rules, time),
    )
    ensure(!alreadyMadeUp, '该员工当天此时段已补卡。如需更正，请先作废原补卡记录')
    ensure(!old, '重复打卡或无效操作')
    const used = scope.punches.filter(v => v.person === person.id && !v.voidReason && v.makeupType === makeupType).length
    const limit = makeupType === 'onDuty' ? p.rules.makeupOnDutyLimit : p.rules.makeupOffDutyLimit
    ensure(used < limit, makeupType === 'onDuty' ? '该员工本月上班补签次数已用完' : '该员工本月下班补签次数已用完')
  }
  if (b.action === 'void') {
    ensure(old, '打卡不存在或已作废')
    old.voidReason = '手动作废'
  } else {
    ensure(b.action === 'punch', '不支持该考勤操作')
    p.punches.push(record)
  }
  clear(person.id, d, d)
  return label + time + (old ? ' 作废' : ' 补卡')
}

export function registerAttendance(
  app: Express,
  upload: RequestHandler,
  decodeUploadName: (name: string) => string,
) {
  app.get('/api/attendance/overtime-config', (_req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可查看加班时长规则' })
    res.json(store.overtimeConfig() ?? defaultOvertimeConfig)
  })
  app.get('/api/attendance/penalty-rules', (_req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可查看考勤异常扣款规则' })
    res.json(globalPenaltyRules())
  })
  app.post('/api/attendance/penalty-rules', (req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可维护考勤异常扣款规则' })
    ensure(req.body?.rules && typeof req.body.rules === 'object', '请填写考勤异常扣款规则')
    const rules = normalizePenaltyRules(req.body.rules, randomUUID(), new Date().toISOString())
    store.saveAttendancePenaltyRules(rules)
    res.json(rules)
  })
  app.post('/api/attendance/overtime-config', (req, res) => {
    if (res.locals.role !== 'admin' && res.locals.role !== 'hr')
      return res.status(403).json({ error: '仅管理员或人事可维护加班时长规则' })
    const current = store.overtimeConfig() ?? defaultOvertimeConfig
    ensure(current.revision === req.body?.revision, '设置已更新，请刷新后重试')
    const validated = validateOvertimeConfig(req.body)
    if (JSON.stringify({ ...validated, revision: current.revision }) === JSON.stringify(current)) return res.json(current)
    const config: OvertimeConfig = { ...validated, revision: randomUUID() }
    store.saveOvertimeConfig(config)
    res.json(config)
  })
  const url = '/api/attendance/:key'
  app.get(url, (req, res) => res.json(view(load(req.params.key))))
  app.get(url + '/payroll', (req, res) => {
    const p = load(req.params.key)
    ensure(p.locked && p.snapshot, '仅提供正式、已锁定的月度考勤')
    res.json({
      month: p.month,
      version: p.version,
      contentHash: p.contentHash,
      locked: p.locked,
      unit: 'minutes',
      rules: attendanceRules(p.rules),
      penaltyRules: globalPenaltyRules(),
      employees: p.snapshot.summary.map(attendanceFields),
    })
  })
  app.get(url + '/export', async (req, res, next) => {
    try {
      const p = attendanceScope(load(req.params.key)),
        template = req.query.template === '1'
      const bytes = await workbook(p, results(p), template)
      res
        .attachment(
          (template ? 'attendance-template' : 'attendance-' + p.month + (p.locked ? '-locked' : '-draft')) +
            '.xlsx',
        )
        .send(Buffer.from(bytes))
    } catch (e) {
      next(e)
    }
  })
  app.post(url + '/import', upload, async (req, res, next) => {
    try {
      const key = String(req.params.key),
        p = load(key)
      ensure(!p.locked && Number(req.body.version) === p.version, '月份已锁定或数据已变化，请刷新')
      ensure(req.body.revision === undefined || req.body.revision === (p.revision ?? ''), '考勤数据已更新，请刷新后重试')
      ensure(req.file, '请选择考勤表')
      const { preview, added, remember, importedIds } = await readAttendance(
        p,
        req.file,
        req.body,
        store.attendanceMapping(),
      )
      const filename = decodeUploadName(req.file.originalname).split(/[\\/]/).pop()!
      const token = createHash('sha256')
        .update(
          JSON.stringify(['replace-month', filename, key, p.version, p.revision, p.people, preview, added, importedIds]),
        )
        .digest('hex')
      if (!req.body.token) {
        res.json({ ...preview, token })
        return
      }
      ensure(token === req.body.token && !preview.errors.length && added.length, '请重新预览并修正问题后导入')
      const previous = p.punches.length
      const reviewed = p.resolutions.length
      p.importFile = { name: filename, sheet: preview.sheet }
      p.punches = added
      p.importedIds = importedIds
      p.resolutions = []
      save(
        key,
        p,
        `整月导入 ${added.length} 条打卡，替换旧打卡 ${previous} 条（含补卡和作废记录），重置核对 ${reviewed} 条`,
        req.body.remember === 'true' ? remember : undefined,
      )
      store.audit(
        res.locals.employeeId ? '员工 ' + res.locals.employeeId : res.locals.role || 'local',
        '导入打卡记录 ' + key + ' · ' + added.length + ' 条（替换 ' + previous + ' 条）',
        '',
      )
      res.json(view(p))
    } catch (e) {
      next(e)
    }
  })
  app.post(url, (req, res) => {
    const p = load(req.params.key)
    ensure(req.body.version === p.version && (req.body.revision === undefined || req.body.revision === (p.revision ?? null)), '数据已更新，请刷新后重试')
    ensure(!p.locked || ['unlock', 'penaltyRules'].includes(req.body.action), '月份已锁定，请先解锁')
    const action = change(p, req.body)
    save(req.params.key, p, action, undefined, req.body.action === 'lock')
    const verb = req.body.action
    if (verb === 'lock' || verb === 'unlock' || verb === 'config' || verb === 'penaltyRules')
      store.audit(
        res.locals.employeeId ? '员工 ' + res.locals.employeeId : res.locals.role || 'local',
        (verb === 'lock' ? '锁定考勤 ' : verb === 'unlock' ? '解锁考勤 ' : '修改考勤规则 ') + p.month,
        '',
      )
    res.json(view(p))
  })
}
