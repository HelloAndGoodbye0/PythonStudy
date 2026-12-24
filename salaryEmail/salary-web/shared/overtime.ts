import { employed, minutes, workday, type Period, type Person, type Shift } from './attendance'
import { leaveMinutesForMonth, type LeaveRequest } from './leave'
import type { Contact } from './types'

export type OvertimeRequest = {
  id: string
  employeeId: string
  name: string
  department: string
  date: string
  /** 结束日期，跨次日时存在；旧申请无此字段，按结束时间不晚于开始时间视为跨午夜 */
  toDate?: string
  startTime: string
  endTime: string
  /** 有效加班分钟，按 1:1 折算调休 */
  minutes: number
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn'
  history: { at: string; actor: string; action: string; note: string }[]
}

export type CompLeaveBalance = {
  earnedMinutes: number
  usedMinutes: number
  remainingMinutes: number
  earnedHours: number
  usedHours: number
  remainingHours: number
}

export type OvertimeExcludedRange = { start: string; end: string }
export type OvertimeConfig = {
  revision: string
  /** 工作日加班开始时间（HH:MM）；空表示按制度下班时间，早于制度下班时间时以下班时间为准 */
  workdayStart: string
  /** 周末（休息日）加班不计入时长的每日时段，按自然日钟点扣除重叠分钟 */
  excludedRanges: OvertimeExcludedRange[]
}

export const defaultOvertimeConfig: OvertimeConfig = {
  revision: 'default',
  workdayStart: '',
  excludedRanges: [],
}

export type OvertimeList = {
  hasApprovalAccess: boolean
  isBackupApprover: boolean
  compQuota: CompLeaveBalance | null
  requests: (OvertimeRequest & { canReview: boolean })[]
}

export function validateOvertimeConfig(body: unknown) {
  const source = body ?? {}
  const rawStart = (source as { workdayStart?: unknown }).workdayStart
  const workdayStart = rawStart === undefined || rawStart === null || rawStart === '' ? '' : String(rawStart)
  if (workdayStart && !/^([01]\d|2[0-3]):[0-5]\d$/.test(workdayStart))
    throw Error('工作日加班开始时间格式不正确')
  const rawRanges = (source as { excludedRanges?: unknown }).excludedRanges
  if (!Array.isArray(rawRanges) || rawRanges.length > 20) throw Error('不计入时段最多 20 段')
  const ranges = rawRanges.map((r: any) => {
    const start = String(r?.start ?? '')
    const end = String(r?.end ?? '')
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end))
      throw Error('请填写有效的不计入时段（24 小时制）')
    if (start >= end) throw Error('不计入时段的结束时间必须晚于开始时间')
    return { start, end }
  }).sort((a, b) => a.start.localeCompare(b.start))
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) throw Error('不计入时段不能重叠')
  }
  return { workdayStart, excludedRanges: ranges }
}

/** 按自然日钟点扣除周末（休息日）加班中的不计入时段 */
function excludedMinutes(start: number, end: number, ranges: OvertimeExcludedRange[]) {
  if (!ranges.length) return 0
  const parsed = ranges.map(r => ({ start: minutes(r.start), end: minutes(r.end) }))
  let total = 0
  for (let day = Math.floor(start / 1440); day <= Math.floor((end - 1) / 1440); day++) {
    const base = day * 1440
    for (const r of parsed) {
      total += Math.max(0, Math.min(end, base + r.end) - Math.max(start, base + r.start))
    }
  }
  return total
}

/**
 * 计算有效加班分钟：
 * - 工作日仅统计 max(制度下班时间, 配置的工作日加班开始时间) 之后的时长；
 * - 休息日 / 非在职日统计全部时长，并按配置扣除不计入时段；
 * - 传入 toDate 时按开始 / 结束日期计算跨度；旧调用无 toDate 时，结束时间不晚于开始时间视为跨午夜，归属加班开始日。
 */
export function overtimeMinutes(
  date: string, startTime: string, endTime: string,
  person: Person, period: Period | undefined, defaultRules: Shift,
  toDate = date, config?: OvertimeConfig,
) {
  const start = minutes(startTime)
  const rawEnd = minutes(endTime)
  if (!Number.isFinite(start) || !Number.isFinite(rawEnd)) return 0
  const dayDiff = Math.round((Date.parse(toDate + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 86400000)
  if (!Number.isFinite(dayDiff) || dayDiff < 0) return 0
  const end = rawEnd + (dayDiff || (rawEnd <= start ? 1 : 0)) * 1440
  if (end <= start || end - start > 1440) return 0
  const rules = period?.rules ?? defaultRules
  const isWorkday = workday({ rules, calendar: period?.calendar ?? {} }, date)
  if (!isWorkday || !employed(person, date))
    return Math.max(0, end - start - excludedMinutes(start, end, config?.excludedRanges ?? []))
  const configuredStart = config?.workdayStart ? minutes(config.workdayStart) : 0
  const after = Math.max(start, minutes(rules.end), Number.isFinite(configuredStart) ? configuredStart : 0)
  return Math.max(0, end - after)
}

/** 调休额度：已批准加班按 1:1 累计；待审批 / 已批准 / 撤销待审批的调休请假占用额度 */
export function compLeaveBalance(
  employeeId: string,
  overtimes: OvertimeRequest[],
  leaveRequests: LeaveRequest[],
  periodOf: (month: string) => Period | undefined,
  defaultRules: Shift,
  contacts: Contact[],
  extraLeave: LeaveRequest[] = [],
): CompLeaveBalance {
  const earnedMinutes = overtimes
    .filter(r => r.employeeId === employeeId && r.status === 'approved')
    .reduce((sum, r) => sum + r.minutes, 0)
  const person = contacts.find(c => c.id === employeeId)
  const active = [...leaveRequests, ...extraLeave]
    .filter(r => r.employeeId === employeeId && r.type === '调休' &&
      ['pending', 'approved', 'cancel_pending'].includes(r.status))
  let usedMinutes = 0
  if (person && active.length) {
    const first = active.reduce((min, r) => r.from < min ? r.from : min, active[0].from).slice(0, 7)
    const last = active.reduce((max, r) => r.to > max ? r.to : max, active[0].to).slice(0, 7)
    const month = new Date(first + '-01T00:00:00Z')
    while (month.toISOString().slice(0, 7) <= last) {
      const key = month.toISOString().slice(0, 7)
      usedMinutes += active.reduce((sum, request) =>
        sum + leaveMinutesForMonth(request, key, person, periodOf(key), defaultRules), 0)
      month.setUTCMonth(month.getUTCMonth() + 1)
    }
  }
  const remainingMinutes = Math.max(0, earnedMinutes - usedMinutes)
  const hours = (m: number) => Math.round(m / 60 * 100) / 100
  return {
    earnedMinutes, usedMinutes, remainingMinutes,
    earnedHours: hours(earnedMinutes), usedHours: hours(usedMinutes), remainingHours: hours(remainingMinutes),
  }
}
