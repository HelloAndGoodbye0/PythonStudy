import { leaveTypes } from './leave'
import type { Daily, LeaveRecord } from './attendance'

export type LeavePayRule = {
  type: typeof leaveTypes[number]
  mode: 'paid' | 'unpaid' | 'ratio'
  percent: number
  affectsFullAttendance: boolean
}
export type LeavePayPolicy = { month: string; revision: string; rules: LeavePayRule[] }

export function leavePayPolicyFor(policies: LeavePayPolicy[], month: string) {
  return policies.filter(policy => policy.month <= month).sort((a,b) => b.month.localeCompare(a.month))[0]
}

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
