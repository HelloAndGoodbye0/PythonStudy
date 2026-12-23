import ExcelJS from 'exceljs'
import { Readable } from 'node:stream'
import {
  dates,
  employed,
  minutes,
  type Period,
  type Preview,
  type Punch,
  type Analysis,
} from '../../shared/attendance'

const aliases: Record<string, string[]> = {
  punchType: ['打卡类型', '打卡方式'],
  device: ['设备编号', '设备号'],
  note: ['备注'],
  empNo: ['工号', '员工编号', '人员编号', '员工工号', '考勤号码', '员工号', '编号'],
  name: ['姓名', '人员姓名', '员工姓名'],
  stamp: ['打卡时间', '考勤时间', '签到时间', '打卡日期时间', '日期时间', '时间'],
  date: ['日期', '考勤日期', '打卡日期', '工作日期'],
  start: ['上班', '上班打卡', '上班时间', '签到', '上班打卡时间'],
  end: ['下班', '下班打卡', '下班时间', '签退', '下班打卡时间'],
}
function text(value: ExcelJS.CellValue): string {
  if (value == null) return ''
  if (value instanceof Date) {
    const iso = value.toISOString()
    return value.getUTCFullYear() < 1901 ? iso.slice(11, 19) : iso.slice(0, 19).replace('T', ' ')
  }
  if (typeof value === 'object') {
    if ('result' in value) return text(value.result as ExcelJS.CellValue)
    if ('richText' in value)
      return value.richText
        .map((v) => v.text)
        .join('')
        .trim()
    if ('text' in value) return value.text.trim()
    return '#格式错误'
  }
  return String(value).trim()
}
export function clock(raw: string) {
  const m = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(raw.trim())
  if (!m) return ''
  const t = m[1].padStart(2, '0') + ':' + m[2]
  if (!Number.isFinite(minutes(t)) || Number(m[3] || 0) > 59) return ''
  return t + ':' + (m[3] || '00')
}
function dateOf(raw: string, month: string) {
  const m = /^(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?$/.exec(raw)
  return m ? [m[1] || month.slice(0, 4), m[2].padStart(2, '0'), m[3].padStart(2, '0')].join('-') : ''
}
export const punchKey = (v: Punch) => [v.person, v.date, v.time].join('|')
export async function readAttendance(
  p: Period,
  file: Express.Multer.File,
  body: Record<string, string>,
  saved?: Record<string, string>,
) {
  const wb = new ExcelJS.Workbook()
  if (/\.csv$/i.test(file.originalname)) {
    await wb.csv.read(Readable.from(file.buffer.toString('utf8').replace(/^\uFEFF/, '')), {
      map: (v: string) => v,
    })
  } else await wb.xlsx.load(file.buffer as any)
  const sheets = wb.worksheets.map((s) => s.name)
  const sheet = wb.worksheets.find((s) => s.name === body.sheet) || wb.worksheets[0]
  if (!sheet || sheet.rowCount > 100001 || sheet.columnCount > 256)
    throw Error('工作表为空或超过 10 万行、256 列')
  const line = Number(body.line || 1)
  if (!Number.isInteger(line) || line < 1 || line > sheet.rowCount) throw Error('请检查表头行号')
  const headers = Array.from({ length: sheet.columnCount }, (_, i) =>
    text(sheet.getRow(line).getCell(i + 1).value),
  )
  const options = JSON.parse(body.mapping || '{}')
  const mapping: Record<string, number> = {}
  for (const [key, names] of Object.entries(aliases)) {
    const remembered = saved?.[key] ? headers.indexOf(saved[key]) : -1
    const idx = options[key] ?? (remembered >= 0 ? remembered : headers.findIndex((h) => names.includes(h)))
    if (!Number.isInteger(idx) || idx < -1 || idx >= headers.length)
      throw Error('列映射已变化，请重新选择文件')
    mapping[key] = idx
  }
  const dayCols = headers.map((h) => (/^([1-9]|[012]\d|3[01])日?$/.test(h) ? parseInt(h, 10) : 0))
  const format =
    body.format && body.format !== 'auto'
      ? body.format
      : mapping.stamp >= 0
        ? 'flow'
        : mapping.start >= 0 || mapping.end >= 0
          ? 'pair'
          : 'wide'
  const errors: string[] = [],
    sample: Preview['sample'] = [],
    added: Punch[] = []
  const seen = new Set<string>()
  const matched = new Set<string>()
  const people = new Map(p.people.map((c) => [c.empNo, c]))
  const days = dates(p.month)
  let duplicates = 0
  const required =
    format === 'wide' ? ['empNo'] : format === 'pair' ? ['empNo', 'date', 'start', 'end'] : ['empNo', 'stamp']
  if (
    !['wide', 'flow', 'pair'].includes(format) ||
    required.some((k) => mapping[k] < 0) ||
    (format === 'wide' && !dayCols.some(Boolean))
  )
    errors.push('请核对文件格式和必需列。横向表请使用 1日、2日…作为列名。')
  if (people.size !== p.people.length || people.has(''))
    errors.push('员工工号重复或缺失，请先修正员工档案并同步')
  const selected = [
    ...required,
    'name',
    'device',
    'punchType',
    'note',
    ...(format === 'flow' ? ['date'] : []),
  ]
    .map((k) => mapping[k])
    .filter((i) => i >= 0)
  if (format === 'wide' && new Set(dayCols.filter(Boolean)).size !== dayCols.filter(Boolean).length)
    errors.push('横表的日期列重复')
  if (new Set(selected).size !== selected.length) errors.push('同一列不能匹配多个字段')
  // 先扫描整张表的日期，不能只看错误列表的前 30 行。
  let suggestedMonth: string | undefined
  if (!errors.length && format !== 'wide') {
    const months = new Set<string>()
    sheet.eachRow((row, n) => {
      if (n <= line || months.size > 1) return
      const stamp = format === 'flow' ? text(row.getCell(mapping.stamp + 1).value) : ''
      const raw = /[T\s]/.test(stamp)
        ? stamp
        : mapping.date >= 0
          ? text(row.getCell(mapping.date + 1).value)
          : ''
      const date = dateOf(raw.split(/[T\s]/)[0], p.month)
      if (/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) months.add(date.slice(0, 7))
    })
    if (months.size === 1 && !months.has(p.month)) {
      suggestedMonth = [...months][0]
      errors.push('文件中的打卡月份为 ' + suggestedMonth + '，当前选择的是 ' + p.month + '。')
    }
  }
  if (!errors.length)
    sheet.eachRow((row, n) => {
      if (n <= line || errors.length >= 30) return
      const get = (key: string) => (mapping[key] < 0 ? '' : text(row.getCell(mapping[key] + 1).value))
      const no = get('empNo'),
        person = people.get(no)
      const bad = (message: string) => {
        if (errors.length < 30) errors.push('第 ' + n + ' 行 · ' + message)
      }
      if (!person || !no || (get('name') && get('name') !== person.name))
        return bad('工号或姓名未匹配，请核对员工档案和当月名单')
      matched.add(person.id)
      function add(date: string, t: string) {
        const parts = t.trim().split(/[T\s]+/)
        if (parts.length > 2 || (parts.length === 2 && dateOf(parts[0], p.month) !== date))
          return bad('打卡日期与记录日期不一致，跨日班次请单独核对')
        const time = clock(parts.at(-1)!)
        if (date && !date.startsWith(p.month + '-'))
          return bad('打卡日期 ' + date + ' 不属于 ' + p.month + '，跨月数据请按月拆分')
        if (!person || !days.includes(date) || !time || !employed(person, date))
          return bad('日期或时间无效，或超出所选月份、在岗区间')
        const v: Punch = {
          date,
          time,
          person: person.id,
          source: '文件导入 · ' + sheet.name + ' 第 ' + n + ' 行',
          device: get('device'),
          punchType: get('punchType'),
          note: get('note'),
        }
        if (seen.has(punchKey(v))) {
          duplicates++
          return
        }
        seen.add(punchKey(v))
        added.push(v)
        if (sample.length < 8) sample.push({ ...v, name: person.name })
      }
      if (format === 'wide') {
        dayCols.forEach((day, i) => {
          if (!day) return
          const raw = text(row.getCell(i + 1).value)
          if (!raw || raw === '休息' || raw === '休') return
          for (const t of raw.split(/[\s,，;；、]+/)) add(p.month + '-' + String(day).padStart(2, '0'), t)
        })
      } else if (format === 'pair') {
        const date = dateOf(get('date').split(/[ T]/)[0], p.month)
        const first = clock(get('start').split(/[ T]/).at(-1)!)
        const last = clock(get('end').split(/[ T]/).at(-1)!)
        if (first && last && first > last) return bad('下班早于上班，跨日班次请单独核对')
        for (const k of ['start', 'end']) if (get(k)) add(date, get(k))
        if (!get('start') && !get('end') && !days.includes(date)) bad('日期无效')
      } else {
        const parts = get('stamp').split(/[T\s]+/)
        const date = dateOf(parts.length === 2 ? parts[0] : get('date').split(/[ T]/)[0], p.month)
        if (parts.length > 2) bad('打卡时间格式无效')
        else add(date, parts.at(-1)!)
      }
    })
  const preview: Preview = {
    suggestedMonth,
    sheets,
    sheet: sheet.name,
    headers,
    format,
    mapping,
    errors,
    duplicates,
    sample,
    matched: matched.size,
    added: added.length,
  }
  const remember = Object.fromEntries(
    Object.entries(mapping)
      .filter(([, idx]) => idx >= 0)
      .map(([k, i]) => [k, headers[i]]),
  )
  return { preview, added, remember, importedIds: [...matched] }
}

export async function workbook(p: Period, a: Analysis, template: boolean) {
  const wb = new ExcelJS.Workbook()
  function table(title: string, labels: string[], data: (string | number)[][]) {
    const sheet = wb.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] })
    sheet.columns = labels.map((header, i) => ({ header, width: i === 2 ? 25 : 19 }))
    sheet.addRows(data)
    sheet.getRow(1).height = 24
    sheet.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF087663' } }
    })
    sheet.getColumn(1).numFmt = '@'
    return sheet
  }
  const cols = ['工号', '姓名', '打卡时间', '部门', '打卡类型', '设备编号', '备注']
  if (template) {
    table('打卡流水', cols, []).getColumn(3).numFmt = 'yyyy-mm-dd hh:mm:ss'
    table(
      '填写说明',
      ['项目', '要求', '示例'],
      [
        ['打卡时间', '每次一行，24小时制', p.month + '-01 08:55:00'],
        ['工号', '保留前导零', '001'],
        ['姓名', '可选，填写后校验', '示例员工'],
      ],
    )
  } else {
    const byId = new Map(p.people.map((c) => [c.id, c]))
    const who = (id: string) => [byId.get(id)!.empNo, byId.get(id)!.name]
    table(
      p.month + (p.locked ? '已锁定' : '草稿'),
      [
        '工号',
        '姓名',
        '部门',
        '应出勤天',
        '到岗天',
        '折算天',
        '正常工时(分)',
        '迟到次数',
        '迟到分钟',
        '早退次数',
        '早退分钟',
        '确认缺勤(分)',
        '待核对天数',
      ],
      a.summary.map((s) => [
        s.empNo,
        s.name,
        s.department,
        s.expected,
        s.present,
        s.days,
        s.worked,
        s.lateCount,
        s.late,
        s.earlyCount,
        s.early,
        s.absent,
        s.pending,
      ]),
    )
    table(
      '每日考勤',
      ['工号', '姓名', '日期', '打卡', '状态', '工时分钟', '迟到分钟', '早退分钟'],
      a.daily.map((d) => [...who(d.person), d.date, d.times.join(' '), d.status, d.worked, d.late, d.early]),
    )
    table(
      '打卡流水',
      [...cols, '来源', '作废状态'],
      p.punches.map((v) => [
        ...who(v.person),
        v.date + ' ' + v.time,
        byId.get(v.person)!.department,
        v.punchType || '',
        v.device || '',
        v.note || '',
        v.source,
        v.voidReason ? '已作废' : '',
      ]),
    )
    table(
      '异常核对',
      ['工号', '姓名', '日期', '处理', '出勤分钟', '迟到分钟', '早退分钟', '缺勤分钟'],
      p.resolutions.map((r) => [
        ...who(r.person), r.date, r.kind, r.worked ?? '', r.late ?? '', r.early ?? '', r.absent ?? '',
      ]),
    )
  }
  return wb.xlsx.writeBuffer()
}
