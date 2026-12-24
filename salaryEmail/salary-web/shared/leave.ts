import type { LeaveRecord, Period, Person, Shift } from './attendance'
import { dates, employed, minutes, workday } from './attendance'
import type { CompLeaveBalance } from './overtime'

export const leaveTypes = ['年假', '事假', '病假', '调休', '婚假', '其他'] as const
export type LeaveRequest = {
  id: string
  employeeId: string
  name: string
  department: string
  type: string
  from: string
  to: string
  startTime?: string
  endTime?: string
  startHalf?: 'am' | 'pm'
  endHalf?: 'am' | 'pm'
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'cancel_pending' | 'cancelled'
  history: { at: string; actor: string; action: string; note: string }[]
}

export type LeaveReviewer = { primary: string; backup: string }
export type AnnualQuotaSummary = {
  year: string
  employeeId: string
  hireDate: string
  days: number
  hoursPerDay: number
  minutes: number
  usedMinutes: number
  remainingMinutes: number
  usedDays: number
  remainingDays: number
}
export type LeaveList = {
  hasApprovalAccess: boolean
  isBackupApprover: boolean
  annualQuota: AnnualQuotaSummary | null
  compQuota?: CompLeaveBalance | null
  requests: (LeaveRequest & { canReview: boolean; lockedMonths: string[]; effectiveMinutes?: number })[]
  historical: (LeaveRecord & { name: string })[]
}

export function leaveBoundary(request: LeaveRequest, side: 'start' | 'end', rules: Shift) {
  if (side === 'start') return request.startTime ?? (request.startHalf === 'pm' ? rules.resume : rules.start)
  return request.endTime ?? (request.endHalf === 'am' ? rules.lunch : rules.end)
}

export function leaveRowsForMonth(period: Pick<Period, 'month' | 'rules' | 'calendar' | 'people'>, request: LeaveRequest): LeaveRecord[] {
  const person = period.people.find(person => person.id === request.employeeId)
  if (!person) return []
  return dates(period.month).flatMap<LeaveRecord>(date => {
    if (date < request.from || date > request.to || !workday(period, date) || !employed(person, date)) return []
    const rules = period.rules
    if (request.startTime && request.endTime) {
      const start = date === request.from ? minutes(request.startTime) : minutes(rules.start)
      const end = date === request.to ? minutes(request.endTime) : minutes(rules.end)
      const windows = [[minutes(rules.start), minutes(rules.lunch)], [minutes(rules.resume), minutes(rules.end)]]
      const covered = windows.reduce((total, [a, b]) => total + Math.max(0, Math.min(b, end) - Math.max(a, start)), 0)
      if (!covered) return []
      const timeRange: [number, number] = [Math.max(start, windows[0][0]), Math.min(end, windows[1][1])]
      return [{ id: request.id + ':' + date, person: person.id, date, type: request.type, hours: covered / 60, reason: '', timeRange }]
    }
    const halves = {
      am: date !== request.from || request.startHalf === 'am',
      pm: date !== request.to || request.endHalf === 'pm',
    }
    const hours = ((halves.am ? minutes(rules.lunch) - minutes(rules.start) : 0) +
      (halves.pm ? minutes(rules.end) - minutes(rules.resume) : 0)) / 60
    return [{ id: request.id + ':' + date, person: person.id, date, type: request.type, hours, reason: '', halves }]
  })
}

export function approvedLeaveRows(period: Period, requests: LeaveRequest[]): LeaveRecord[] {
  return requests.filter(request => request.status === 'approved' || request.status === 'cancel_pending')
    .flatMap(request => leaveRowsForMonth(period, request))
}

export function leaveMinutesForMonth(
  request: LeaveRequest, month: string, person: Person, period: Period | undefined, defaultRules: Shift,
) {
  const rosterPerson = period?.people.find(row => row.id === person.id) ?? person
  const schedule = { month, rules: period?.rules ?? defaultRules, calendar: period?.calendar ?? {}, people: [rosterPerson] }
  return leaveRowsForMonth(schedule, request).reduce((total, row) => total + Math.round(row.hours * 60), 0)
}

// 按锁定快照中的员工范围比较请假，返回需要同步的申请 ID。
export function changedLockedLeaveRequests(period: Period, requests: LeaveRequest[]): Set<string> {
  if (!period.locked || !period.snapshot) return new Set()
  const included = new Set(period.snapshot.summary.map(row => row.id))
  const relevant = requests.filter(request => included.has(request.employeeId) &&
    request.from.slice(0, 7) <= period.month && request.to.slice(0, 7) >= period.month)
  const previous = new Map((period.approvedLeaves ?? []).filter(row => included.has(row.person))
    .map(row => [row.id, JSON.stringify(row)]))
  const current = new Map(approvedLeaveRows(period, relevant).map(row => [row.id, JSON.stringify(row)]))
  const changed = new Set<string>()
  for (const id of new Set([...previous.keys(), ...current.keys()])) {
    if (previous.get(id) !== current.get(id)) changed.add(id.slice(0, id.lastIndexOf(':')))
  }
  return changed
}
