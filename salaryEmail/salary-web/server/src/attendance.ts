import type { Express, RequestHandler } from 'express'
import { createHash } from 'node:crypto'
import {
  analyze,
  dates,
  defaults,
  employed,
  minutes,
  workday,
  type Period,
  type Shift,
} from '../../shared/attendance'
import { clock, punchKey, readAttendance, workbook } from './attendanceFiles'
import { store } from './store'

const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
// 完整名单只用于匹配下一份文件。旧月份从原始导入记录还原范围，作废打卡不移除员工。
function attendanceScope(p: Period): Period {
  const ids = new Set(
    p.snapshot?.summary.map((c) => c.id) ??
      p.importedIds ??
      p.punches.filter((v) => v.source.startsWith('文件导入')).map((v) => v.person),
  )
  if (!ids.size) for (const v of p.punches) ids.add(v.person)
  const lastImport = p.events.findIndex((e) => e.action.startsWith('整月导入 '))
  return {
    ...p,
    people: p.people.filter((c) => ids.has(c.id)),
    punches: p.punches.filter((v) => ids.has(v.person)),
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
function reason(value: unknown) {
  ensure(typeof value === 'string' && value.trim() && value.length <= 400, '请填写原因或意见（最多 400 字）')
  return value.trim()
}
function roster() {
  return store.contacts
    .filter((c) => c.active)
    .map(({ id, empNo, name, department }) => ({ id, empNo, name, department }))
}
function initial(month: string, demo: boolean): Period {
  const p: Period = {
    month,
    demo,
    people: roster(),
    rules: structuredClone(defaults),
    calendar: {},
    punches: [],
    resolutions: [],
    events: [],
    version: 0,
  }
  if (!demo) return p
  p.people = ['林小样', '陈小样', '吴小样', '周小样'].map((name, i) => ({
    name,
    id: 'sample-' + i,
    empNo: 'SIM00' + (i + 1),
    department: ['研发部', '运营部', '人事部', '财务部'][i],
  }))
  const days = dates(month).filter((d) => workday(p, d))
  p.people[3].from = days[5]
  for (const [i, c] of p.people.entries()) {
    for (const d of days) {
      if (!employed(c, d) || (i === 0 && d === days[0]) || (i === 2 && d === days[2])) continue
      const start = i === 1 && d === days[1] ? '09:16:00' : '08:55:00'
      const end = i === 2 && d === days[1] ? '17:30:00' : i === 0 && d === days[3] ? '19:00:00' : '18:02:00'
      for (const time of i === 1 && d === days[0] ? [start] : [start, end])
        p.punches.push({ date: d, time, person: c.id, source: '模拟' })
    }
  }
  const rest = dates(month).find((d) => !workday(p, d))!
  p.punches.push({ date: rest, time: '10:00:00', person: 'sample-0', source: '模拟' })
  return p
}
function load(key: string) {
  ensure(/^(demo-)?20\d\d-(0[1-9]|1[0-2])$/.test(key), '请选择有效考勤月份')
  return store.attendance(key) ?? initial(key.slice(-7), key.startsWith('demo-'))
}
// 旧月份保留原始记录，接口只返回考勤字段。
function attendanceRules(r: Shift) {
  const { start, lunch, resume, end, grace, early, punches, weekdays } = r
  return { start, lunch, resume, end, grace, early, punches, weekdays }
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
      status: /请假|已批加班/.test(d.status) ? '历史确认' : d.status,
    })),
  }
}
function view(raw: Period) {
  const p = attendanceScope(raw)
  const rosterChanged =
    !p.demo &&
    !p.locked &&
    roster().some((c) => !raw.people.some((x) => x.id === c.id && x.empNo === c.empNo && x.name === c.name))
  return {
    hasRoster: raw.people.length > 0,
    rosterChanged,
    period: {
      ...p,
      snapshot: undefined,
      requests: undefined,
      rules: attendanceRules(p.rules),
      events: p.events.filter(
        (e) => !/^.*? (登记\S+ \d{4}-\d\d-\d\dT|\S+ \d{4}-\d\d-\d\dT\S+ 已(通过|驳回|撤销))/.test(e.action),
      ),
    },
    analysis: results(p),
    mapping: p.demo ? undefined : store.attendanceMapping(),
  }
}
function save(key: string, p: Period, action: string, mapping?: Record<string, string>) {
  ensure((store.attendance(key)?.version ?? 0) === p.version, '考勤数据已更新，请刷新后重试')
  p.events.unshift({ time: new Date().toISOString(), action })
  p.version++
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
  if (b.action === 'sync') {
    ensure(!p.demo, '演示环境不能同步正式员工')
    const active = roster()
    const keep = new Set(scope.people.map((c) => c.id))
    p.people = [
      ...active.map((c) => ({ ...p.people.find((x) => x.id === c.id), ...c })),
      ...p.people.filter((c) => keep.has(c.id) && !active.some((x) => x.id === c.id)),
    ]
    return '同步在职员工，保留本月已有记录的离职人员'
  }
  if (b.action === 'lock') {
    ensure(scope.people.length, '没有员工可供结算')
    ensure(p.demo || p.month < today().slice(0, 7), '自然月结束后才可锁定正式考勤')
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
    ensure(!a.pending, '仍有考勤异常待核对')
    ensure(b.confirmed === true, '请先核对汇总')
    p.locked = new Date().toISOString()
    p.snapshot = a
    return '确认并锁定月度考勤'
  }
  if (b.action === 'unlock') {
    ensure(p.locked, '本月未锁定')
    const why = reason(b.reason)
    delete p.locked
    delete p.snapshot
    return '解锁月份 · ' + why
  }
  ensure(['range', 'resolve', 'undo', 'void', 'punch'].includes(b.action), '不支持该考勤操作')
  ensure(person, '请选择员工')
  if (b.action === 'range') {
    ensure(days.includes(b.from) && days.includes(b.to) && b.from <= b.to, '请选择本月在岗日期范围')
    person.from = b.from
    person.to = b.to
    ensure(
      !p.punches.some((v) => v.person === person.id && !v.voidReason && !employed(person, v.date)),
      '区间外有打卡记录，请先核对',
    )
    clear(person.id, days[0], days.at(-1)!)
    return person.empNo + ' 在岗区间 ' + b.from + ' 至 ' + b.to
  }
  ensure(days.includes(d) && employed(person, d), '日期超出当月在岗区间')
  const why = reason(b.reason)
  const label = person.empNo + ' ' + d + ' '
  if (b.action === 'resolve') {
    const row = currentAnalysis(scope).daily.find((v) => v.person === person.id && v.date === d)
    ensure(row?.pending, '请刷新异常列表')
    ensure(['确认出勤', '确认缺勤', '认可打卡'].includes(b.kind), '请选择处理方式')
    if (b.kind === '认可打卡')
      ensure(!row.work || (row.worked > 0 && !row.status.includes('缺卡')), '缺卡请先补卡或核实出勤')
    else ensure(row.work, '休息日只能核对打卡')
    p.resolutions.push({ person: person.id, date: d, kind: b.kind, reason: why })
    return label + b.kind + ' · ' + why
  }
  if (b.action === 'undo') {
    clear(person.id, d, d)
    return label + '撤回核对 · ' + why
  }
  const time = clock(String(b.time))
  ensure(time, '请填写有效打卡时间')
  const record = { person: person.id, date: d, time, source: '手动补卡 · ' + why }
  const old = p.punches.find((v) => !v.voidReason && punchKey(v) === punchKey(record))
  if (b.action === 'void') {
    ensure(old, '打卡不存在或已作废')
    old.voidReason = why
  } else {
    ensure(b.action === 'punch' && !old, '重复打卡或无效操作')
    p.punches.push(record)
  }
  clear(person.id, d, d)
  return label + time + (old ? ' 作废' : ' 补卡') + ' · ' + why
}

