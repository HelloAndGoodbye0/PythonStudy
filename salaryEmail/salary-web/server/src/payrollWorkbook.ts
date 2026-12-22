import ExcelJS from 'exceljs'
import { splitItems, toCents, type PayrollRun, type PayrollRow } from '../../shared/salary'

function amounts(items: PayrollRow['items'], total: string) {
  const values = new Map<string, number>()
  let sum = 0
  for (const item of items) {
    const cents = toCents(item.value)
    values.set(item.key, (values.get(item.key) ?? 0) + cents)
    sum += cents
  }
  if (sum !== toCents(total)) throw Error('工资条项目与合计不符，请核对后再导出')
  return values
}

export async function payrollWorkbook(run: PayrollRun, rows: PayrollRow[]) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('工资明细', {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 3, showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:3' },
  })
  const data = rows.map(row => {
    const { income, deduction } = splitItems(row)
    if (toCents(row.gross) - toCents(row.deduction) !== toCents(row.net))
      throw Error('工资条实发金额不符，请核对后再导出')
    return { row, income: amounts(income, row.gross), deduction: amounts(deduction, row.deduction) }
  })
  const keys = (group: 'income' | 'deduction') => [...new Set(data.flatMap(d => [...d[group].keys()]))]
  const incomes = keys('income')
  const deductions = keys('deduction')
  const headers = ['工号', '姓名', '部门', ...incomes, '应发合计', ...deductions, '扣款合计', '实发总计']
  const gross = 4 + incomes.length
  const end = headers.length
  if (end > 16384) throw Error('工资项目过多，超出 Excel 列数限制')
  const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
  const band = (line: number, start: number, stop: number, label: string, color: string) => {
    if (stop > start) sheet.mergeCells(line, start, line, stop)
    const cell = sheet.getCell(line, start)
    cell.value = label
    cell.fill = fill(color)
    cell.font = { name: '微软雅黑', size: line === 1 ? 14 : 11, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  }
  const state = run.status === 'locked' ? '已锁定' : '草稿'
  band(1, 1, end, run.month + ' 工资明细   ·   V' + run.version + '   ·   ' + state +
    '   ·   ' + rows.length + ' 人（元）' + (run.blocked ? '   ·   ' + run.blocked : ''), 'FF19374A')
  band(2, 1, 3, '员工信息', 'FF496477')
  band(2, 4, gross, '收入', 'FF147568')
  band(2, gross + 1, end - 1, '扣款', 'FF995D36')
  band(2, end, end, '实发', 'FF235984')
  sheet.getRow(1).height = 36
  sheet.getRow(2).height = 24
  const head = sheet.getRow(3)
  head.values = headers
  head.height = 32
  head.eachCell((cell, col) => {
    sheet.getColumn(col).width = Math.max(col === 3 ? 21 : 16, Math.min(36, headers[col - 1].length * 2 + 4))
    cell.fill = fill('FFEAF1F5')
    cell.font = { bold: true, color: { argb: 'FF213D52' } }
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
  })
  const totals = Array<number>(end - 3).fill(0)
  function append(identity: string[], cents: number[], summary = false) {
    const line = sheet.addRow([...identity, ...cents.map(v => v / 100)])
    line.height = 24
    line.eachCell((cell, col) => {
      const bold = summary || [gross, end - 1, end].includes(col)
      cell.font = { bold, color: { argb: col === end ? 'FF145785' : 'FF253F51' } }
      cell.fill = fill(summary ? 'FFDCEDE9' : col === end ? 'FFEAF4FC' : line.number % 2 ? 'FFF5F8FA' : 'FFFFFFFF')
      cell.alignment = { vertical: 'middle', horizontal: col <= 3 ? 'left' : 'right', indent: 1 }
      cell.numFmt = col <= 3 ? '@' : '#,##0.00;[Red]-#,##0.00;0.00'
    })
  }
  for (const { row, income, deduction } of data) {
    const cents = [...incomes.map(k => income.get(k) ?? 0), toCents(row.gross),
      ...deductions.map(k => deduction.get(k) ?? 0), toCents(row.deduction), toCents(row.net)]
    cents.forEach((value, i) => { totals[i] += value })
    append([row.empNo, row.name, row.department], cents)
  }
  sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: rows.length + 3, column: end } }
  if (rows.length > 1) append(['全员合计', '', ''], totals, true)
  return book.xlsx.writeBuffer()
}
