import { leaveTypes } from './leave'
import type { Daily, LeaveRecord } from './attendance'

export type LeavePayRule = {
  type: typeof leaveTypes[number]
  mode: 'paid' | 'unpaid' | 'ratio'
  percent: number
  affectsFullAttendance: boolean
}
/** 请假计薪规则为公司统一配置，所有月份沿用 */
export type LeavePayPolicy = { revision: string; rules: LeavePayRule[] }

export function validateLeavePayRules(input: unknown): LeavePayRule[] {
  if (!Array.isArray(input) || input.length !== leaveTypes.length) throw Error('请为每个假别设置计薪规则')
  return leaveTypes.map(type => {
    const matches = input.filter(rule => rule?.type === type)
    if (matches.length !== 1) throw Error(type + '须有且仅有一条计薪规则')
    const rule = matches[0]
    if (typeof rule.affectsFullAttendance !== 'boolean') throw Error('请选择' + type + '是否影响全勤奖')
    if (rule.mode !== 'paid' && rule.mode !== 'unpaid' && rule.mode !== 'ratio') throw Error('请选择' + type + '的计薪方式')
    const percent = rule.mode === 'paid' ? 100 : rule.mode === 'unpaid' ? 0 : rule.percent
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100 ||
      Math.abs(percent * 100 - Math.round(percent * 100)) > 1e-6)
      throw Error(type + '计薪比例须在 0 到 100% 之间，最多两位小数')
    return { type, mode: rule.mode, percent, affectsFullAttendance: rule.affectsFullAttendance }
  })
}

export type LeavePay = {
  minutes: number
  unpaidMinutes: number
  addedPayDays: number
  addedFullAttendanceDays: number
  records: { type: string; minutes: number; percent: number }[]
  fullAttendanceBlocked: boolean
}

export type PayrollLeaveDetail = {
  date: string
  type: string
  time: string
  minutes: number
  percent?: number
}

export function payrollLeaveDetails(leaves: LeaveRecord[], policy?: LeavePayPolicy): PayrollLeaveDetail[] {
  const clock = (minute: number) => String(Math.floor(minute / 60)).padStart(2, '0') +
    ':' + String(minute % 60).padStart(2, '0')
  return leaves.map(leave => ({
    date: leave.date,
    type: leave.type,
    time: leave.timeRange ? leave.timeRange.map(clock).join('–')
      : leave.halves?.am && leave.halves.pm ? '全天'
      : leave.halves?.am ? '上午' : leave.halves?.pm ? '下午' : '',
    minutes: Math.round(leave.hours * 60),
    percent: policy?.rules.find(rule => rule.type === leave.type)?.percent,
  })).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
}

export function leaveDurationText(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return [hours && hours + ' 小时', rest && rest + ' 分钟'].filter(Boolean).join(' ') || '0 分钟'
}

export function leavePayText(percent?: number) {
  if (percent === undefined) return ''
  return percent === 100 ? '带薪' : percent === 0 ? '无薪' : `按 ${percent}% 计薪`
}

/** 按假别输出简短汇总，如「年假:8h、事假:1.5h」 */
export function leaveSummaryText(records: { type: string; minutes: number }[]) {
  return records
    .map(r => `${r.type}:${Math.round(r.minutes / 60 * 100) / 100}h`)
    .join('、')
}

export function summarizeLeavePay(
  leaves: LeaveRecord[], daily: Daily[], legacyCount: number, policy: LeavePayPolicy, standardMinutes: number,
): LeavePay | undefined {
  const rules = new Map<string, LeavePayRule>(policy.rules.map(rule => [rule.type, rule]))
  const records = new Map<string, LeavePay['records'][number]>()
  const days = new Map<string, { approved: number; fullAttendanceEligible: number }>()
  let fullAttendanceBlocked = legacyCount > leaves.length
  for (const leave of leaves) {
    const rule = rules.get(leave.type)
    if (!rule) {
      fullAttendanceBlocked = true
      continue
    }
    const minutes = Math.round(leave.hours * 60)
    if (minutes <= 0) continue
    const record = records.get(leave.type) ?? { type:leave.type, minutes:0, percent:rule.percent }
    record.minutes += minutes
    records.set(leave.type, record)
    const day = days.get(leave.date) ?? { approved:0, fullAttendanceEligible:0 }
    day.approved += minutes
    if (rule.affectsFullAttendance) fullAttendanceBlocked = true
    else day.fullAttendanceEligible += minutes
    days.set(leave.date, day)
  }
  if (!records.size) return
  const values = [...records.values()]
  let addedPayDays = 0
  let addedFullAttendanceDays = 0
  for (const day of daily) {
    const approved = days.get(day.date)
    if (!day.work || day.worked > 0 || !approved) continue
    addedPayDays += Math.min(1, approved.approved / standardMinutes)
    if (approved.fullAttendanceEligible >= standardMinutes) addedFullAttendanceDays++
  }
  return {
    minutes: values.reduce((total, row) => total + row.minutes, 0),
    unpaidMinutes: values.reduce((total, row) => total + row.minutes * (100 - row.percent) / 100, 0),
    addedPayDays,
    addedFullAttendanceDays,
    records: values,
    fullAttendanceBlocked,
  }
}