export function registerAttendance(app: Express, upload: RequestHandler) {
  const url = '/api/attendance/:key'
  app.get(url, (req, res) => res.json(view(load(req.params.key))))
  app.get(url + '/payroll', (req, res) => {
    const p = load(req.params.key)
    ensure(!p.demo && p.locked && p.snapshot, '仅提供正式、已锁定的月度考勤')
    res.json({
      month: p.month,
      version: p.version,
      locked: p.locked,
      unit: 'minutes',
      rules: attendanceRules(p.rules),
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
          (template
            ? 'attendance-template'
            : (p.demo ? 'demo-' : '') + 'attendance-' + p.month + (p.locked ? '-locked' : '-draft')) +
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
      ensure(req.file, '请选择考勤表')
      const { preview, added, remember, importedIds } = await readAttendance(
        p,
        req.file,
        req.body,
        p.demo ? undefined : store.attendanceMapping(),
      )
      const token = createHash('sha256')
        .update(JSON.stringify(['replace-month', key, p.version, p.people, preview, added, importedIds]))
        .digest('hex')
      if (!req.body.token) {
        res.json({ ...preview, token })
        return
      }
      ensure(token === req.body.token && !preview.errors.length && added.length, '请重新预览并修正问题后导入')
      const previous = p.punches.length
      const reviewed = p.resolutions.length
      p.punches = added
      p.importedIds = importedIds
      p.resolutions = []
      save(
        key,
        p,
        `整月导入 ${added.length} 条打卡，替换旧记录 ${previous} 条，重置核对 ${reviewed} 条`,
        !p.demo && req.body.remember === 'true' ? remember : undefined,
      )
      res.json(view(p))
    } catch (e) {
      next(e)
    }
  })
  app.post(url, (req, res) => {
    const p = load(req.params.key)
    ensure(req.body.version === p.version, '数据已更新，请刷新后重试')
    ensure(!p.locked || req.body.action === 'unlock', '月份已锁定，请先解锁')
    const action = change(p, req.body)
    save(req.params.key, p, action)
    res.json(view(p))
  })
}
