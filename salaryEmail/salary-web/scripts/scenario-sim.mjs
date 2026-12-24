import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import ExcelJS from 'exceljs'

const dir = mkdtempSync(join(process.cwd(), '.tmp-inspect', 'full-'))
Object.assign(process.env, {
  SALARY_DATA_DIR: dir, HOST: '127.0.0.1', PORT: '0',
  WEB_PASSWORD: 'full-secret', APP_ENV: 'production',
})
const { server } = await import('../server/src/index.ts')
if (!server.listening) await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/api/'
const { dates, defaults, workday, minutes } = await import('../shared/attendance.ts')
const { leaveTypes } = await import('../shared/leave.ts')

async function call(path, body, cookie = '', status = 200, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + path, {
    method, headers: { cookie, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  const data = await res.json()
  assert.equal(res.status, status, path + ': ' + (data.error || ''))
  return { data, cookie }
}
async function login(username, password) {
  const r = await call('auth/login', { username, password })
  assert.equal(r.data.ok, true, 'login ' + username)
  return r.cookie
}

const month = '2026-10'
const std = 480
const baseCents = 500000
const fullCents = 20000
const password = 'full-sim-password'
const workdays = dates(month).filter(d => workday({ rules: defaults, calendar: {} }, d))
const expectedDays = workdays.length
const monthMinutes = expectedDays * std
const D = i => workdays[i]
const fmt = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
const toMin = t => minutes(t)

const admin = await login('admin', 'full-secret')
let rev = (await call('contacts', undefined, admin)).data.revision
rev = (await call('departments', { revision: rev, name: '技术部' }, admin)).data.revision
await call('payroll/leave-pay', { rules: leaveTypes.map(type => ({
  type,
  mode: type === '事假' || type === '其他' ? 'unpaid' : type === '病假' ? 'ratio' : 'paid',
  percent: type === '病假' ? 20 : type === '事假' || type === '其他' ? 0 : 100,
  affectsFullAttendance: true,
})) }, admin)

// 场景定义：每人独立主题，理论值由场景直接推导，不依赖系统计算函数
// leaves: [date, startTime, endTime, type]
// punchOverride: date -> 打卡时间数组（覆盖默认在岗打卡）
// resolve: date -> { kind, worked?, late?, early?, absent? }
// makeup: [date, time]
const scenarios = [
  { no: 'E01', name: '全勤正常', note: '22 天正常出勤，无异常无请假', theory: { full: true } },
  { no: 'E02', name: '迟到8分钟', note: '2+3+3 分钟，≤10 免扣，无全勤奖',
    late: [[D(0), '09:02'], [D(1), '09:03'], [D(2), '09:03']],
    theory: { late: 8, lateCount: 3, lateEvents: [2, 3, 3], full: false } },
  { no: 'E03', name: '制度示例迟到64分钟', note: '5+6+5+11+18+7+6+6 分钟',
    late: [[D(0), '09:05'], [D(1), '09:06'], [D(2), '09:05'], [D(3), '09:11'],
           [D(4), '09:18'], [D(5), '09:07'], [D(6), '09:06'], [D(7), '09:06']],
    theory: { late: 64, lateCount: 8, lateEvents: [5, 6, 5, 11, 18, 7, 6, 6], full: false } },
  { no: 'E04', name: '9:31后旷工半天', note: '09:31 到岗且有下午打卡，认可打卡',
    punchOverride: { [D(0)]: ['09:31', '18:00'] },
    resolve: { [D(0)]: { kind: '认可打卡' } },
    theory: { worked: 240, policyAbsent: 240, absent: 240, full: false } },
  { no: 'E05', name: '全天无打卡', note: '无打卡，确认缺勤',
    punchOverride: { [D(0)]: [] },
    resolve: { [D(0)]: { kind: '确认缺勤' } },
    theory: { worked: 0, absent: std, full: false } },
  { no: 'E06', name: '早退120分钟', note: '16:00 下班，认可打卡（早退扣款默认关闭）',
    punchOverride: { [D(0)]: ['09:00', '16:00'] },
    resolve: { [D(0)]: { kind: '认可打卡' } },
    theory: { worked: 360, early: 120, earlyCount: 1, full: false } },
  { no: 'E07', name: '漏打下班卡', note: '下班漏打卡，手动补卡 1 次',
    punchOverride: { [D(0)]: ['09:00'] },
    makeup: [[D(0), '18:00']],
    theory: { full: false, makeup: 1 } },
  { no: 'E08', name: '三次补卡', note: '上班补 1 次 + 下班补 2 次',
    punchOverride: { [D(0)]: ['18:00'], [D(1)]: ['09:00'], [D(2)]: ['09:00'] },
    makeup: [[D(0), '09:00'], [D(1), '18:00'], [D(2), '18:00']],
    theory: { full: false, makeup: 3 } },
  { no: 'E09', name: '上午事假2小时', note: '09:00–11:00 事假，11:00 到岗',
    leaves: [[D(0), '09:00', '11:00', '事假']],
    theory: { leaveMinutes: 120, unpaid: 120, full: false } },
  { no: 'E10', name: '下午病假2小时', note: '15:00–17:00 病假（20%计薪），17:00 返回',
    leaves: [[D(0), '15:00', '17:00', '病假']],
    theory: { leaveMinutes: 120, unpaid: 96, full: false } },
  { no: 'E11', name: '跨午休事假2小时', note: '11:00–14:00 事假',
    leaves: [[D(0), '11:00', '14:00', '事假']],
    theory: { leaveMinutes: 120, unpaid: 120, full: false } },
  { no: 'E12', name: '全天事假', note: '09:00–18:00 事假，无打卡',
    leaves: [[D(0), '09:00', '18:00', '事假']],
    theory: { leaveMinutes: 480, unpaid: 480, full: false } },
  { no: 'E13', name: '全天年假', note: '09:00–18:00 年假，无打卡',
    leaves: [[D(0), '09:00', '18:00', '年假']],
    theory: { leaveMinutes: 480, unpaid: 0, full: false } },
  { no: 'E14', name: '上午半天年假', note: '09:00–12:00 年假，13:00 到岗',
    leaves: [[D(0), '09:00', '12:00', '年假']],
    theory: { leaveMinutes: 180, unpaid: 0, full: false } },
  { no: 'E15', name: '上午事假1小时+迟到40', note: '09:00–10:00 事假，10:40 到岗',
    leaves: [[D(0), '09:00', '10:00', '事假']],
    punchOverride: { [D(0)]: ['10:40', '12:00', '13:00', '18:00'] },
    resolve: { [D(0)]: { kind: '认可打卡' } },
    theory: { leaveMinutes: 60, unpaid: 60, late: 40, lateCount: 1, lateEvents: [40], full: false } },
  { no: 'E16', name: '下午病假2小时+未返回', note: '15:00–17:00 病假，15:00 离岗未回，自定义核对',
    leaves: [[D(0), '15:00', '17:00', '病假']],
    punchOverride: { [D(0)]: ['09:00', '12:00', '13:00', '15:00'] },
    resolve: { [D(0)]: { kind: '自定义核对', worked: 300, late: 0, early: 60, absent: 0 } },
    theory: { leaveMinutes: 120, unpaid: 96, worked: 300, early: 60, earlyCount: 1, full: false } },
  { no: 'E17', name: '请假时段内打卡', note: '11:00–14:00 事假，仅请假时段打卡，自定义核对',
    leaves: [[D(0), '11:00', '14:00', '事假']],
    punchOverride: { [D(0)]: ['11:00', '12:00', '13:00', '14:00'] },
    resolve: { [D(0)]: { kind: '自定义核对', worked: 0, late: 0, early: 0, absent: 360 } },
    theory: { leaveMinutes: 120, unpaid: 120, worked: 0, absent: 360, full: false } },
  { no: 'E18', name: '同日多段请假', note: '09:00–10:00 事假 + 15:00–17:00 年假',
    leaves: [[D(0), '09:00', '10:00', '事假'], [D(0), '15:00', '17:00', '年假']],
    theory: { leaveMinutes: 180, unpaid: 60, full: false } },
  { no: 'E19', name: '连续三天年假', note: '连续 3 个工作日全天年假，无打卡',
    leaves: [[D(0), '09:00', '18:00', '年假'], [D(1), '09:00', '18:00', '年假'], [D(2), '09:00', '18:00', '年假']],
    theory: { leaveMinutes: 1440, unpaid: 0, full: false } },
  { no: 'E20', name: '休息日打卡', note: '周六打卡，认可打卡',
    restPunch: dates(month).find(d => new Date(d + 'T00:00:00Z').getUTCDay() === 6),
    resolve: {}, // 由下方动态填充
    theory: { full: true } },
  { no: 'E21', name: '按天折算+上午事假2h', note: 'days 计薪，5000 元',
    method: 'days',
    leaves: [[D(0), '09:00', '11:00', '事假']],
    theory: { leaveMinutes: 120, unpaid: 120, full: false } },
  { no: 'E22', name: '按工时折算+下午病假2h', note: 'hours 计薪，5000 元',
    method: 'hours',
    leaves: [[D(0), '15:00', '17:00', '病假']],
    theory: { leaveMinutes: 120, unpaid: 96, full: false } },
  { no: 'E23', name: '日薪+跨午休事假2h', note: 'daily 计薪，日薪 300 元',
    method: 'daily', base: '300',
    leaves: [[D(0), '11:00', '14:00', '事假']],
    theory: { leaveMinutes: 120, unpaid: 120, full: false } },
  { no: 'E24', name: '时薪+全天事假', note: 'hourly 计薪，时薪 40 元',
    method: 'hourly', base: '40',
    leaves: [[D(0), '09:00', '18:00', '事假']],
    theory: { leaveMinutes: 480, unpaid: 480, fullDayLeave: 1, full: false } },
  { no: 'E25', name: '固定+自定义收入+上午事假2h', note: '岗位工资 2000 计缺勤基数、餐补 400、交通补贴按基本工资 5%',
    incomes: [
      { key: '岗位工资', amount: '2000', absenceBase: true },
      { key: '餐补', amount: '400' },
      { key: '交通补贴', rate: 5 },
    ],
    leaves: [[D(0), '09:00', '11:00', '事假']],
    theory: { leaveMinutes: 120, unpaid: 120, full: false } },
]

for (const s of scenarios) {
  s.resolve ??= {}
  for (const [date] of s.late ?? []) s.resolve[date] ??= { kind: '认可打卡' }
  rev = (await call('contacts', {
    revision: rev, name: s.name, empNo: s.no, department: '技术部',
    email: s.no.toLowerCase() + '@example.org', active: true,
    phone: '', note: '', initialPassword: password,
  }, admin)).data.revision
  const contact = (await call('contacts', undefined, admin)).data.contacts.find(c => c.empNo === s.no)
  s.id = contact.id
  await call('leave/quota/hire-date', { employeeId: s.id, hireDate: '2020-01-01' }, admin)
  await call('payroll/profiles', {
    employeeId: s.id, effectiveFrom: month, method: s.method || 'fixed', base: s.base || '5000',
    fullAttendance: '200', incomes: s.incomes || [], deductions: [], note: '',
  }, admin)
}
const percentOf = type => type === '年假' || type === '调休' || type === '婚假' ? 100 : type === '病假' ? 20 : 0
for (const s of scenarios) {
  if (!s.leaves?.length) continue
  const cookie = await login(s.no, password)
  for (const [date, startTime, endTime, type] of s.leaves)
    await call('leave/requests', { from: date, to: date, startTime, endTime, type, reason: '模拟' }, cookie, 201)
}
const requests = (await call('leave/requests', undefined, admin)).data.requests
for (const r of requests) await call('leave/requests/' + r.id, { action: 'approve' }, admin)

// 生成 Excel 打卡流水表
const wb = new ExcelJS.Workbook()
const sheet = wb.addWorksheet('打卡流水')
sheet.columns = [
  { header: '工号', key: 'no', width: 10 }, { header: '姓名', key: 'name', width: 22 },
  { header: '日期', key: 'date', width: 14 }, { header: '打卡时间', key: 'time', width: 20 },
]
const windowRanges = [
  [toMin(defaults.start), toMin(defaults.lunch)],
  [toMin(defaults.resume), toMin(defaults.end)],
]
for (const s of scenarios) {
  const leaves = (s.leaves ?? []).map(([date, startTime, endTime, type]) => ({ date, a: toMin(startTime), b: toMin(endTime), type }))
  for (const date of workdays) {
    if (s.punchOverride && Object.hasOwn(s.punchOverride, date)) {
      for (const time of s.punchOverride[date]) sheet.addRow({ no: s.no, name: s.name, date, time })
      continue
    }
    const dayLeaves = leaves.filter(l => l.date === date)
    const ranges = windowRanges.flatMap(([a, b]) =>
      dayLeaves.reduce((parts, l) => parts.flatMap(([x, y]) =>
        l.b <= x || l.a >= y ? [[x, y]] : [
          ...(x < l.a ? [[x, Math.min(l.a, y)]] : []),
          ...(y > l.b ? [[Math.max(l.b, x), y]] : []),
        ]), [[a, b]]),
    )
    const late = s.late?.find(([d]) => d === date)
    let times = []
    if (ranges.length) {
      times = [fmt(ranges[0][0]), fmt(ranges[ranges.length - 1][1])]
      if (late) times[0] = late[1]
    }
    for (const time of times) sheet.addRow({ no: s.no, name: s.name, date, time })
  }
  if (s.restPunch) {
    const d = s.restPunch
    s.resolve[d] = { kind: '认可打卡' }
    for (const time of ['09:00', '18:00']) sheet.addRow({ no: s.no, name: s.name, date: d, time })
  }
}
const outPath = join(process.cwd(), '..', '示例数据', '2026-10-全场景考勤模拟.xlsx')
await wb.xlsx.writeFile(outPath)
const bytes = await wb.xlsx.writeBuffer()

// 两步导入考勤表
const form = token => {
  const f = new FormData()
  f.append('file', new Blob([bytes]), '2026-10-全场景考勤模拟.xlsx')
  f.append('version', '0')
  if (token) f.append('token', token)
  return f
}
const preview = await (await fetch(base + 'attendance/' + month + '/import', {
  method: 'POST', headers: { cookie: admin }, body: form(),
})).json()
assert.deepEqual(preview.errors, [], JSON.stringify(preview.errors))
let view = await (await fetch(base + 'attendance/' + month + '/import', {
  method: 'POST', headers: { cookie: admin }, body: form(preview.token),
})).json()
console.log('导入打卡 =', preview.added, '条，待核对 =', view.analysis.pending, '条')

// 手动补卡
for (const s of scenarios) {
  for (const [date, time] of s.makeup ?? [])
    view = (await call('attendance/' + month, {
      version: view.period.version, action: 'punch', person: s.id, date, time,
    }, admin)).data
}

// 逐条核对异常
for (const row of view.analysis.daily.filter(d => d.pending)) {
  const s = scenarios.find(x => x.id === row.person)
  const decision = s.resolve?.[row.date]
  assert.ok(decision, `缺少核对决定: ${s.no} ${s.name} ${row.date} ${row.status}`)
  view = (await call('attendance/' + month, {
    version: view.period.version, action: 'resolve', person: s.id, date: row.date,
    ...decision,
  }, admin)).data
}
assert.equal(view.analysis.pending, 0, '仍有待核对')
view = (await call('attendance/' + month, { version: view.period.version, action: 'lock', confirmed: true }, admin)).data
const run = (await call('payroll/generate', { month, excluded: [] }, admin)).data

// 独立理论核算（按公司制度从场景推导，不调用系统扣款函数）
function progressive(lateMinutes) {
  const segs = [[0, 10, 0], [10, 30, 250], [30, 60, 500], [60, Infinity, 750]]
  let cents = 0
  for (const [lo, hi, rate] of segs) cents += Math.max(0, Math.min(lateMinutes, hi) - lo) * rate
  return cents
}
function eventCount(events) {
  let sum = 0, active = false, count = 0
  for (const m of events) {
    sum += m
    if (active) count++
    else if (sum > 10) active = true
  }
  const amounts = [1000, 2000, 3000, 4000, 5000]
  let cents = 0
  for (let i = 1; i <= count; i++) cents += amounts[Math.min(i, 5) - 1]
  return cents
}
function theoryOf(s) {
  const t = s.theory ?? {}
  const method = s.method || 'fixed'
  const base = Math.round(Number(s.base || '5000') * 100)
  const unpaid = t.unpaid ?? 0
  const leaveMinutes = t.leaveMinutes ?? 0
  const worked = t.worked !== undefined ? t.worked : expectedDays * std - leaveMinutes
  const present = t.present ?? (worked > 0 ? expectedDays : expectedDays - (t.fullDayLeave ?? 0))
  const addedPayDays = t.addedPayDays ?? (t.fullDayLeave ?? 0)
  const grossPresent = Math.min(expectedDays, present + addedPayDays)
  const grossWorked = leaveMinutes ? Math.min(monthMinutes, worked + leaveMinutes) : worked
  const paidPresent = Math.max(0, grossPresent - unpaid / std)
  const paidWorked = Math.max(0, grossWorked - unpaid)
  const factor = (cents, m = method, paid = false) => {
    if (m === 'fixed' || m === 'daily' || m === 'hourly') return cents
    if (m === 'days') return Math.round(cents * (paid ? paidPresent : grossPresent) / expectedDays)
    return Math.round(cents * (paid ? paidWorked : grossWorked) / monthMinutes)
  }
  const baseOf = paid => {
    if (method === 'daily') return Math.round(base * (paid ? paidPresent : grossPresent))
    if (method === 'hourly') return Math.round(base * (paid ? paidWorked : grossWorked) / 60)
    if (method === 'fixed' && paid) return base - Math.round(base * unpaid / monthMinutes)
    return factor(base, method, paid)
  }
  const earnedBase = baseOf(false), paidBase = baseOf(true)
  let leaveDeduction = earnedBase - paidBase
  let earnedTotal = earnedBase
  for (const item of s.incomes ?? []) {
    if (item.rate != null) {
      const rate = item.rate * 100 / 10000
      const gross = Math.round(earnedBase * rate)
      earnedTotal += gross
      leaveDeduction += gross - Math.round(paidBase * rate)
      continue
    }
    const amountCents = Math.round(Number(item.amount) * 100)
    const gross = factor(amountCents)
    earnedTotal += gross
    if (method === 'fixed' && item.absenceBase && !item.method)
      leaveDeduction += Math.round(amountCents * unpaid / monthMinutes)
    else leaveDeduction += gross - factor(amountCents, item.method, true)
  }
  const confirmedAbsent = Math.max(0, (t.absent ?? 0) - (t.policyAbsent ?? 0))
  const absentDeduction = method === 'fixed'
    ? Math.min(base, Math.round(base * confirmedAbsent / monthMinutes)) : 0
  const latePenalty = t.late ? progressive(t.late) : 0
  const eventPenalty = t.lateEvents ? eventCount(t.lateEvents) : 0
  const minuteRateCents = method === 'hourly' ? Math.round(base / 60)
    : method === 'daily' ? Math.round(base / 480) : Math.round(base / (expectedDays * 480))
  const uncoveredPolicyAbsent = method === 'fixed' ? (t.policyAbsent ?? 0)
    : (method === 'days' || method === 'daily') ? (t.policyAbsentPartial ?? 0) : 0
  const absentPenalty = uncoveredPolicyAbsent * minuteRateCents
  const full = t.full ? fullCents : 0
  return {
    leaveDeduction, absentDeduction, latePenalty, eventPenalty, absentPenalty, full,
    net: earnedTotal + full - leaveDeduction - absentDeduction - latePenalty - eventPenalty - absentPenalty,
  }
}

const centsOf = (items, key) => {
  const it = items.find(i => i.key === key)
  return it ? Math.round(Number(it.value) * 100) : 0
}
let fail = 0
console.log('\n=== 工资逐项核对（理论值 vs 系统值，单位：元）===')
for (const s of scenarios) {
  const row = run.rows.find(r => r.empNo === s.no)
  const exp = theoryOf(s)
  const got = {
    leaveDeduction: centsOf(row.items, '请假扣款'),
    absentDeduction: centsOf(row.items, '缺勤扣薪'),
    latePenalty: centsOf(row.items, '迟到扣款'),
    eventPenalty: centsOf(row.items, '迟到次数附加扣款'),
    absentPenalty: centsOf(row.items, '旷工扣款'),
    full: centsOf(row.items, '全勤奖'),
    net: centsOf(row.items, '实发总计'),
  }
  const diff = Object.keys(exp).filter(k => exp[k] !== got[k])
  const a = row.attendance
  const status = diff.length ? 'FAIL' : 'OK  '
  if (diff.length) fail++
  console.log(`${status} ${s.no} ${s.name.padEnd(12)} | ${s.note}`)
  console.log(`     考勤: worked=${a.worked} late=${a.late}(${a.lateCount}次) early=${a.early} absent=${a.absent} policyAbsent=${a.policyAbsent} makeup=${a.makeupCount} leave=${a.leaveCount}`)
  console.log(`     理论: 请假扣${exp.leaveDeduction / 100} 缺勤扣${exp.absentDeduction / 100} 迟到扣${exp.latePenalty / 100} 次数附加${exp.eventPenalty / 100} 旷工扣${exp.absentPenalty / 100} 全勤${exp.full / 100} 实发${exp.net / 100}`)
  console.log(`     系统: 请假扣${got.leaveDeduction / 100} 缺勤扣${got.absentDeduction / 100} 迟到扣${got.latePenalty / 100} 次数附加${got.eventPenalty / 100} 旷工扣${got.absentPenalty / 100} 全勤${got.full / 100} 实发${got.net / 100}`)
  if (diff.length) console.log('     >>> 差异项:', diff.map(k => `${k}: 理论 ${exp[k] / 100} vs 系统 ${got[k] / 100}`).join('; '))
}
console.log('\n生成表格:', outPath)
console.log('人数 =', scenarios.length, '不一致人数 =', fail)
server.close()
