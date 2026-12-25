// 在独立数据目录使用本地 API 验证 2026 年 11 月工资。运行方式见生成的核对表。
// node --import tsx scripts/november-payroll.mjs [--serve]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import nodemailer from 'nodemailer'
import { leaveTypes } from '../shared/leave.ts'

const month = '2026-11'
const output = resolve('../示例数据', month + '-模拟核薪')
const sandbox = mkdtempSync(join(tmpdir(), 'salary-nov-'))
// 演示环境默认固定端口和密码，便于重复打开；可用 PORT / WEB_PASSWORD 覆盖
const port = process.env.PORT || '4180'
const password = process.env.WEB_PASSWORD || 'demo-2026-11'
const serve = process.argv.includes('--serve')
Object.assign(process.env, {
  SALARY_DATA_DIR: sandbox,
  HOST: '127.0.0.1',
  PORT: port,
  WEB_PASSWORD: password,
  SMTP_USER: '',
  SMTP_PASS: '',
  APP_ENV: 'production',
})
writeFileSync(join(sandbox, 'db.json'), JSON.stringify({ contacts: [], employees: [], logs: [] }))
nodemailer.createTransport = () => {
  throw Error('模拟环境禁止发送邮件')
}
const { DATA_DIR } = await import('../server/src/config.ts')
assert.equal(DATA_DIR, sandbox)
if (existsSync(join(sandbox, 'salary.sqlite'))) throw Error('请使用全新的模拟库')
const { server } = await import('../server/src/index.ts')
try {
  if (!server.listening) await once(server, 'listening')
} catch (e) {
  if (e?.code === 'EADDRINUSE')
    throw Error('端口 ' + port + ' 已被占用，请关闭上一次启动的模拟系统，或用 PORT=其他端口 重新运行')
  throw e
}
const origin = 'http://127.0.0.1:' + server.address().port
async function login(username) {
  let cookie = ''
  async function request(endpoint, data) {
    const form = data instanceof FormData
    const response = await fetch(origin + '/api/' + endpoint, {
      method: data === undefined ? 'GET' : 'POST',
      headers: form ? { cookie } : { cookie, 'Content-Type': 'application/json' },
      body: form ? data : JSON.stringify(data),
    })
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    const result = await response.json()
    if (!response.ok) throw Error(username + ' ' + endpoint + ' ' + result.error)
    return result
  }
  assert.equal((await request('auth/login', { username, password })).ok, true, username)
  return Object.assign(request, {
    async download(path) {
      const response = await fetch(origin + '/api/' + path, { headers: { cookie } })
      assert.equal(response.status, 200, path)
      return Buffer.from(await response.arrayBuffer())
    },
  })
}

const departments = [
  '研发部',
  '产品部',
  '销售部',
  '客服部',
  '市场部',
  '商务部',
  '财务部',
  '人事部',
  '运维部',
  '行政部',
]
const names =
  '林知远 陈思雨 周文博 许静 宋佳宁 刘晨 杨可 何立新 秦玥 胡景明 徐子涵 孙悦然 赵启航 吴佳琪 林安 郑婉清 张雨辰 段明宇 蒋璐 叶青 郭卓 梁若曦 田宇 杜小雪 曹博文 姚禾 谢嘉诚 罗欣然 沈晓峰 于佳 宋翊 刘宁 吴松 张妍 穆欣 季明 焦远 陈婉 李瑶 高宁'.split(
    ' ',
  )
