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
}
export const defaults: Shift = {
  start: '09:00',
  lunch: '12:00',
  resume: '13:00',
  end: '18:00',
  grace: 5,
  early: 0,
  punches: 2,
  weekdays: [1, 2, 3, 4, 5],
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
}
export type Resolution = {
  person: string
  date: string
  kind: '确认出勤' | '确认缺勤' | '认可打卡'
  reason: string
}
export type Period = {
  month: string
  importFile?: { name: string; sheet: string }
  people: Person[]
  rules: Shift
  calendar: Record<string, boolean>
  punches: Punch[]
  importedPeople?: number
  importedIds?: string[]
  resolutions: Resolution[]
  events: { time: string; action: string }[]
  version: number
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
  rosterChanged: boolean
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
export function workday(p: Period, date: string) {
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
export type Daily = {
  person: string
  date: string
  times: string[]
  status: string
  work: boolean
  worked: number
  late: number
  early: number
  pending: boolean
  absent: number
}
export type Summary = Person & {
  expected: number
  present: number
  days: number
  worked: number
  late: number
  lateCount: number
  early: number
  earlyCount: number
  absent: number
  pending: number
}
export type Analysis = { daily: Daily[]; summary: Summary[]; pending: number }
export function analyze(p: Period, today: string, nowMinutes = 1440): Analysis {
  const daily: Daily[] = [],
    summary: Summary[] = []
  const index = new Map<string, string[]>()
  for (const punch of p.punches) {
    if (punch.voidReason) continue
    const key = punch.person + '|' + punch.date
    const list = index.get(key) ?? []
    list.push(punch.time)
    index.set(key, list)
  }
  const resolved = new Map(p.resolutions.map((r) => [r.person + '|' + r.date, r]))
  const month = dates(p.month),
    shift = windows(p.rules),
    standard = length(shift)
  for (const person of p.people) {
    const s: Summary = {
      ...person,
      expected: 0,
      present: 0,
      days: 0,
      worked: 0,
      late: 0,
      lateCount: 0,
      early: 0,
      earlyCount: 0,
      absent: 0,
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
        absent: 0,
        status: '',
        pending: false,
      }
      daily.push(row)
      if (!employed(person, date)) {
        row.status = '不在岗'
        continue
      }
      if (work) s.expected++
      const required = work ? shift : []
      const flags: string[] = []
      const need = length(required)
      const clocks = times.map((t) => minutes(t.slice(0, 5)))
      if (!need) {
        if (times.length) flags.push('休息日打卡')
      } else if (!times.length) flags.push('无打卡')
      else {
        const ranges: Range[] =
          p.rules.punches === 4
            ? shift.filter(([a, b]) => required.some(([x, y]) => x < b && y > a))
            : [[0, 1440]]
        const midday = (shift[0][1] + shift[1][0]) / 2
        for (const [a, b] of ranges) {
          const part = required.filter(([x, y]) => x < b && y > a)
          const punches =
            p.rules.punches === 2
              ? clocks
              : clocks.filter((t) => (a === shift[0][0] ? t < midday : t >= midday))
          if (new Set(punches).size < 2) {
            flags.push('缺卡')
            continue
          }
          const first = punches[0],
            last = punches[punches.length - 1]
          row.worked += length(part) - length(cut(part, first, last))
          const late = first - part[0][0],
            early = part[part.length - 1][1] - last
          if (late > p.rules.grace) {
            row.late += late
            flags.push('迟到')
          }
          if (early > p.rules.early) {
            row.early += early
            flags.push('早退')
          }
        }
        if (!row.worked && !flags.includes('缺卡')) flags.push('未覆盖班次')
      }
      const ongoing = date === today && nowMinutes < shift[1][1]
      const fix = resolved.get(key)
      if (fix?.kind === '确认出勤') {
        row.worked = need
        row.late = row.early = 0
      }
      if (fix?.kind === '确认缺勤') {
        row.worked = 0
        row.absent = need
        row.late = row.early = 0
      }
      row.pending = flags.length > 0 && !fix && date <= today && !ongoing
      row.status =
        fix?.kind ||
        (date > today && !times.length
          ? '未到日期'
          : [...new Set(flags)].join('、') || (work ? '正常' : '休息'))
      if (ongoing && work && !fix && need) {
        row.status = '进行中'
        row.early = 0
      }
      if (row.pending) s.pending++
      if (row.worked) s.present++
      s.worked += row.worked
      s.absent += row.absent
      s.late += row.late
      s.early += row.early
      if (row.late) s.lateCount++
      if (row.early) s.earlyCount++
    }
    s.days = Number((s.worked / standard).toFixed(4))
    summary.push(s)
  }
  return {
    daily,
    summary,
    pending: summary.reduce((n, s) => n + s.pending, 0),
  }
}
