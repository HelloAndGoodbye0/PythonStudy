import { leaveDurationText, leavePayText, leaveSummaryText, type LeavePay, type LeavePayPolicy, type PayrollLeaveDetail } from './leavePay'
import type { SalaryItem } from './types'
import type { PenaltyRules } from './attendancePenalty'
import { calculateAttendancePenalties } from './attendancePenalty'

export type SalaryMethod = 'fixed' | 'days' | 'hours' | 'daily' | 'hourly'

export type DeductionMode = 'fixed' | 'baseRate'

export interface SalaryDeduction {
  contribution?:{base?:number;rate?:number;personal:boolean;fixed?:boolean}
  key: string
  /** 计算方式：fixed 固定金额；baseRate 个人基数 × 个人比例（缺省按 fixed 兼容旧档案） */
  mode?: DeductionMode
  /** fixed 时为固定金额（分）；baseRate 时为 0，算薪时按个人基数 × 比例计算 */
  amountCents: number
  personalBaseCents?: number
  /** baseRate 时的个人缴纳比例（%），例如 8 表示 8% */
  rate?: number
}

/** 计算单个扣款项的实际金额（分）；旧档案没有 mode 时按固定金额处理 */
export function personalBase(value: unknown) {
  const cents = toCents(String(value ?? ''))
  if (cents <= 0 || !Number.isSafeInteger(cents * 10000)) throw Error('个人基数须为有效正金额')
  return cents
}

export function deductionAmountCents(item: SalaryDeduction) {
  if (item.mode === 'baseRate') {
    const bp = Math.round((Number(item.rate) || 0) * 100)
    const base = item.personalBaseCents
    if (!base || base <= 0 || !Number.isSafeInteger(base * 10000)) throw Error(item.key+' 缺少有效个人基数，请编辑薪资档案')
    if(!Number.isInteger(bp)||bp<=0||bp>10000)throw Error(item.key+' 比例无效')
    return Math.round((base * bp) / 10000)
  }
  return item.amountCents > 0 ? item.amountCents : 0
}

/** 自定义固定薪资项目（金额为正） */
export interface SalaryIncomeItem {
  absenceBase?: boolean
  key: string
  amountCents: number
  rate?: number
  method?: SalaryMethod
}

/** 员工薪资档案：按员工和生效月份维护档案，历次修改保存在历史记录中 */
export interface SalaryProfile {
  savedBy?: string
 insurance?:import('./insurance').Rule[]
  employeeId: string
  empNo: string
  name: string
  department: string
  effectiveFrom: string
  method: SalaryMethod
  baseCents: number
  /** 仅用于读取旧档案和旧工资快照 */
  positionCents?: number
  allowanceCents?: number
  fullAttendanceCents: number
  /** 自定义固定薪资项目，与固定扣款一样按名称 + 金额保存 */
  incomes: SalaryIncomeItem[]
  deductions: SalaryDeduction[]
  note: string
  updatedAt: string
}

// 读取时转换，历史档案与已锁定工资快照不回写。
export function normalizeProfile(profile: SalaryProfile): SalaryProfile {
  const {positionCents, allowanceCents, ...rest}=profile
  if(positionCents===undefined && allowanceCents===undefined)return profile
  const migrated: SalaryIncomeItem[]=[]
  for(const [key,amountCents] of [['岗位工资',positionCents],['津贴',allowanceCents]] as const){
    if(!amountCents)continue
    if(profile.incomes?.some(i=>i.key===key))throw Error(key+'与旧档案字段重复，请核对')
    migrated.push({key,amountCents,absenceBase:true})
  }
  return {...rest,incomes:[...migrated,...(profile.incomes??[])]}
}

export interface AttendanceSlice {
  expected: number
  present: number
  worked: number
  absent: number
  late: number
  lateCount: number
  early: number
  earlyCount: number
  missedCount: number
  makeupCount: number
  lateEvents: number[]
  leaveCount: number
  leavePay?: LeavePay
  leaveDetails?: PayrollLeaveDetail[]
  pending: number
  policyAbsent?: number
  /** 旷工半天但当天仍有出勤的分钟数，按天/按日薪折算时单独扣款 */
  policyAbsentPartial?: number
}

