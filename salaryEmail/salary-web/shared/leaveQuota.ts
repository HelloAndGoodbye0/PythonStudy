import { approvedLeaveRows, type LeaveRequest } from './leave'
import type { Period, Shift } from './attendance'
import type { Contact } from './types'

/** 司龄区间左闭右开：[minYears, maxYears)，maxYears 为 null 表示不限上限 */
export type LeaveQuotaTier = { minYears: number; maxYears: number | null; days: number }
export type LeaveQuotaAdjustment = { employeeId: string; year: string; days: number }
/** 年假额度为公司统一配置，按自然年 1–12 月计算，次年 1 月重置 */
export type LeaveQuotaConfig = {
  revision: string
  hoursPerDay: number
  tiers: LeaveQuotaTier[]
  adjustments: LeaveQuotaAdjustment[]
}

export function defaultLeaveQuotaConfig(revision: string): LeaveQuotaConfig {
  return {
    revision,
    hoursPerDay: 8,
    tiers: [
      { minYears: 1, maxYears: 5, days: 5 },
      { minYears: 5, maxYears: 10, days: 10 },
      { minYears: 10, maxYears: null, days: 15 },
    ],
    adjustments: [],
  }
}

export function validateLeaveQuotaConfig(input: any, revision: string): LeaveQuotaConfig {
  const hoursPerDay = Number(input?.hoursPerDay)
  if (!Number.isFinite(hoursPerDay) || hoursPerDay < 1 || hoursPerDay > 24)
    throw Error('每天折算小时数须在 1 到 24 之间')
  if (!Array.isArray(input?.tiers) || input.tiers.length < 1 || input.tiers.length > 10)
    throw Error('请配置 1 到 10 档年假标准')
  const tiers = input.tiers.map((t: any) => {
    const minYears = Number(t?.minYears)
    const maxYears = t?.maxYears === null || t?.maxYears === '' || t?.maxYears === undefined
      ? null : Number(t.maxYears)
    const days = Number(t?.days)
    if (!Number.isInteger(minYears) || minYears < 1 || minYears > 50) throw Error('司龄下限须为 1 到 50 的整数年')
    if (maxYears !== null && (!Number.isInteger(maxYears) || maxYears <= minYears || maxYears > 60))
      throw Error('司龄上限须大于下限且不超过 60 年')
    if (!Number.isFinite(days) || days < 0 || days > 60 || Math.abs(days * 100 - Math.round(days * 100)) > 1e-6)
      throw Error('年假天数须在 0 到 60 天之间，最多两位小数')
    return { minYears, maxYears, days }
  }).sort((a: LeaveQuotaTier, b: LeaveQuotaTier) => a.minYears - b.minYears)
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].minYears !== tiers[i - 1].maxYears) throw Error('司龄区间须连续且不能重叠')
  }
  const adjustments: LeaveQuotaAdjustment[] = Array.isArray(input?.adjustments)
    ? input.adjustments.map((a: any) => {
      const employeeId = String(a?.employeeId ?? '')
      const year = String(a?.year ?? '')
      const days = Number(a?.days)
      if (!employeeId || !/^20\d\d$/.test(year) || !Number.isFinite(days) || days < -60 || days > 60)
        throw Error('年度额度调整格式不正确')
      return { employeeId, year, days }
    }) : []
  return { revision, hoursPerDay, tiers, adjustments }
}

function anniversaryDate(hireDate: string, year: number) {
  const month = Number(hireDate.slice(5, 7))
  const day = Number(hireDate.slice(8, 10))
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(day, maxDay)).padStart(2, '0')}`
}

export function fullYearsAsOf(hireDate: string, onDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hireDate) || !/^\d{4}-\d{2}-\d{2}$/.test(onDate)) return 0
  let years = Number(onDate.slice(0, 4)) - Number(hireDate.slice(0, 4))
  if (onDate < anniversaryDate(hireDate, Number(onDate.slice(0, 4)))) years--
  return Math.max(0, years)
}

export function tierDays(years: number, tiers: LeaveQuotaTier[]) {
  return tiers.find(t => years >= t.minYears && (t.maxYears === null || years < t.maxYears))?.days ?? 0
}

/** 自然年额度：1 月 1 日司龄定档；当年才满一年按剩余月数/12 折算；次年 1 月重置 */
export function quotaDaysFor(
  year: string, employeeId: string, hireDate: string | undefined, config: LeaveQuotaConfig,
) {
  if (!hireDate || !/^\d{4}-\d{2}-\d{2}$/.test(hireDate) || hireDate > `${year}-12-31`) return 0
  const jan1 = `${year}-01-01`
  const yearsOnJan1 = hireDate <= jan1 ? fullYearsAsOf(hireDate, jan1) : 0
  let days = 0
  if (yearsOnJan1 >= 1) {
    days = tierDays(yearsOnJan1, config.tiers)
  } else {
    const anniversary = anniversaryDate(hireDate, Math.max(Number(hireDate.slice(0, 4)) + 1, Number(year)))
    if (anniversary >= jan1 && anniversary <= `${year}-12-31`) {
      const remainingMonths = 12 - Number(anniversary.slice(5, 7)) + 1
      days = Math.round(tierDays(1, config.tiers) * remainingMonths / 12 * 100) / 100
    }
  }
  const adjustment = config.adjustments.find(a => a.employeeId === employeeId && a.year === year)?.days ?? 0
  return Math.max(0, Math.round((days + adjustment) * 100) / 100)
}

export function quotaMinutesFor(
  year: string, employeeId: string, hireDate: string | undefined, config: LeaveQuotaConfig,
) {
  return Math.round(quotaDaysFor(year, employeeId, hireDate, config) * config.hoursPerDay * 60)
}

/** 已批准与待审批（含撤销待审批）的年假均占用额度，按请假当月的班次与日历折算分钟 */
export function annualLeaveUsedMinutes(
  requests: LeaveRequest[], employeeId: string, year: string,
  periodOf: (month: string) => Period | undefined, defaultRules: Shift, contacts: Contact[],
  extra: LeaveRequest[] = [],
) {
  const active = [...requests, ...extra]
    .filter(r => r.employeeId === employeeId && r.type === '年假' &&
      ['pending', 'approved', 'cancel_pending'].includes(r.status) &&
      r.from.slice(0, 4) <= year && r.to.slice(0, 4) >= year)
    .map(r => r.status === 'pending' ? { ...r, status: 'approved' as const } : r)
  if (!active.length) return 0
  const first = active.reduce((min, r) => r.from < min ? r.from : min, active[0].from).slice(0, 7)
  const last = active.reduce((max, r) => r.to > max ? r.to : max, active[0].to).slice(0, 7)
  let used = 0
  for (let m = 1; m <= 12; m++) {
    const month = `${year}-${String(m).padStart(2, '0')}`
    if (month < first || month > last) continue
    const p = periodOf(month)
    const context: Period = {
      month, people: contacts, rules: p?.rules ?? defaultRules, calendar: p?.calendar ?? {},
      punches: [], leaves: [], resolutions: [], events: [], version: 0,
    }
    used += approvedLeaveRows(context, active).reduce((sum, row) => sum + row.hours * 60, 0)
  }
  return Math.round(used)
}
