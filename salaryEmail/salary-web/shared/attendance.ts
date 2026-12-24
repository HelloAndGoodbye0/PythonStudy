import type { PenaltyRules } from './attendancePenalty'

export type Person = {
  id: string
  empNo: string
  name: string
  department: string
  from?: string
  to?: string
}
export type Shift = {
  start: string
  lunch: string
  resume: string
  end: string
  grace: number
  early: number
  punches: number
  weekdays: number[]
  lateToAbsentAfter: number
  makeupOnDutyLimit: number
  makeupOffDutyLimit: number
}
export const defaults: Shift = {
  start: '09:00',
  lunch: '12:00',
  resume: '13:00',
  end: '18:00',
  grace: 0,
  early: 0,
  punches: 2,
  weekdays: [1, 2, 3, 4, 5],
  lateToAbsentAfter: 30,
  makeupOnDutyLimit: 1,
  makeupOffDutyLimit: 3,
}
export type Punch = {
  person: string
  date: string
  time: string
  source: string
  device?: string
  punchType?: string
  note?: string
  voidReason?: string
  makeupType?: 'onDuty' | 'offDuty'
}
export interface LeaveRecord {
  id: string
  person: string
  date: string
  hours: number
  halves?: { am: boolean; pm: boolean }
  timeRange?: [number, number]
  type: string
  reason: string
}
export function makeupSlot(rules: Shift, time: string) {
  const clock = minutes(time.slice(0, 5))
  const lunch = minutes(rules.lunch)
  const resume = minutes(rules.resume)
  const morning = clock < (lunch + resume) / 2
  if (rules.punches !== 4) return morning ? 0 : 1
  if (morning) return clock < (minutes(rules.start) + lunch) / 2 ? 0 : 1
  return clock < (resume + minutes(rules.end)) / 2 ? 2 : 3
}