const methods = { fixed: '固定月薪', days: '月薪按天', hours: '月薪按工时', daily: '日薪', hourly: '时薪' }
const standard = { fixed: 8400, days: 10080, hours: 7560, daily: 320, hourly: 60 }
const percent = { 年假: 100, 事假: 0, 病假: 80, 调休: 100, 婚假: 100, 其他: 50 }
assert.deepEqual(leaveTypes, Object.keys(percent))
const day = (n) => month + '-' + String(n).padStart(2, '0')
const leave = (type, d, startTime, endTime, last = d, action = 'approve') => ({
  type,
  from: typeof d === 'string' ? d : day(d),
  to: day(last),
  startTime,
  endTime,
  action,
})
const full = (type, d, last = d) => leave(type, d, '09:00', '18:00', last)
// 独立输入场景预期值：请假有效分钟、无薪等价分钟、核定缺勤和异常均按样本手工给定。
const scenarios = [
  ['整月正常', 'fixed', [], 0, 0, {}],
  ['全天年假', 'days', [full('年假', 2)], 480, 0, { 2: null }],
  ['上午事假', 'fixed', [leave('事假', 3, '09:00', '12:00')], 180, 180, { 3: ['13:00', '18:00'] }],
  ['下午事假', 'hours', [leave('事假', 4, '13:00', '18:00')], 300, 300, { 4: ['09:00', '12:00'] }],
  ['全天病假', 'daily', [full('病假', 5)], 480, 96, { 5: null }],
  ['其他假 90 分钟', 'hourly', [leave('其他', 6, '09:00', '10:30')], 90, 45, { 6: ['10:30', '18:00'] }],
  ['周末加班换调休', 'fixed', [full('调休', 9)], 480, 0, { 9: null }, { overtime: true }],
  ['婚假三天', 'days', [full('婚假', 10, 12)], 1440, 0, { 10: null, 11: null, 12: null }],
  [
    '同日年假和事假',
    'hours',
    [leave('年假', 13, '09:00', '10:00'), leave('事假', 13, '15:00', '18:00')],
    240,
    180,
    { 13: ['10:00', '15:00'] },
  ],
  ['病假跨午休', 'hourly', [leave('病假', 16, '11:00', '14:30')], 150, 30, {}],
  ['全天半薪其他假', 'days', [full('其他', 17)], 480, 240, { 17: null }],
  [
    '事假跨周末',
    'fixed',
    [leave('事假', 6, '16:00', '11:00', 9)],
    240,
    240,
    { 6: ['09:00', '16:00'], 9: ['11:00', '18:00'] },
  ],
  ['日薪下事假 1 小时', 'daily', [leave('事假', 18, '09:00', '10:00')], 60, 60, { 18: ['10:00', '18:00'] }],
  [
    '上午事假与下午迟到',
    'hourly',
    [leave('事假', 19, '09:00', '12:00')],
    180,
    180,
    { 19: ['13:15', '18:00'] },
    { late: 15 },
  ],
  ['年假提前离岗', 'hours', [leave('年假', 20, '17:00', '18:00')], 60, 0, { 20: ['09:00', '17:00'] }],
  [
    '年假加病假',
    'fixed',
    [full('年假', 23), leave('病假', 24, '09:00', '11:00')],
    600,
    24,
    { 23: null, 24: ['11:00', '18:00'] },
  ],
  ['事假被驳回', 'fixed', [leave('事假', 25, '09:00', '11:00', 25, 'reject')], 0, 0, {}],
  ['请假审批前撤回', 'daily', [leave('其他', 26, '13:00', '15:00', 26, 'withdraw')], 0, 0, {}],
  ['审批后同意撤销', 'hours', [leave('病假', 27, '09:00', '11:00', 27, 'cancel')], 0, 0, {}],
  ['迟到 25 分钟', 'fixed', [], 0, 0, { 2: ['09:25', '18:00'] }, { late: 25 }],
  ['迟到 35 分钟判半天旷工', 'days', [], 0, 0, { 3: ['09:35', '18:00'] }, { policy: 240 }],
  ['下班缺卡后补签', 'fixed', [], 0, 0, { 4: ['09:00'] }, { makeup: true }],
  ['早退 30 分钟', 'hours', [], 0, 0, { 5: ['09:00', '17:30'] }, { early: 30 }],
  ['整日无打卡确认缺勤', 'fixed', [], 0, 0, { 9: null }, { absent: 480 }],
  [
    '调休与事假各 2 小时',
    'daily',
    [leave('调休', 10, '09:00', '11:00'), leave('事假', 10, '16:00', '18:00')],
    240,
    120,
    { 10: ['11:00', '16:00'] },
    { overtime: true },
  ],
  ['请假后剩余时段缺勤', 'fixed', [leave('事假', 11, '09:00', '11:00')], 120, 120, { 11: null }, { absent: 360 }],
  ['事假跨午休 40 分钟', 'hours', [leave('事假', 12, '11:40', '13:20')], 40, 40, {}],
  ['1 分钟事假', 'hourly', [leave('事假', 13, '09:00', '09:01')], 1, 1, { 13: ['09:01', '18:00'] }],
  [
    '跨月事假仅计 11 月',
    'days',
    [leave('事假', '2026-10-30', '16:00', '11:00', 2)],
    120,
    120,
    { 2: ['11:00', '18:00'] },
  ],
  ['事假与比例绩效、岗位津贴', 'fixed', [full('事假', 30)], 480, 480, { 30: null }, { extra: true }],
  [
    '迟到四次累计 60 分钟',
    'fixed',
    [],
    0,
    0,
    Object.fromEntries([2, 3, 4, 5].map((d) => [d, ['09:15', '18:00']])),
    { late: 60 },
  ],
  ['固定工资旷工半天', 'fixed', [], 0, 0, { 10: ['09:31', '18:00'] }, { policy: 240 }],
  ['日薪旷工半天', 'daily', [], 0, 0, { 11: ['09:40', '18:00'] }, { policy: 240 }],
  [
    '事假横跨两个周末',
    'days',
    [full('事假', 6, 16)],
    3360,
    3360,
    { 6: null, 9: null, 10: null, 11: null, 12: null, 13: null, 16: null },
  ],
  ['整日年假按时薪计薪', 'hourly', [full('年假', 23)], 480, 0, { 23: null }],
  [
    '整月病假无打卡',
    'fixed',
    [full('病假', 2, 30)],
    10080,
    2016,
    Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1, null])),
  ],
  [
    '半天病假与下班补签',
    'hours',
    [leave('病假', 24, '09:00', '12:00')],
    180,
    36,
    { 24: ['13:00'] },
    { makeup: true },
  ],
  [
    '分两天各请半小时',
    'hourly',
    [leave('事假', 25, '09:00', '09:30'), leave('事假', 26, '17:30', '18:00')],
    60,
    60,
    { 25: ['09:30', '18:00'], 26: ['09:00', '17:30'] },
  ],
  ['迟到 30 分钟临界值', 'days', [], 0, 0, { 27: ['09:30', '18:00'] }, { late: 30 }],
  [
    '同日年假和病假覆盖全天',
    'daily',
    [leave('年假', 30, '09:00', '12:00'), leave('病假', 30, '13:00', '18:00')],
    480,
    60,
    { 30: null },
  ],
]
const staff = scenarios.map(([scenario, method, leaves, minutes, unpaid, exceptions, flags = {}], index) => ({
  scenario,
  method,
  leaves,
  minutes,
  unpaid,
  exceptions,
  ...flags,
  empNo: 'DEMO11' + String(index + 1).padStart(3, '0'),
  name: names[index],
  department: departments[index % 10],
  base: standard[method],
  position: ['专员', '主管', '业务骨干', '项目经理'][Math.floor(index / 10)],
}))
const workdays = Array.from({ length: 30 }, (_, i) => i + 1).filter(
  (i) => ![0, 6].includes(new Date(day(i)).getUTCDay()),
)
assert.equal(workdays.length, 21)
const punches = []
for (const person of staff)
  for (const d of workdays) {
    const clocks = d in person.exceptions ? person.exceptions[d] : ['09:00', '18:00']
    punches.push([person.empNo, person.name, day(d), clocks?.[0] ?? '', clocks?.[1] ?? ''])
  }
