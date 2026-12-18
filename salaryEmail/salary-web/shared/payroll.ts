import type { SalaryItem } from './types'

const deductionKeys = new Set([
  '养老保险', '医疗保险', '失业保险', '住房公积金', '个人所得税', '请假扣款', '其他扣款',
  '社保', '医保', '失业', '公积金', '个税', '已预支工资', '补扣工资', '缺勤扣款', '事假扣款', '病假扣款',
])
export function isDeduction(key: string) {
  return deductionKeys.has(key)
}
const grossKeys = /^(应发合计|应发总计|应发工资|应发金额|应发)$/
const netKeys = /^(实发总计|实发工资|实发合计|实发金额|实发)$/

// 按分计算，拒绝格式错误的金额，避免把空白合计或错误值当作零。
function cents(value: string): number {
  const match = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2})0*)?$/.exec(
    value.trim().replace(/^[¥￥]\s*/, ''),
  )
  if (!match) return NaN
  const amount = Number(match[1] + match[2].replace(/,/g, '') + (match[3] || '').padEnd(2, '0'))
  return Number.isSafeInteger(amount) ? amount : NaN
}
const money = (n: number) => (n / 100).toFixed(2)

export function payroll(items: SalaryItem[]): { total?: string; error?: string } {
  const gross = items.filter(i => grossKeys.test(i.key))
  const net = items.filter(i => netKeys.test(i.key))
  const totals = items.filter(i => i.key === '扣款合计')
  const details = items.filter(i => isDeduction(i.key))
  // 仅提供实发工资的旧表没有可供核对的分项。
  if (!gross.length && !totals.length && !details.length) return {}
  if (gross.length > 1 || net.length > 1 || totals.length > 1 ||
      new Set(details.map(i => i.key)).size !== details.length)
    return { error: '金额列重复，请核对表头' }

  let sum = 0
  for (const item of details) {
    const amount = cents(item.value)
    if (!Number.isSafeInteger(amount)) return { error: item.key + '金额无效，请检查数字和小数位' }
    sum += amount
  }
  const declared = totals.length ? cents(totals[0].value) : undefined
  if (declared !== undefined && !Number.isSafeInteger(declared))
    return { error: '扣款合计金额无效' }
  if (declared !== undefined && details.length && declared !== sum)
    return { error: '扣款金额不一致，明细合计 ' + money(sum) + '，表中合计 ' + money(declared) + '，差额 ' + money(Math.abs(sum - declared)) }
  const deduction = declared ?? sum
  if (!Number.isSafeInteger(deduction)) return { error: '扣款金额超出范围' }
  const total = money(deduction)
  if (!gross.length || !net.length) return { total, error: '金额核对缺少' + (!gross.length ? '应发合计' : '实发总计') + '，请补齐后重新导入' }
  const before = cents(gross[0].value)
  const after = cents(net[0].value)
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after))
    return { total, error: '应发或实发金额无效，请检查数字和小数位' }
  const expected = before - deduction
  if (expected !== after)
    return { total, error: '金额不一致，应发 ' + money(before) + ' − 扣款 ' + total + ' = ' + money(expected) +
      '，表中实发 ' + money(after) + '，差额 ' + money(Math.abs(expected - after)) + '，请核对扣款明细及实发总计' }
  return { total }
}