export type Resolution = {
  person: string
  date: string
  kind: '确认出勤' | '确认缺勤' | '认可打卡' | '自定义核对'
  worked?: number
  late?: number
  early?: number
  absent?: number
}
export type Period = {
  month: string
  importFile?: { name: string; sheet: string }
  people: Person[]
  rules: Shift
  penaltyRules?: PenaltyRules
  calendar: Record<string, boolean>
  punches: Punch[]
  leaves: LeaveRecord[]
  approvedLeaves?: LeaveRecord[]
  importedPeople?: number
  importedIds?: string[]
  resolutions: Resolution[]
  events: { time: string; action: string }[]
  version: number
  revision?: string
  contentHash?: string
  versions?: Record<string, { version: number; firstLocked: string }>
  locked?: string
  snapshot?: Analysis
}
export type Preview = {
  suggestedMonth?: string
  sheets: string[]
  sheet: string
  headers: string[]
  mapping: Record<string, number>
  format: string
  errors: string[]
  duplicates: number
  added: number
  sample: (Punch & { name: string })[]
  matched: number
}
export type View = {
  hasRoster: boolean
  pendingLeaveSync: number
  period: Period
  analysis: Analysis
  mapping?: Record<string, string>
}
export function dates(month: string) {
  const [y, m] = month.split('-').map(Number)
  return Array.from(
    { length: new Date(Date.UTC(y, m, 0)).getUTCDate() },
    (_, i) => month + '-' + String(i + 1).padStart(2, '0'),
  )
}
export function minutes(t: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? +t.slice(0, 2) * 60 + +t.slice(3) : NaN
}
export function workday(p: Pick<Period, 'rules' | 'calendar'>, date: string) {
  return p.calendar[date] ?? p.rules.weekdays.includes(new Date(date + 'T00:00:00Z').getUTCDay())
}
export function employed(c: Person, d: string) {
  return (!c.from || d >= c.from) && (!c.to || d <= c.to)
}
type Range = [number, number]
function windows(r: Shift): Range[] {
  return [
    [minutes(r.start), minutes(r.lunch)],
    [minutes(r.resume), minutes(r.end)],
  ]
}
const length = (ranges: Range[]) => ranges.reduce((sum, [a, b]) => sum + b - a, 0)
function cut(ranges: Range[], a: number, b: number): Range[] {
  return ranges.flatMap(([x, y]): Range[] =>
    x >= b || y <= a ? [[x, y]] : [...(x < a ? [[x, a] as Range] : []), ...(y > b ? [[b, y] as Range] : [])],
  )
}
function remainingShift(shift: Range[], approved: LeaveRecord[]) {
  return approved.reduce<Range[]>((ranges, leave) => {
    if (leave.timeRange) return cut(ranges, ...leave.timeRange)
    if (leave.halves?.am) ranges = cut(ranges, ...shift[0])
    if (leave.halves?.pm) ranges = cut(ranges, ...shift[1])
    return ranges
  }, shift)
}
export function exceedsRemainingShift(fix: Resolution, requiredMinutes: number) {
  return fix.kind === '自定义核对' && (
    (fix.worked ?? 0) + (fix.absent ?? 0) > requiredMinutes ||
    (fix.late ?? 0) > requiredMinutes || (fix.early ?? 0) > requiredMinutes
  )
}
export function hasOverlappingLeaveResolution(period: Period) {
  const included = new Set(period.snapshot?.summary.map(row => row.id))
  const shift = windows(period.rules)
  return period.resolutions.some(fix => {
    if (fix.kind !== '自定义核对' || !included.has(fix.person)) return false
    const approved = (period.approvedLeaves ?? []).filter(row => row.person === fix.person && row.date === fix.date)
    return approved.length > 0 && exceedsRemainingShift(fix, length(remainingShift(shift, approved)))
  })
}
export type Daily = {
  person: string
  date: string
  times: string[]
  status: string
  work: boolean
  worked: number
  late: number
  onDutyLate?: boolean
  approvedLeave?: string[]
  requiredMinutes?: number
  early: number
  missedCount: number
  makeupCount: number
  pending: boolean
  absent: number
  policyAbsent: number
  /** 旷工半天但当天仍有出勤的分钟数：按天/按日薪折算时不会被实到天数扣掉，需单独扣款 */
  policyAbsentPartial: number
}
export type Summary = Person & {
  expected: number
  present: number
  worked: number
  late: number
  lateCount: number
  early: number
  earlyCount: number
  missedCount: number
  makeupCount: number
  lateEvents: number[]
  leaveCount: number
  absent: number
  policyAbsent: number
  policyAbsentPartial: number
  pending: number
}
export type Analysis = { daily: Daily[]; summary: Summary[]; pending: number }
export function analyze(p: Period, today: string, nowMinutes = 1440): Analysis {
  const daily: Daily[] = [],
    summary: Summary[] = []
  const index = new Map<string, string[]>()
  const makeupIndex = new Map<string, number>()
  for (const punch of p.punches) {
    if (punch.voidReason) continue
    const key = punch.person + '|' + punch.date
    const list = index.get(key) ?? []
    list.push(punch.time)
    index.set(key, list)
    if (punch.makeupType) makeupIndex.set(key, (makeupIndex.get(key) ?? 0) + 1)
  }
  const leaveIndex = new Map<string, number>()
  const approvedByDay = new Map<string, LeaveRecord[]>()
  for (const leave of p.approvedLeaves ?? []) {
    const key = leave.person + '|' + leave.date
    const list = approvedByDay.get(key) ?? []
    list.push(leave)
    approvedByDay.set(key, list)
  }
  for (const leave of [...(p.leaves ?? []), ...(p.approvedLeaves ?? [])]) {
    leaveIndex.set(leave.person, (leaveIndex.get(leave.person) ?? 0) + 1)
  }
  const resolved = new Map(p.resolutions.map((r) => [r.person + '|' + r.date, r]))
  const month = dates(p.month),
    shift = windows(p.rules)
  for (const person of p.people) {
    const s: Summary = {
      ...person,
      expected: 0,
      present: 0,
      worked: 0,
      late: 0,
      lateCount: 0,
      early: 0,
      earlyCount: 0,
      missedCount: 0,
      makeupCount: 0,
      lateEvents: [],
      leaveCount: leaveIndex.get(person.id) ?? 0,
      absent: 0,
      policyAbsent: 0,
      policyAbsentPartial: 0,
      pending: 0,
    }
    for (const date of month) {
      const key = person.id + '|' + date
      const times = (index.get(key) ?? []).sort()
      const work = workday(p, date) && employed(person, date)
      const row: Daily = {
        date,
        person: person.id,
        times,
        work,
        worked: 0,
        late: 0,
        early: 0,
        missedCount: 0,
        makeupCount: makeupIndex.get(key) ?? 0,
        absent: 0,
        policyAbsent: 0,
        policyAbsentPartial: 0,
        status: '',
        pending: false,
      }
      daily.push(row)
      if (!employed(person, date)) {
        row.status = '不在岗'
        continue
      }
      if (work) s.expected++
      const approved = approvedByDay.get(key) ?? []
      const required = work ? remainingShift(shift, approved) : []
      if (approved.length) row.approvedLeave = approved.map(leave => {
        if (leave.timeRange) {
          const [from, to] = leave.timeRange.map(n =>
            String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0'),
          )
          return leave.type + ' ' + from + '–' + to
        }
        const half = leave.halves?.am && leave.halves?.pm ? '' : leave.halves?.am ? '上午' : '下午'
        return half + leave.type
      })
      const flags: string[] = []
      let onDutyLate = false
      const need = length(required)
      row.requiredMinutes = need
      const clocks = times.map((t) => minutes(t.slice(0, 5)))
      if (!need) {
        if (times.length && !approved.length) flags.push('休息日打卡')
      } else if (!times.length) flags.push('无打卡')
      else {
        const remainingShifts = shift.filter(([a, b]) => required.some(([x, y]) => x < b && y > a))
        const groupByHalf = p.rules.punches === 4 || remainingShifts.length < shift.length
        const ranges: Range[] = groupByHalf ? remainingShifts : [[0, 1440]]
        const midday = (shift[0][1] + shift[1][0]) / 2
        for (const [a, b] of ranges) {
          const part = required.filter(([x, y]) => x < b && y > a)
          const punches =
            !groupByHalf
              ? clocks
              : clocks.filter((t) => (a === shift[0][0] ? t < midday : t >= midday))
          const unique = [...new Set(punches)].sort((x, y) => x - y)
          if (!unique.length) {
            flags.push('缺卡')
            row.missedCount++
            continue
          }
          const first = unique[0],
            last = unique[unique.length - 1]
          // 只统计首次打卡前、仍应出勤的分钟，排除午休和批准的请假。
          const late = length(cut(part, first, 1440))
          const lateLimit = p.rules.lateToAbsentAfter ?? 30
          const morningPart = part[0][0] < shift[0][1]
          // 有批准请假时，迟到按累计迟到处理，不再升级为旷工半天/全天，避免与请假重复扣款
          if (morningPart && late > lateLimit && !approved.length) {
            onDutyLate = true
            const afternoonPunch = clocks.some((t) => t >= shift[1][0])
            const absentMinutes = afternoonPunch ? 240 : 480
            // 旷工扣款使用制度分钟，实际缺勤只占用出勤那一段的班次时间。
            const missedWorkMinutes = groupByHalf ? (afternoonPunch ? length(part) : need) : absentMinutes
            row.absent += missedWorkMinutes
            row.policyAbsent += absentMinutes
            if (afternoonPunch) row.policyAbsentPartial += absentMinutes
            flags.push(afternoonPunch ? '旷工半天' : '旷工全天')
            if (groupByHalf) {
              // 四次打卡班次的下午工时由下午打卡单独核算。
              if (!afternoonPunch) break
            } else {
              row.worked = Math.max(0, need - absentMinutes)
            }
            continue
          }
          if (unique.length < 2) {
            flags.push('缺卡')
            row.missedCount++
            continue
          }
          // 只统计最后一次打卡之后、未被批准请假覆盖的应出勤分钟
          const early = length(cut(part, 0, last))
          row.worked += length(part) - length(cut(part, first, last))
          if (late > p.rules.grace) {
            row.late += late
            if (morningPart) onDutyLate = true
            flags.push('迟到')
          }
          if (early > p.rules.early) {
            row.early += early
            flags.push('早退')
          }
        }
        if (!row.worked && !row.policyAbsent && !flags.includes('缺卡')) flags.push('未覆盖班次')
      }
      const ongoing = date === today && nowMinutes < shift[1][1]
      const resolution = resolved.get(key)
      const needsReview = approved.length > 0 && !!resolution && exceedsRemainingShift(resolution, need)
      const fix = needsReview ? undefined : resolution
      if (needsReview) flags.unshift('请假变更，需重新核对')
      if (fix?.kind === '确认出勤') {
        row.worked = need
        row.absent = row.policyAbsent = row.policyAbsentPartial = 0
        row.late = row.early = 0
        row.missedCount = 0
      }
      if (fix?.kind === '确认缺勤') {
        row.worked = 0
        row.absent = need
        row.policyAbsent = row.policyAbsentPartial = 0
        row.late = row.early = 0
        row.missedCount = 0
      }
      if (fix?.kind === '自定义核对') {
        row.worked = fix.worked ?? 0
        row.absent = fix.absent ?? 0
        row.late = fix.late ?? 0
        row.early = fix.early ?? 0
        row.policyAbsent = row.policyAbsentPartial = 0
        row.missedCount = 0
      }
      if (onDutyLate && !fix) row.onDutyLate = true
      row.pending = flags.length > 0 && !fix && date <= today && !ongoing
      row.status =
        fix?.kind ||
        (date > today && !times.length
          ? '未到日期'
          : [...new Set(flags)].join('、') || (approved.length ? '已请假' : work ? '正常' : '休息'))
      if (ongoing && work && !fix && need) {
        row.status = '进行中'
        row.early = 0
      }
      if (row.pending) s.pending++
      if (row.worked) s.present++
      s.worked += row.worked
      s.absent += row.absent
      s.policyAbsent += row.policyAbsent
      s.policyAbsentPartial += row.policyAbsentPartial
      s.late += row.late
      s.early += row.early
      if (row.late) {
        s.lateCount++
        s.lateEvents.push(row.late)
      }
      if (row.early) s.earlyCount++
      s.missedCount += row.missedCount
      s.makeupCount += row.makeupCount
    }
    summary.push(s)
  }
  return {
    daily,
    summary,
    pending: summary.reduce((n, s) => n + s.pending, 0),
  }
}
