import { classify, separator } from '../../shared/payroll'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import ExcelJS from 'exceljs'
import type { Contact, Employee, SalaryItem } from '../../shared/types'
import { HEADER_RULES, type HeaderField } from '../../shared/columns'

/** 除表头 <b> 标记外，这些关键字也自动加粗 */
const BOLD_KEYWORDS = /合计|实发|应发|总计/
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function fmtDate(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function fmtNumber(n: number) {
  if (Number.isInteger(n)) return n.toLocaleString('en-US')
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return fmtDate(v)
  if (typeof v === 'object') {
    const o = v as Record<string, any>
    if (o.result !== undefined && o.result !== null) return cellText(o.result)
    if (o.error || o.formula || o.sharedFormula) throw new Error('表格存在公式错误或缺少计算结果，请重新计算并保存后导入')
    if (typeof o.text === 'string') return o.text.trim()
    if (Array.isArray(o.richText)) return o.richText.map((r: any) => r?.text ?? '').join('').trim()
    return ''
  }
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : fmtNumber(v)
  if (typeof v === 'boolean') return v ? '是' : '否'
  return String(v).trim()
}

function resolveColumn(headers: string[], wanted: string, fallbackIdx: number, warnings: string[]) {
  const exact = headers.findIndex((h) => h === wanted)
  if (exact >= 0) return exact
  if (wanted) {
    const like = headers.findIndex((h) => h.includes(wanted))
    if (like >= 0) {
      warnings.push(`未找到名为「${wanted}」的列，已使用「${headers[like]}」`)
      return like
    }
  }
  warnings.push(`未找到「${wanted}」列，默认使用第 ${fallbackIdx + 1} 列「${headers[fallbackIdx] ?? '空'}」，请确认后重新导入`)
  return fallbackIdx
}

/** 只找不猜：找到返回下标，找不到返回 -1 */
function findColumn(headers: string[], wanted: string) {
  if (!wanted) return -1
  const exact = headers.findIndex((h) => h === wanted)
  if (exact >= 0) return exact
  return headers.findIndex((h) => h.includes(wanted))
}

/**
 * 给表头分配字段列：先精确匹配，再包含匹配；一列只归一个字段。
 * 这样「员工编号」只当工号，「姓名」不会被工号列抢走。
 * @param fields 只关心这些字段（不传 = 全部），已分配的列不会再分给别的字段。
 */
export function assignHeaderColumns(
  headers: string[],
  fields?: HeaderField[],
): Partial<Record<HeaderField, number>> {
  const rules = fields?.length ? HEADER_RULES.filter((r) => fields.includes(r.field)) : HEADER_RULES
  const lower = headers.map((h) => h.trim().toLowerCase())
  const taken = new Set<number>()
  const out: Partial<Record<HeaderField, number>> = {}

  for (const rule of rules) {
    const i = lower.findIndex(
      (h, idx) => !taken.has(idx) && !!h && rule.names.some((n) => h === n.toLowerCase()),
    )
    if (i >= 0) {
      out[rule.field] = i
      taken.add(i)
    }
  }

  for (const rule of rules) {
    if (out[rule.field] !== undefined) continue
    const i = lower.findIndex((h, idx) => {
      if (taken.has(idx) || !h) return false
      return rule.names.some((n) => {
        const k = n.toLowerCase()
        return k.length >= 2 && (h.includes(k) || k.includes(h))
      })
    })
    if (i >= 0) {
      out[rule.field] = i
      taken.add(i)
    }
  }
  return out
}

export interface ParseOptions {
  /** 自动识别（默认）：按表头关键字找姓名/工号/邮箱列 */
  auto?: boolean
  nameColumn?: string
  emailColumn?: string
  empNoColumn?: string
}

export interface ParseResult {
  employees: Employee[]
  headers: string[]
  sheetCount: number
  warnings: string[]
  /** 实际用到的列名；表格里没有时为空 */
  usedEmailColumn: string
  usedNameColumn: string
  usedEmpNoColumn: string
}

export async function parseWorkbook(
  buffer: Buffer,
  ext: string,
  opts: ParseOptions = {},
): Promise<ParseResult> {
  const wb = new ExcelJS.Workbook()
  if (ext === 'csv') {
    let text = buffer.toString('utf-8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    await wb.csv.read(Readable.from(text) as any, { map: (value: string) => value })
  } else {
    await wb.xlsx.load(buffer as any)
  }

  const employees: Employee[] = []
  const warnings: string[] = []
  const headerSet = new Set<string>()
  let sheetCount = 0
  let usedEmailColumn = ''
  let usedNameColumn = ''
  let usedEmpNoColumn = ''
  const auto = opts.auto !== false

  for (const ws of wb.worksheets) {
    const rows: string[][] = []
    for (let i = 1; i <= ws.rowCount; i++) {
      const row = ws.getRow(i)
      const vals: string[] = []
      for (let j = 1; j <= ws.columnCount; j++) vals.push(cellText(row.getCell(j).value))
      rows.push(vals)
    }
    const headerIdx = rows.findIndex((r) => r.some((c) => c !== ''))
    if (headerIdx < 0) continue
    sheetCount++

    const rawHeaders = rows[headerIdx]
    const headers = rawHeaders.map((h) => h.replace(/<[^>]+>/g, '').trim())
    headers.forEach((h) => h && headerSet.add(h))

    // 自动识别：按表头关键字找；找不到邮箱列就完全用通讯录（不能猜第 2 列，否则会把姓名当邮箱）
    let nIdx = -1
    let eIdx = -1
    let noIdx = -1
    if (auto) {
      // 与通讯录共用同一套表头规则：先精确、再包含，一列只归一个字段
      const col = assignHeaderColumns(headers, ['name', 'empNo', 'email'])
      nIdx = col.name ?? -1
      noIdx = col.empNo ?? -1
      eIdx = col.email ?? -1
      // 设置里的列名作为兜底
      if (nIdx < 0) nIdx = findColumn(headers, opts.nameColumn ?? '')
      if (noIdx < 0) noIdx = findColumn(headers, opts.empNoColumn ?? '')
      if (eIdx < 0) eIdx = findColumn(headers, opts.emailColumn ?? '')
      if (nIdx < 0) throw Error('工资表缺少姓名列，请检查表头')
    } else {
      nIdx = resolveColumn(headers, opts.nameColumn ?? '姓名', 0, warnings)
      noIdx = findColumn(headers, opts.empNoColumn ?? '')
      eIdx = findColumn(headers, opts.emailColumn ?? '')
    }
    if (nIdx >= 0 && !usedNameColumn) usedNameColumn = headers[nIdx] ?? ''
    if (eIdx >= 0 && !usedEmailColumn) usedEmailColumn = headers[eIdx]
    if (noIdx >= 0 && !usedEmpNoColumn) usedEmpNoColumn = headers[noIdx]

    const columns = headers.flatMap((key, i) =>
      !key || i === nIdx || i === eIdx || i === noIdx ? [] :
        [{ key, value: separator.test(key) ? '' : '0', bold: false }])
    const hasIncomeColumns = [...classify(columns).fields.values()].includes('income')
    for (const r of rows.slice(headerIdx + 1)) {
      if (r.every((c) => c === '')) continue
      const name = (r[nIdx] ?? '').trim()
      const email = eIdx >= 0 ? (r[eIdx] ?? '').trim() : ''
      const items: SalaryItem[] = []
      headers.forEach((h, i) => {
        if (i === nIdx || i === eIdx || !h) return
        const bold = /^<b>/i.test((rawHeaders[i] ?? '').trim()) || BOLD_KEYWORDS.test(h)
        const value = (r[i] ?? '').trim()
        if (!value && !bold && !separator.test(h)) return
        items.push({ key: h, value, bold })
      })
      employees.push({
        id: crypto.randomUUID(),
        sheet: ws.name,
        name,
        email,
        valid: EMAIL_RE.test(email),
        items,
        hasIncomeColumns,
        sheetEmail: email,
        empNo: noIdx >= 0 ? (r[noIdx] ?? '').trim() : '',
      })
    }
  }

  if (!employees.length) warnings.push('没有解析到任何人员数据，请检查表头行是否正确')

  const dup = new Map<string, number>()
  employees
    .filter((e) => e.email) // 工资表不含邮箱列时不应报“重复邮箱”
    .forEach((e) => dup.set(e.email.toLowerCase(), (dup.get(e.email.toLowerCase()) ?? 0) + 1))
  const dups = [...dup.entries()].filter(([, c]) => c > 1)
  if (dups.length) warnings.push(`存在 ${dups.length} 个重复邮箱，请确认是否为多人共用邮箱`)

  return {
    employees,
    headers: [...headerSet],
    sheetCount,
    warnings: [...new Set(warnings)],
    usedEmailColumn,
    usedNameColumn,
    usedEmpNoColumn,
  }
}

export interface ContactRow {
  name: string
  email: string
  empNo: string
  department: string
  note: string
  /** 表里没写「在职」列时为 undefined，表示不改这个字段 */
  active?: boolean
  /** 表里其它列（如入职日期、岗位）原样带过来，导出时不丢 */
  extra: Record<string, string>
}

/** 解析通讯录表格：需要「姓名」「邮箱」列，工号/部门列可选 */
export async function parseContacts(buffer: Buffer, ext: string): Promise<{
  rows: ContactRow[]
  headers: string[]
  /** 原始表头顺序（用于展示与导出时保持列顺序一致） */
  columns: string[]
  warnings: string[]
}> {
  const wb = new ExcelJS.Workbook()
  if (ext === 'csv') {
    let text = buffer.toString('utf-8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    await wb.csv.read(Readable.from(text) as any, { map: (value: string) => value })
  } else {
    await wb.xlsx.load(buffer as any)
  }

  const rows: ContactRow[] = []
  const warnings: string[] = []
  const headerSet = new Set<string>()
  const columns: string[] = []

  for (const ws of wb.worksheets) {
    const grid: string[][] = []
    for (let i = 1; i <= ws.rowCount; i++) {
      const row = ws.getRow(i)
      const vals: string[] = []
      for (let j = 1; j <= ws.columnCount; j++) vals.push(cellText(row.getCell(j).value))
      grid.push(vals)
    }
    const headerIdx = grid.findIndex((r) => r.some((c) => c !== ''))
    if (headerIdx < 0) continue
    const headers = grid[headerIdx].map((h) => h.trim())
    headers.forEach((h) => h && headerSet.add(h))
    // 记录表头顺序：展示与导出都按这个顺序，和你在 Excel 里看到的一致
    if (!columns.length) headers.forEach((h) => h && !columns.includes(h) && columns.push(h))

    // 表头 → 字段（精确优先、一列只归一个字段，避免「员工编号」被当成姓名列）
    const col = assignHeaderColumns(headers)
    const nIdx = col.name ?? -1
    const eIdx = col.email ?? -1
    if (nIdx < 0 || eIdx < 0) {
      warnings.push(`工作表[${ws.name}]缺少姓名或邮箱列，已跳过`)
      continue
    }
    const noIdx = col.empNo ?? -1
    const dIdx = col.department ?? -1
    const noteIdx = col.note ?? -1
    const activeIdx = col.active ?? -1
    const used = new Set([nIdx, eIdx, noIdx, dIdx, noteIdx, activeIdx].filter((i) => i >= 0))

    for (const r of grid.slice(headerIdx + 1)) {
      const name = (r[nIdx] ?? '').trim()
      const email = (r[eIdx] ?? '').trim()
      if (!name && !email) continue
      const extra: Record<string, string> = {}
      headers.forEach((h, i) => {
        if (!h || used.has(i)) return
        const v = (r[i] ?? '').trim()
        if (v) extra[h] = v
      })
      const activeRaw = activeIdx >= 0 ? (r[activeIdx] ?? '').trim() : ''
      rows.push({
        name,
        email,
        empNo: noIdx >= 0 ? (r[noIdx] ?? '').trim() : '',
        department: dIdx >= 0 ? (r[dIdx] ?? '').trim() : '',
        note: noteIdx >= 0 ? (r[noteIdx] ?? '').trim() : '',
        active: activeIdx >= 0 ? !/^(否|停用|离职|false|0|n|no)$/i.test(activeRaw) : undefined,
        extra,
      })
    }
  }

  if (!rows.length) warnings.push('通讯录中没有解析到任何员工')
  return { rows, headers: [...headerSet], columns, warnings }
}