export interface PayrollAdjustment {
  employeeId: string
  key: string
  amountCents: number
  reason: string
}

export interface PayrollRow {
  employeeId: string
  empNo: string
  name: string
  department: string
  profile: SalaryProfile
  attendance: AttendanceSlice
  adjustments: PayrollAdjustment[]
  items: SalaryItem[]
  gross: string
  deduction: string
  net: string
}

export interface AdjustmentEvent extends PayrollAdjustment {
  beforeCents: number
  at: string
  actor: string
  name: string
}
export interface PayrollRun {
  makers?: string[]
  reviewer?: string
  recipients?: Record<string,string>
  canLock?: boolean
  emailChanges?: { name:string; empNo:string; before:string; after:string }[]

 insurancePolicy?:import('./insurance').Policy
  penaltyRules?: PenaltyRules
  leavePayPolicy?: LeavePayPolicy
  adjustmentsLog?: AdjustmentEvent[]
  excluded?: string[]
  blocked?: string
  id: string
  month: string
  version: number
  status: 'draft' | 'locked'
  source: { month: string; version: number; locked: string; contentHash?: string }
  standardMinutes: number
  rows: PayrollRow[]
  createdAt: string
  updatedAt: string
  lockedAt?: string
}

export function profileFor(profiles: SalaryProfile[], employeeId: string, month = '9999-12') {
  return profiles
    .filter((p) => p.employeeId === employeeId && p.effectiveFrom <= month)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
}

export const METHODS: Record<SalaryMethod, string> = {
  fixed: '固定月薪（缺勤单独扣款）',
  days: '按到岗天数折算',
  daily: '日薪 × 到岗天数',
  hourly: '时薪 × 正常工时',
  hours: '按出勤工时折算',
}

/** 元（字符串或数字）转整数分，只接受最多两位小数 */
export function toCents(value: unknown): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw Error('金额必须是有效数字')
    const n = Math.round((value + Number.EPSILON) * 100)
    if (!Number.isSafeInteger(n)) throw Error('金额超出范围')
    return n
  }
  const raw = String(value ?? '')
    .trim()
    .replace(/,/g, '')
    .replace(/^[¥￥]/, '')
  if (!/^-?\d+(\.\d{1,2})?$/.test(raw)) throw Error('金额格式无效，请填写最多两位小数')
  const negative = raw.startsWith('-')
  const [whole, decimal = ''] = raw.replace('-', '').split('.')
  const n = Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
  if (!Number.isSafeInteger(n)) throw Error('金额超出范围')
  return negative ? -n : n
}

export const money = (cents: number) => (cents < 0 ? '-' : '') + (Math.abs(cents) / 100).toFixed(2)

export interface CalculatedRow {
  items: SalaryItem[]
  grossCents: number
  deductionCents: number
  netCents: number
}

/**
 * 按整数分逐项计算工资条。考勤折算只作用于薪资项目本身，
 * 固定月薪的缺勤扣款单独列出，避免重复扣减。
 */