const detailSheet = (workbook, name, headers, rows, widths) => {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] })
  sheet.addRow(headers)
  sheet.addRows(rows)
  sheet.columns.forEach((col, i) => (col.width = widths[i] ?? 16))
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: headers.length } }
  sheet.eachRow((row, i) => {
    row.height = i === 1 ? 30 : 23
    row.eachCell((cell) => {
      cell.alignment = { vertical: 'middle', wrapText: true }
      if (i === 1) {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF116B62' } }
      } else {
        if (i % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF8F7' } }
        if (typeof cell.value === 'number' && !Number.isInteger(cell.value)) cell.numFmt = '#,##0.00'
      }
    })
  })
  return sheet
}
const report = new ExcelJS.Workbook()
const raw = new ExcelJS.Workbook()
detailSheet(raw, '打卡记录', ['工号', '姓名', '日期', '上班时间', '下班时间'], punches, [18, 14, 17, 16, 16])
const punchBytes = await raw.xlsx.writeBuffer()
const path = 'attendance/' + month
const admin = await login('admin')
const submissions = []
try {
  assert.equal((await admin('contacts')).contacts.length, 0)
  let directory = await admin('contacts')
  for (const name of departments) {
    if (!directory.departments.includes(name))
      directory = await admin('departments', { name, revision: directory.revision })
  }
  for (const p of staff) {
    const contact = {
      name: p.name,
      department: p.department,
      empNo: p.empNo,
      email: p.empNo.toLowerCase() + '@example.org',
      position: p.position,
      note: '模拟核薪 · ' + p.scenario,
      phone: '',
      active: true,
    }
    directory = await admin('contacts', { ...contact, revision: directory.revision, initialPassword: password })
    p.id = directory.contacts.find((c) => c.empNo === p.empNo).id
    await admin('leave/quota/hire-date', { employeeId: p.id, hireDate: '2020-01-01' })
    directory = await admin('contacts')
    p.profile = {
      employeeId: p.id,
      effectiveFrom: month,
      base: String(p.base),
      method: p.method,
      fullAttendance: '200',
      incomes: [
        { key: '通讯补贴', amount: '150', method: 'fixed' },
        ...(p.extra
          ? [
              { key: '绩效工资', rate: 10 },
              { key: '岗位津贴', amount: '840', absenceBase: true },
            ]
          : []),
      ],
      deductions: [
        { key: '养老保险', mode: 'baseRate', personalBase: '5000', rate: 8 },
        { key: '工会费', amount: '20' },
      ],
    }
    await admin('payroll/profiles', p.profile)
  }
  console.log('档案已建立', staff.length)
  const rules = leaveTypes.map((type) => ({
    type,
    mode: percent[type] === 100 ? 'paid' : percent[type] === 0 ? 'unpaid' : 'ratio',
    percent: percent[type],
    affectsFullAttendance: percent[type] !== 100,
  }))
  await admin('payroll/leave-pay', { rules })
  for (const department of departments) {
    const [head, backup] = staff.filter((r) => r.department === department)
    await admin('departments/reviewers', { department, primary: head.id, backup: backup.id })
  }
  const sessions = new Map()
  const session = async (p) => {
    if (!sessions.has(p.id)) sessions.set(p.id, await login(p.empNo))
    return sessions.get(p.id)
  }
  for (const p of staff) {
    if (!p.leaves.length) continue
    const user = await session(p)
    const head = staff.find((row) => row.department === p.department && row !== p)
    const reviewer = await session(head)
    const apply = async (kind, body, action) => {
      const route = kind + '/requests'
      await user(route, body)
      const row = (await user(route)).requests.find((r) => r.employeeId === p.id && r.status === 'pending')
      assert.ok(row, p.empNo + ' 申请未找到')
      const url = route + '/' + row.id
      if (action === 'withdraw') await user(url, { action: 'withdraw' })
      else {
        await reviewer(url, { action: action === 'reject' ? 'reject' : 'approve', note: '模拟审批' })
        if (action === 'cancel') {
          await user(url, { action: 'requestCancel' })
          await reviewer(url, { action: 'approve' })
        }
      }
      const final = (await user(route)).requests.find((r) => r.id === row.id)
      assert.equal(
        final.status,
        { approve: 'approved', reject: 'rejected', withdraw: 'withdrawn', cancel: 'cancelled' }[action],
      )
      submissions.push([
        p.empNo,
        p.name,
        kind === 'overtime' ? '加班' : body.type,
        body.from,
        body.startTime,
        body.to,
        body.endTime,
        action === 'withdraw' ? '—' : head.name,
        final.status,
      ])
    }
    if (p.overtime)
      await apply(
        'overtime',
        { from: '2026-10-31', to: '2026-10-31', startTime: '09:00', endTime: '18:00', reason: '模拟调休来源' },
        'approve',
      )
    for (const request of p.leaves) await apply('leave', { ...request, reason: '仅供审批的事由' }, request.action)
  }
  console.log('审批流程完成', submissions.length)
  let v = await admin(path)
  const upload = (token) => {
    const f = new FormData()
    f.append('file', new Blob([punchBytes]), '2026-11-punches.xlsx')
    f.append('version', String(v.period.version))
    if (token) f.append('token', token)
    return admin(path + '/import', f)
  }
  const preview = await upload()
  assert.deepEqual(preview.errors, [])
  v = await upload(preview.token)
  const update = async (action, extra = {}) => {
    v = await admin(path, { action, revision: v.period.revision, version: v.period.version, ...extra })
  }
  const pending = v.analysis.daily.filter((d) => d.pending)
  for (const row of pending) {
    const p = staff.find((p) => p.id === row.person)
    const extra = { person: p.id, date: row.date }
    if (p.makeup) await update('punch', { ...extra, time: '18:00', makeupType: 'offDuty' })
    else if (p.absent) await update('resolve', { ...extra, kind: '确认缺勤' })
    else if (p.late || p.early || p.policy) await update('resolve', { ...extra, kind: '认可打卡' })
    else throw Error(p.empNo + ' 意外异常 ' + JSON.stringify(row))
  }
  assert.equal(v.analysis.pending, 0)
  await update('lock', { confirmed: true })
  const result = await admin('payroll/generate', { month })
  assert.equal(result.rows.length, staff.length)

  const quota = (await admin('leave/quota/overview?year=2026')).employees
  const treatment = quota.filter((q) => q.comp.usedMinutes > 0)
  assert.equal(treatment.length, 2)
  assert.equal(
    treatment.reduce((sum, q) => sum + q.comp.usedMinutes, 0),
    600,
  )
  assert.equal(
    quota.reduce((sum, q) => sum + q.usedMinutes, 0),
    1740,
  )
  const decimal = (cents) => Math.round(cents) / 100
  const checks = []
  const audits = []
  const findings = []
  let netSum = 0,
    totalGross = 0,
    totalDeduction = 0,
    leaveSum = 0,
    totalMinutes = 0
  const { renderHtml, renderText } = await import('../shared/render.ts')
  const payroll = result.rows
  for (const p of staff) {
    const row = payroll.find((r) => r.empNo === p.empNo)
    assert.ok(row, p.empNo)
    const value = (key) => Number(row.items.find((i) => i.key === key)?.value ?? 0)
    const a = row.attendance
    const n = 21,
      hours = n * 8
    const late = p.late ?? 0,
      early = p.early ?? 0,
      absent = p.absent ?? 0,
      policy = p.policy ?? 0
    const present = n - workdays.filter((d) => p.exceptions[d] === null).length
    const worked = hours * 60 - p.minutes - late - early - absent - policy
    const paidFull = !(p.unpaid || late || early || absent || policy || p.makeup)
    const full = paidFull ? 200 : 0
    const daily = p.method === 'daily' ? p.base : p.method === 'hourly' ? p.base * 8 : p.base / n
    const standardPay = p.method === 'daily' ? p.base * n : p.method === 'hourly' ? p.base * hours : p.base
    const hourlyBased = ['hours', 'hourly'].includes(p.method)
    const grossBase = hourlyBased
      ? decimal(standardPay * 100 - (daily * 100 * (late + early + absent + policy)) / 480)
      : standardPay
    const gross = grossBase + full + 150 + (p.extra ? 1680 : 0)
    const leaveCharge = decimal((100 * (daily + (p.extra ? 80 : 0)) * p.unpaid) / 480)
    const absentCharge = p.method === 'fixed' ? decimal((daily * absent * 100) / 480) : 0
    const lateCharge = { 15: 12.5, 25: 37.5, 30: 50, 60: 260 }[late] ?? 0
    const policyCharge = decimal((daily / 8) * (policy / 60) * 100)
    const oldCharge = decimal(Math.round((daily * 100) / 480) * policy)
    const deduction = decimal((420 + leaveCharge + absentCharge + lateCharge + policyCharge) * 100)
    const net = decimal((gross - deduction) * 100)
    const oldNet = decimal((net + policyCharge - oldCharge) * 100)
    const delta = decimal((Number(row.net) - oldNet) * 100)
    const add = (key, expected, actual) => {
      const ok = typeof actual === 'number' && Math.abs(actual - expected) < 0.000001
      audits.push([p.empNo, p.name, key, expected, actual, ok ? '一致' : '不一致'])
      assert.ok(ok, p.empNo + ' ' + p.scenario + ' ' + key + ' 预期 ' + expected + ' 实际 ' + actual)
    }
    add('应到天数', n, a.expected)
    add('实到天数', present, a.present)
    add('工作分钟', worked, a.worked)
    add(
      '有效请假分钟',
      p.minutes,
      (a.leaveDetails ?? []).reduce((sum, r) => sum + r.minutes, 0),
    )
    add('无薪折合分钟', p.unpaid, a.leavePay?.unpaidMinutes ?? 0)
    add('迟到分钟', late, a.late)
    add('早退分钟', early, a.early)
    add('确认及制度缺勤分钟', absent + policy, a.absent)
    add('补签次数', p.makeup ? 1 : 0, a.makeupCount)
    add('基本工资', grossBase, value('基本工资'))
    add('全勤奖', full, value('全勤奖'))
    add('通讯补贴', 150, value('通讯补贴'))
    add('养老保险', 400, value('养老保险'))
    add('工会费', 20, value('工会费'))
    add('请假扣款', leaveCharge, value('请假扣款'))
    add('缺勤扣薪', absentCharge, value('缺勤扣薪'))
    add('旷工扣款', policyCharge, value('旷工扣款'))
    add('迟到扣款及次数附加', lateCharge, value('迟到扣款') + value('迟到次数附加扣款'))
    add('应发合计', gross, Number(row.gross))
    add('扣款合计', deduction, Number(row.deduction))
    add('实发合计', net, Number(row.net))
    const e = {
      id: p.id,
      name: p.name,
      empNo: p.empNo,
      email: p.empNo + '@example.org',
      sheet: month + ' 工资条',
      items: row.items,
      valid: true,
      hasIncomeColumns: true,
    }
    for (const body of [renderHtml(e, month), renderText(e, month)]) {
      assert.equal(body.includes('请假详情'), p.minutes > 0, p.empNo)
      assert.ok(!body.includes('仅供审批的事由'))
      for (const other of staff) if (other !== p) assert.ok(!body.includes(other.empNo))
      for (const entry of a.leaveDetails ?? []) {
        assert.ok(entry.date.startsWith(month) && body.includes(entry.date) && body.includes(entry.type))
      }
    }
    netSum += Math.round(net * 100)
    totalGross += Math.round(gross * 100)
    totalDeduction += Math.round(deduction * 100)
    leaveSum += Math.round(leaveCharge * 100)
    totalMinutes += p.minutes
    if (delta)
      findings.push([p.empNo, p.name, methods[p.method], daily, policy, oldCharge, policyCharge, oldNet, net, delta])
    checks.push([
      p.empNo,
      p.name,
      p.department,
      p.scenario,
      methods[p.method],
      p.minutes,
      p.unpaid,
      full,
      leaveCharge,
      absentCharge,
      lateCharge,
      policyCharge,
      gross,
      deduction,
      Number(row.net),
      net,
      decimal((Number(row.net) - net) * 100),
      oldNet,
      delta,
    ])
  }
  const countByType = rules.map((r) => {
    const rows = payroll.flatMap((row) => row.attendance.leaveDetails ?? []).filter((l) => l.type === r.type)
    return [
      r.type,
      r.percent,
      r.affectsFullAttendance ? '是' : '否',
      rows.length,
      rows.reduce((n, detail) => n + detail.minutes, 0),
    ]
  })
  assert.ok(countByType.every((row) => row[3] > 0))
  console.log('各假别按日期拆分后', countByType)
  const totalChecks = audits.length
  assert.equal(totalGross - totalDeduction, netSum)
  const excelFile = await admin.download('payroll/runs/' + result.id + '/export')
  const payrollExcel = new ExcelJS.Workbook()
  await payrollExcel.xlsx.load(excelFile)
  const payrollSheet = payrollExcel.worksheets[0]
  const last = payrollSheet.columnCount
  assert.equal(payrollSheet.rowCount, staff.length + 4)
  for (let i = 4; i <= staff.length + 3; i++) {
    const emp = payrollSheet.getRow(i)
    const slip = payroll.find((x) => x.empNo === emp.getCell(1).value)
    for (const [c, sum] of [
      [last, slip.net],
      [last - 1, slip.deduction],
    ])
      assert.equal(Number(emp.getCell(c).value), Number(sum))
  }
  assert.equal(Math.round(payrollSheet.getRow(staff.length + 4).getCell(last).value * 100), netSum)
  console.log(
    '核对通过',
    JSON.stringify({
      人员: staff.length,
      工作日: workdays.length,
      逐项: totalChecks,
      异常处理: pending.length,
      打卡: v.period.punches.length,
      有效假期: staff.filter((r) => r.minutes).length,
      请假分钟: totalMinutes,
      请假扣款: decimal(leaveSum),
      应发: decimal(totalGross),
      扣款: decimal(totalDeduction),
      实发: decimal(netSum),
      舍入复核: findings,
    }),
  )
  const explain = [
    [
      '核验范围',
      '2026 年 11 月 · 10 个部门 · 40 名模拟员工 · 5 种计薪方式 · 6 类请假。全部姓名、工号和邮箱为样例。',
    ],
    ['月度考勤', '21 个工作日，09:00–12:00、13:00–18:00，周末休息。应出勤 168 小时/人。以导入打卡表为原始证据。'],
    [
      '核对结果',
      totalChecks +
        ' 项核对通过，实发合计 ' +
        decimal(netSum).toFixed(2) +
        ' 元。已对照系统 Excel 导出的个人实发、扣款和汇总。',
    ],
    [
      '先看这里',
      '逐人核对表按系统现有规则独立复算。最后两列比较按未提前取整的半天工资扣款，正差表示系统比该口径多发。',
    ],
    [
      '请假规则',
      '假别与全勤奖为模拟配置，不代表公司已确认政策。年假、调休、婚假保留全勤；事假无薪，病假 80%，其他 50%，这三类取消全勤。',
    ],
    ['调休来源', '调休员工在 10 月 31 日各有一笔已批准的周末加班，按 1:1 折算，不重复给付加班工资。'],
    [
      '档案规则',
      '全勤奖 200 元，固定通讯补贴 150 元，养老保险 5000 × 8% = 400 元，工会费 20 元。第 30 人另有 10% 绩效工资及 840 元岗位津贴，均参与请假扣减。',
    ],
    [
      '折算口径',
      '按天和日薪：部分出勤计 1 天，再按无薪分钟占每日 480 分钟比例单列扣假。按工时和时薪：先补回批准时长，再扣无薪等价时长。',
    ],
    [
      '迟到与补签',
      '按系统默认规则对累计迟到分段，前 10 分钟免费；超过 10 分钟后的各次另扣。早退、缺卡扣款默认关闭，补签影响全勤。',
    ],
    [
      '旷工复核',
      '时薪乘以当月应单独扣款的旷工小时数，最终金额四舍五入到分。旧口径将每分钟单价提前取整到分。变动人员见「旷工舍入」。',
    ],
    [
      '核验方法',
      '对照值由场景手填的时长和工资标准独立计算，不调用系统算薪函数。对照包含出勤、全勤、请假、缺勤、迟到、个人扣款、合计等数据。',
    ],
    [
      '数据范围',
      '测试库锁定 11 月考勤，保留工资草稿。无真实邮件，未提交薪资发放。导入打卡文件不能替代审批、配置、补卡和核对记录。',
    ],
    [
      '查看方式',
      '在 salary-web 目录双击「启动11月模拟系统.cmd」，或执行 node --import tsx scripts/november-payroll.mjs --serve。默认地址 http://127.0.0.1:4180，密码 demo-2026-11，可用 PORT / WEB_PASSWORD 覆盖。每次运行都使用新的隔离库。',
    ],
    [
      '测试说明',
      '部门角色为普通员工，按部门设置负责人和备用审批人。与真实公司人员、银行发放、个税或法定缴费无关。',
    ],
  ]
  explain.splice(
    3,
    0,
    [
      '工资汇总',
      '应发 ' +
        decimal(totalGross).toFixed(2) +
        ' 元，扣款 ' +
        decimal(totalDeduction).toFixed(2) +
        ' 元，其中请假扣款 ' +
        decimal(leaveSum).toFixed(2) +
        ' 元。',
    ],
    [
      '考勤异常',
      '全部 ' +
        pending.length +
        ' 项异常均已处理，锁定前待核对数为 0。含早退、缺卡补签、请假后剩余时段缺勤、迟到临界值等。',
    ],
    [
      '对照差异',
      findings.length + ' 人的实发与旧算法有差异。逐人核对最后一列为新实发减旧实发。',
    ],
    [
      '计薪标准',
      '月薪固定 8400 元，按天 10080 元/月，按工时 7560 元/月，日薪 320 元/天，时薪 60 元/小时。收入与扣款仅用于测试。',
    ],
  )
  const readme = detailSheet(report, '使用说明', ['项目', '内容'], explain, [22, 104])
  readme.eachRow((r, n) => {
    if (n > 1) r.height = 42
  })
  const monthly = detailSheet(
    report,
    '逐人核对',
    [
      '工号',
      '姓名',
      '部门',
      '模拟场景',
      '计薪方式',
      '假期分钟',
      '无薪等价分钟',
      '全勤奖',
      '请假扣款',
      '缺勤扣薪',
      '迟到相关',
      '旷工扣款',
      '应发',
      '扣款',
      '系统实发',
      '独立复算',
      '差额',
      '旧算法实发',
      '新实发减旧实发',
    ],
    checks,
    [17, 13, 14, 36, 16, 14, 17, 12, 14, 14, 13, 13, 15, 15, 15, 15, 12, 23, 23],
  )
  const totalLine = monthly.addRow([
    '合计',
    '',
    '',
    '',
    '',
    ...[5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map((n) =>
      decimal(checks.reduce((s, r) => s + Math.round(r[n] * 100), 0)),
    ),
  ])
  totalLine.font = { bold: true }
  for (let i = 8; i <= 19; i++) monthly.getColumn(i).numFmt = '#,##0.00;[Red]-#,##0.00;0.00'
  const special = detailSheet(
    report,
    '旷工舍入',
    ['工号', '姓名', '方式', '折算日薪', '旷工分钟', '原扣款', '新扣款', '原实发', '新实发', '实发变动'],
    findings,
    [17, 14, 17, 16, 14, 16, 16, 16, 16, 16],
  )
  for (const sheet of [monthly, special]) sheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }]
  detailSheet(
    report,
    '调休与年假额度',
    ['工号', '姓名', '年假可用天数(年初)', '年假占用分钟', '获批加班分钟', '已使用调休分钟', '调休余额分钟'],
    staff.map((p) => {
      const q = quota.find((item) => item.id === p.id)
      return [
        p.empNo,
        p.name,
        q.days,
        q.usedMinutes,
        q.comp.earnedMinutes,
        q.comp.usedMinutes,
        q.comp.remainingMinutes,
      ]
    }),
    [18, 14, 24, 18, 18, 19, 18],
  )
  const profiles = staff.map((p) => [
    p.empNo,
    p.name,
    p.department,
    p.position,
    p.empNo.toLowerCase() + '@example.org',
    '2020-01-01',
    month,
    methods[p.method],
    p.base,
    200,
    150,
    p.extra ? 10 : 0,
    p.extra ? 840 : 0,
    5000,
    8,
    20,
    p.scenario,
  ])
  detailSheet(
    report,
    '员工和薪资档案',
    [
      '工号',
      '姓名',
      '部门',
      '岗位',
      '模拟邮箱',
      '入职日期',
      '生效月',
      '计薪方式',
      '基本工资标准',
      '全勤奖',
      '固定通讯补贴',
      '绩效比例(%)',
      '岗位津贴',
      '养老基数',
      '养老比例(%)',
      '工会费',
      '测试场景',
    ],
    profiles,
    [18, 14, 14, 14, 32, 17, 15, 16, 17, 13, 16, 15, 15, 15, 15, 13, 36],
  )
  detailSheet(
    report,
    '请假规则',
    ['假别', '计薪比例(%)', '影响全勤奖', '折算日记录数', '有效请假分钟'],
    countByType,
    [16, 19, 21, 19, 20],
  )
  const statuses = { approved: '已批准', rejected: '已驳回', withdrawn: '已撤回', cancelled: '已撤销' }
  detailSheet(
    report,
    '审批记录',
    ['工号', '姓名', '类别', '开始日期', '开始时间', '结束日期', '结束时间', '审批人', '最终状态'],
    submissions.map((row) => [...row.slice(0, 8), statuses[row[8]]]),
    [17, 15, 12, 17, 13, 17, 13, 15, 14],
  )
  detailSheet(
    report,
    '月度考勤',
    [
      '工号',
      '姓名',
      '部门',
      '应出勤天数',
      '到岗天数',
      '工作分钟',
      '请假分钟',
      '无薪等价分钟',
      '迟到分钟',
      '早退分钟',
      '已确认及制度缺勤分钟',
      '补卡次数',
      '算薪后待核对',
    ],
    staff.map((p) => {
      const s = result.rows.find((r) => r.empNo === p.empNo).attendance
      return [
        p.empNo,
        p.name,
        p.department,
        s.expected,
        s.present,
        s.worked,
        p.minutes,
        p.unpaid,
        s.late,
        s.early,
        s.absent,
        s.makeupCount,
        s.pending,
      ]
    }),
    [18, 14, 15, 15, 14, 15, 15, 19, 15, 15, 25, 15, 17],
  )
  detailSheet(
    report,
    '逐日考勤',
    [
      '工号',
      '姓名',
      '日期',
      '打卡时间',
      '批准请假',
      '核对后状态',
      '工作分钟',
      '迟到分钟',
      '早退分钟',
      '缺勤分钟',
      '补签次数',
      '应工作日',
    ],
    v.analysis.daily.map((d) => {
      const p = staff.find((person) => person.id === d.person)
      return [
        p.empNo,
        p.name,
        d.date,
        d.times.join(' / '),
        d.approvedLeave?.join('；') || '',
        d.status,
        d.worked,
        d.late,
        d.early,
        d.absent,
        d.makeupCount,
        d.work ? '是' : '否',
      ]
    }),
    [18, 14, 17, 28, 52, 23, 14, 14, 14, 14, 14, 14],
  )
  detailSheet(
    report,
    '逐日假单',
    ['工号', '姓名', '日期', '计入时段', '假别', '有效分钟', '计薪比例(%)'],
    staff.flatMap((p) =>
      (result.rows.find((r) => r.empNo === p.empNo).attendance.leaveDetails ?? []).map((l) => [
        p.empNo,
        p.name,
        l.date,
        l.time,
        l.type,
        l.minutes,
        l.percent,
      ]),
    ),
    [17, 14, 17, 25, 12, 14, 17],
  )
  detailSheet(
    report,
    '考勤核对',
    ['工号', '姓名', '日期', '打卡时间', '原始异常', '操作'],
    pending.map((d) => {
      const p = staff.find((person) => person.id === d.person)
      return [
        p.empNo,
        p.name,
        d.date,
        d.times.join(' / '),
        d.status,
        p.makeup ? '补下班卡' : p.absent ? '确认缺勤' : '认可打卡',
      ]
    }),
    [18, 15, 18, 26, 25, 21],
  )
  detailSheet(
    report,
    '逐项验证',
    ['工号', '姓名', '校验项', '独立预期', '系统结果', '结论'],
    audits,
    [17, 14, 28, 17, 17, 15],
  )
  for (const sheet of report.worksheets)
    sheet.eachRow((r, i) => {
      if (i === 1) return
      if ((sheet === monthly && r.getCell(19).value) || sheet === special) {
        r.eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE9BF' } }
        })
      }
    })
  if (!serve) {
    mkdirSync(output, { recursive: true })
    await report.xlsx.writeFile(join(output, '2026-11-员工档案与逐人核薪.xlsx'))
    writeFileSync(join(output, '2026-11-打卡记录.xlsx'), punchBytes)
    writeFileSync(join(output, '2026-11-工资明细-草稿.xlsx'), excelFile)
    console.log(output)
  }
  if (serve) {
    assert.ok(existsSync('dist/index.html'), '请先运行 npm run build')
    console.log('仅本机访问 · 模拟数据，每次运行重新生成。演示账号：admin，密码：' + password + '（可用 WEB_PASSWORD 覆盖）')
    console.log('模拟系统：' + origin + ' （按 Ctrl+C 停止）')
    await once(server, 'close')
  }
} finally {
  if (server.listening) await new Promise((done) => server.close(done))
}
