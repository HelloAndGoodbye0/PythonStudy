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

export type OvertimeList = {
  hasApprovalAccess: boolean
  isBackupApprover: boolean
  compQuota: CompLeaveBalance | null
  requests: (OvertimeRequest & { canReview: boolean })[]
}

/**
 * 计算有效加班分钟：
 * - 工作日仅统计制度下班时间之后的时长（自动扣除班次内时段）；
 * - 休息日 / 非在职日统计全部时长；
 * - 传入 toDate 时按开始 / 结束日期计算跨度；旧调用无 toDate 时，结束时间不晚于开始时间视为跨午夜，归属加班开始日。
 */
export function overtimeMinutes(
  date: string, startTime: string, endTime: string,
  person: Person, period: Period | undefined, defaultRules: Shift,
  toDate = date,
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
  if (!isWorkday || !employed(person, date)) return end - start
  return Math.max(0, end - Math.max(start, minutes(rules.end)))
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