export function calculateRow(input: {
  profile: SalaryProfile
  attendance: AttendanceSlice
  adjustments: PayrollAdjustment[]
  standardMinutes: number
  penaltyRules?: PenaltyRules
}): CalculatedRow {
  const { attendance, adjustments, standardMinutes, penaltyRules } = input
  const profile = normalizeProfile(input.profile)
  if (!Number.isFinite(standardMinutes) || standardMinutes <= 0)
    throw Error('出勤班次的日标准工时无效，请先核对考勤设置')

  if (!Number.isInteger(attendance.expected) || attendance.expected <= 0)
    throw Error('应出勤为零或无效，请核对在岗区间和工作日历')
  if (
    attendance.pending ||
    attendance.present < 0 ||
    attendance.present > attendance.expected ||
    attendance.worked < 0 ||
    attendance.absent < 0 ||
    attendance.worked + attendance.absent > attendance.expected * Math.max(standardMinutes, 480)
  )
    throw Error('考勤存在待核对或超出班次的数据')
  const leavePay = attendance.leavePay
  const monthMinutes = attendance.expected * standardMinutes
  const unpaidMinutes = leavePay?.unpaidMinutes ?? 0
  const grossPresent = Math.min(attendance.expected, attendance.present + (leavePay?.addedPayDays ?? 0))
  const grossWorked = leavePay ? Math.min(monthMinutes, attendance.worked + leavePay.minutes) : attendance.worked
  const paidPresent = Math.max(0, grossPresent - unpaidMinutes / standardMinutes)
  const paidWorked = Math.max(0, grossWorked - unpaidMinutes)
  const factor = (cents: number, method = profile.method, paid = false) => {
    if (method === 'fixed' || method === 'daily' || method === 'hourly') return cents
    if (method === 'days') return Math.round(cents * (paid ? paidPresent : grossPresent) / attendance.expected)
    return Math.round(cents * (paid ? paidWorked : grossWorked) / monthMinutes)
  }
  const base = (paid = false) => {
    if (profile.method === 'daily') return Math.round(profile.baseCents * (paid ? paidPresent : grossPresent))
    if (profile.method === 'hourly') return Math.round(profile.baseCents * (paid ? paidWorked : grossWorked) / 60)
    if (profile.method === 'fixed' && paid)
      return profile.baseCents - Math.round(profile.baseCents * unpaidMinutes / monthMinutes)
    return factor(profile.baseCents, profile.method, paid)
  }
  const earnedBase = base()
  const paidBase = base(true)
  let leaveDeduction = earnedBase - paidBase
  const income: { key: string; cents: number }[] = [
    { key: '基本工资', cents: earnedBase },
  ]
  const attended =
    (attendance.present ?? 0) + (leavePay?.addedFullAttendanceDays ?? 0) === attendance.expected &&
    (attendance.absent ?? 0) === 0 &&
    (attendance.late ?? 0) === 0 &&
    (attendance.lateCount ?? 0) === 0 &&
    (attendance.earlyCount ?? 0) === 0 &&
    (attendance.missedCount ?? 0) === 0 &&
    (attendance.makeupCount ?? 0) === 0 &&
    !(leavePay?.fullAttendanceBlocked ?? ((attendance.leaveCount ?? 0) > 0)) &&
    (attendance.pending ?? 0) === 0
  if (profile.fullAttendanceCents > 0)
    income.push({ key: '全勤奖', cents: attended ? profile.fullAttendanceCents : 0 })
  for (const item of profile.incomes ?? []) {
    if (item.rate) {
      const rate = Math.round(item.rate * 100) / 10000
      const gross = Math.round(earnedBase * rate)
      income.push({ key: item.key, cents: gross })
      leaveDeduction += gross - Math.round(paidBase * rate)
      continue
    }
    if (!item.key || !item.amountCents) continue
    const gross = factor(item.amountCents, item.method)
    income.push({ key: item.key, cents: gross })
    if (profile.method === 'fixed' && item.absenceBase && !item.method)
      leaveDeduction += Math.round(item.amountCents * unpaidMinutes / monthMinutes)
    else leaveDeduction += gross - factor(item.amountCents, item.method, true)
  }

  const deduction: { key: string; cents: number; note?: string }[] = (profile.deductions ?? [])
    .map((d) => ({
      key: d.key,
      cents: deductionAmountCents(d),
    }))
    .filter((d) => d.key && d.cents > 0)

  if (leavePay && leaveDeduction > 0) {
    deduction.push({
      key: '请假扣款',
      cents: leaveDeduction,
      note: leavePay.records.filter(record => record.percent < 100)
        .map(record => record.type + ' ' + record.minutes + ' 分钟，按 ' + record.percent + '% 计薪').join('；'),
    })
  }

  const policyAbsent = Math.max(0, attendance.policyAbsent ?? 0)
  const confirmedAbsent = Math.max(0, attendance.absent - policyAbsent)
  if (profile.method === 'fixed' && attendance.expected && confirmedAbsent > 0) {
    const total = attendance.expected * standardMinutes
    const base = (profile.incomes??[]).reduce((sum,i)=>sum+(i.absenceBase&&!i.method&&!i.rate?i.amountCents:0),profile.baseCents)
    deduction.push({
      key: '缺勤扣薪',
      cents: Math.min(base, Math.round((base * confirmedAbsent) / total)),
      note: `已确认缺勤 ${confirmedAbsent} 分钟`,
    })
  }

  const rateMinutes = profile.method === 'hourly' ? 60
    : profile.method === 'daily' ? 480 : attendance.expected * 480
  // 按工时/时薪折算已从实到工时中扣掉全部旷工分钟，按天/日薪折算只扣掉全天旷工的天数；
  // 仅把未被折算覆盖的旷工分钟交给「旷工扣款」，避免同一时段重复扣减。
  const uncoveredPolicyAbsent =
    profile.method === 'fixed' ? policyAbsent
      : profile.method === 'days' || profile.method === 'daily' ? Math.max(0, attendance.policyAbsentPartial ?? 0)
        : 0
  for (const penalty of calculateAttendancePenalties(
    { ...attendance, absent: uncoveredPolicyAbsent, absenceRate: { cents: profile.baseCents, minutes: rateMinutes } },
    penaltyRules,
  )) {
    deduction.push({ key: penalty.key, cents: penalty.cents, note: penalty.note })
  }

  for (const a of adjustments || []) {
    if (!a.key || !a.amountCents) continue
    if (a.amountCents > 0) income.push({ key: a.key, cents: a.amountCents })
    else deduction.push({ key: a.key, cents: -a.amountCents })
  }

  const grossCents = income.reduce((n, i) => n + i.cents, 0)
  const deductionCents = deduction.reduce((n, i) => n + i.cents, 0)
  const netCents = grossCents - deductionCents
  if (!Number.isSafeInteger(grossCents) || !Number.isSafeInteger(deductionCents) || netCents < 0)
    throw Error('工资金额计算异常，请核对薪资档案与调整项')

  const items: SalaryItem[] = [
    { key: '工号', value: profile.empNo, bold: false },
    { key: '姓名', value: profile.name, bold: false },
    { key: '部门', value: profile.department, bold: false },
    ...income.map((i) => ({ key: i.key, value: money(i.cents), bold: false })),
    { key: '应发合计', value: money(grossCents), bold: true },
    { key: '减', value: '', bold: false },
    ...deduction.map((i) => ({ key: i.key, value: money(i.cents), bold: false, note: i.note })),
    { key: '扣款合计', value: money(deductionCents), bold: true },
    { key: '实发总计', value: money(netCents), bold: true },
    {
      key: '备注',
      value: [
        `出勤：应 ${attendance.expected} 天 / 实 ${attendance.present} 天；迟到 ${attendance.lateCount ?? 0} 次 / 共 ${attendance.late ?? 0} 分钟；缺勤 ${attendance.absent ?? 0} 分钟`,
        ...(attendance.leaveDetails?.length ? [
          '请假详情',
          ...attendance.leaveDetails.map(leave => [
            leave.date, leave.time, leave.type, leaveDurationText(leave.minutes), leavePayText(leave.percent),
          ].filter(Boolean).join(' · ')),
        ] : attendance.leavePay?.records.length ? [
          `请假：${leaveSummaryText(attendance.leavePay.records)}`,
        ] : []),
      ].join('\n'),
      bold: false,
    },
  ]
  return { items, grossCents, deductionCents, netCents }
}

export function splitItems(row: PayrollRow) {
  const items = row.items
  const grossAt = items.findIndex((i) => i.key === '应发合计')
  const deductAt = items.findIndex((i) => i.key === '减')
  const deductEnd = items.findIndex((i) => i.key === '扣款合计')
  const skip = new Set(['工号', '姓名', '部门'])
  const income = (grossAt > 0 ? items.slice(0, grossAt) : items).filter((i) => !skip.has(i.key))
  const deduction = deductAt >= 0 && deductEnd > deductAt ? items.slice(deductAt + 1, deductEnd) : []
  return { income, deduction }
}
