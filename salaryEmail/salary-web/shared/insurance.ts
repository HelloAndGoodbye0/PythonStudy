import type { SalaryDeduction, SalaryProfile } from './salary'
export const insuranceKeys = ['养老保险', '医疗保险', '失业保险']
export type Rule = { key: string; base?: number; rate?: number; skip?: boolean }
export type Policy = { month: string; rules: Rule[]; revision: string }
export function policyFor(list: Policy[], month: string) {
  return list.filter((p) => p.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0]
}
export function validateRules(rows: Rule[], personal = false) {
  if (!Array.isArray(rows) || rows.length > insuranceKeys.length) throw Error('社保配置格式无效')
  const seen = new Set()
  return rows.map((r) => {
    if (!r || !insuranceKeys.includes(r.key) || seen.has(r.key)) throw Error('险种无效或重复')
    seen.add(r.key)
    if (personal && r.skip === true) return { key: r.key, skip: true }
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
