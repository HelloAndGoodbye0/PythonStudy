import { validDeductionName } from './payroll'
import type { SalaryDeduction, SalaryProfile } from './salary'
export const insuranceKeys = ['养老保险', '医疗保险', '失业保险']
export type Rule = { key: string; amount?: number; base?: number; rate?: number; skip?: boolean }
export type Policy = { savedBy?: string; month: string; rules: Rule[]; revision: string }
export function policyFor(list: Policy[], month: string) {
  return list.filter((p) => p.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0]
}
export function validateRules(rows: Rule[], personal = false) {
  if (!Array.isArray(rows) || rows.length > 100) throw Error('统一扣款配置格式无效或超过 100 项')
  const seen = new Set()
  return rows.map((r) => {
    if (
      !r ||
      typeof r.key !== 'string' ||
      !r.key.trim() ||
      r.key.trim() !== r.key ||
      r.key.length > 30 ||
      !validDeductionName(r.key)
    )
      throw Error('请填写有效的扣款项目名称，不能使用工资字段或合计名称')
    if (seen.has(r.key)) throw Error('扣款项目重复：' + r.key)
    seen.add(r.key)
    if (personal && r.skip === true) return { key: r.key, skip: true }
    if (r.amount !== undefined) {
      if (
        insuranceKeys.includes(r.key) ||
        r.base !== undefined ||
        r.rate !== undefined ||
        !Number.isFinite(r.amount) ||
        r.amount <= 0 ||
        r.amount > 100000000 ||
        Number(r.amount.toFixed(2)) !== r.amount
      )
        throw Error(r.key + '固定金额无效，须为正数且最多两位小数')
      return { key: r.key, amount: r.amount }
    }
    if (!personal || r.base !== undefined) {
      if (
        !Number.isFinite(r.base) ||
        r.base! <= 0 ||
        r.base! > 100000000 ||
        Number(r.base!.toFixed(2)) !== r.base
      )
        throw Error(r.key + '基数须为正数，最多两位小数')
    }
    if (!personal || r.rate !== undefined) {
      if (!Number.isFinite(r.rate) || r.rate! <= 0 || r.rate! > 100 || Number(r.rate!.toFixed(2)) !== r.rate)
        throw Error(r.key + '比例须大于 0 且不超过 100%，最多两位小数')
    }
    if (personal && r.rate === undefined && r.base === undefined) throw Error('请填写个人基数或比例')
    return { key: r.key, base: r.base, rate: r.rate }
  })
}
export function insuranceAmount(base: number, rate: number) {
  return Math.round((Math.round(base * 100) * Math.round(rate * 100)) / 10000)
}
export function applyPolicy(profile: SalaryProfile, policy?: Policy): SalaryDeduction[] {
  const rules = policy?.rules ?? []
  const items = profile.deductions.filter((d) => !rules.some((r) => r.key === d.key))
  for (const r of rules) {
    const custom = profile.insurance?.find((v) => v.key === r.key)
    if (custom?.skip) continue
    if (custom && (custom.amount !== undefined) !== (r.amount !== undefined))
      throw Error(profile.name + ' 的' + r.key + '计算方式已变更，请重新核对个人设置')
    if (r.amount !== undefined) {
      items.push({
        key: r.key,
        mode: 'fixed',
        amountCents: Math.round((custom?.amount ?? r.amount) * 100),
        contribution: { personal: !!custom, fixed: true },
      })
      continue
    }
    const base = custom?.base ?? r.base!,
      rate = custom?.rate ?? r.rate!
    items.push({
      key: r.key,
      mode: 'fixed',
      amountCents: insuranceAmount(base, rate),
      contribution: { base, rate, personal: !!custom },
    })
  }
  return items
}
