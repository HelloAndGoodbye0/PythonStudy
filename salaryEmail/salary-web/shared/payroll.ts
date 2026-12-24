import type { SalaryItem } from './types'

const deductionKeys = new Set([
  '养老保险', '医疗保险', '失业保险', '住房公积金', '个人所得税', '请假扣款', '其他扣款',
  '社保', '医保', '失业', '公积金', '个税', '已预支工资', '补扣工资', '缺勤扣款', '缺勤扣薪', '迟到扣款', '迟到次数附加扣款', '早退扣款', '缺卡扣款', '旷工扣款', '事假扣款', '病假扣款',
])
const grossKeys = /^(应发合计|应发总计|应发工资|应发金额|应发)$/
const netKeys = /^(实发总计|实发工资|实发合计|实发金额|实发)$/

export const separator = /^(减|扣款|扣减项|扣款明细)$/
const identity = /^(工号|员工编号|部门|所属部门|部门名称|所在部门|岗位|职位|员工工号|员工号|人员编号|身份证号|入职日期|序号|职位名称|职务|姓名|员工姓名|员工ID|工资月份|月份|所属月份|发放月份|人员类别|银行卡号|开户行|公司|公司名称|在职状态|状态)$/
const notes = /^(备注|说明|附言|其他说明)$/
const nonAmount = /天数|小时|时长|次数|出勤天|考勤天|工时|日期|单价|比例|基数|税率|编号|说明|备注|数量|^考勤$|出勤率|请假天|工作日/
export function validDeductionName(key:string){
 return !identity.test(key)&&!notes.test(key)&&!grossKeys.test(key)&&!netKeys.test(key)&&!separator.test(key)&&
 !nonAmount.test(key)&&!/小计|合计|总计|^(基本工资|岗位工资|津贴|全勤奖|绩效奖金|加班补贴|考勤扣款|迟到扣款|迟到次数附加扣款|早退扣款|缺卡扣款|旷工扣款)$/.test(key)
}
const adjustmentReserved = /小计|合计|总计|^(基本工资|全勤奖|请假扣款|缺勤扣薪|迟到扣款|迟到次数附加扣款|早退扣款|缺卡扣款|旷工扣款)$/
export function validAdjustmentName(input: string) {
  const key = input.trim()
  return key.length > 0 && key.length <= 30 && !identity.test(key) && !notes.test(key) &&
    !grossKeys.test(key) && !netKeys.test(key) && !separator.test(key) && !adjustmentReserved.test(key)
}
export const adjustmentNameError = '请使用独立的调整项名称，不能使用工资条系统字段'

type Kind = 'income' | 'deduction' | 'summary' | 'info' | 'note' | 'other' | 'separator'

// 按每张工作表的原始顺序识别，再应用显示设置。旧表没有分隔列时沿用已知扣款名。
export function classify(items: SalaryItem[]) {
  const gross = items.findIndex(i => grossKeys.test(i.key))
  const net = items.findIndex(i => netKeys.test(i.key))
  const markers = items.filter(i => separator.test(i.key) && !i.value)
  const split = markers.length ? items.indexOf(markers[0]) : -1
  const structured = gross >= 0 && gross < split && split < net && markers.length === 1
  const fields = new Map<SalaryItem, Kind>()
  let error: string | undefined
  if (markers.length && !structured)
    error = '请检查表头，应发合计、减、实发总计需按顺序各出现一次'
  items.forEach((item, index) => {
    const key = item.key
    let kind: Kind = 'other'
    if (identity.test(key)) kind = 'info'
    else if (notes.test(key)) kind = 'note'
    else if (grossKeys.test(key) || netKeys.test(key) || key === '扣款合计') kind = 'summary'
    else if (separator.test(key) && !item.value) kind = 'separator'
    else if (key === '减' && item.value) error = '「减」是分隔列，请留空并将扣款填入右侧明细'
    else if (deductionKeys.has(key)) kind = 'deduction'
    else if (!nonAmount.test(key) && item.value) {
      if (structured && index > split && index < net) {
        if (/小计|合计|总计/.test(key)) error = '无法确定「' + key + '」是否重复汇总，请核对扣款列'
        else kind = 'deduction'
      } else if (index < gross || /^(基本工资|岗位工资|绩效奖金|全勤奖|加班补贴)$/.test(key)) kind = 'income'
    }
    fields.set(item, kind)
  })
  return { fields, structured, error }
}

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

export function payroll(items: SalaryItem[], hasIncomeColumns = false): { total?: string; error?: string } {
  const gross = items.filter(i => grossKeys.test(i.key))
  const net = items.filter(i => netKeys.test(i.key))
  const totals = items.filter(i => i.key === '扣款合计')
  const { fields, error } = classify(items)
  if (error) return { error }
  const details = items.filter(i => fields.get(i) === 'deduction')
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
  // 使用完整原始明细，不能依赖 Excel 的合计公式或邮件的隐藏字段设置。
  const income = items.filter(i => fields.get(i) === 'income')
  if (income.length || hasIncomeColumns) {
    const seen = new Set<string>()
    let earned = 0
    for (const item of income) {
      if (seen.has(item.key)) return { total, error: '收入金额列「' + item.key + '」重复，请核对表头' }
      seen.add(item.key)
      if (/小计|合计|总计/.test(item.key))
        return { total, error: '收入金额中含有「' + item.key + '」，请移除重复汇总列后重新导入' }
      const amount = cents(item.value)
      if (!Number.isSafeInteger(amount))
        return { total, error: '收入项目「' + item.key + '」金额无效，请检查数字和小数位' }
      earned += amount
      if (!Number.isSafeInteger(earned)) return { total, error: '收入金额超出范围' }
    }
    if (earned !== before)
      return { total, error: '收入金额不一致，收入明细合计 ' + money(earned) + '，表中应发合计 ' + money(before) +
        '，差额 ' + money(Math.abs(earned - before)) + '。请检查应发公式是否漏算或重复计算收入项目，修正并保存后重新导入' }
  }
  const expected = before - deduction
  if (expected !== after)
    return { total, error: '金额不一致，应发 ' + money(before) + ' − 扣款 ' + total + ' = ' + money(expected) +
      '，表中实发 ' + money(after) + '，差额 ' + money(Math.abs(expected - after)) + '，请核对扣款明细及实发总计' }
  return { total }
}
