import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import nodemailer from 'nodemailer'

const dir = mkdtempSync(join(tmpdir(), 'payroll-test-'))
Object.assign(process.env, {
  SALARY_DATA_DIR: dir,
  HOST: '127.0.0.1',
  PORT: '0',
  WEB_PASSWORD: 'payroll-secret',
  SMTP_USER: 'hr@example.org',
  SMTP_PASS: 'fake',
  APP_ENV: 'production',
})
writeFileSync(join(dir, 'db.json'), JSON.stringify({ employees: [], contacts: [], logs: [] }))

let sent = 0
nodemailer.createTransport = () => ({
  close() {},
  async sendMail(mail) {
    sent++
    return { accepted: [mail.to], messageId: 'mock' }
  },
})

const { server } = await import('../server/src/index.ts')
if (!server.listening) await once(server, 'listening')
after(() => server.close())
const { store } = await import('../server/src/store.ts')
const { defaults } = await import('../shared/attendance.ts')
const base = 'http://127.0.0.1:' + server.address().port + '/api/'
let cookie = ''
async function call(path, body, status = 200, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + path, {
    method,
    headers: { cookie, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
  const data = await res.json()
  assert.equal(res.status, status, path + ': ' + (data.error || ''))
  return data
}

test('锁定出勤 → 生成工资条 → 调整锁定 → 载入发送', async () => {
  await call('auth/login', { password: 'payroll-secret' })

  const directory = await call('contacts')
  const withDepartment = await call('departments', { revision: directory.revision, name: '技术部' })
  const added = await call('contacts', {
    revision: withDepartment.revision,
    name: '测试甲',
    empNo: 'P001',
    department: '技术部',
    email: 'jia@example.org',
    active: true,
    phone: '13800000000',
    note: '',
  })
  const contact = added.contacts.find((c) => c.empNo === 'P001')
  assert.ok(contact)

  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-11',
    method: 'fixed',
    base: '5000',
    position: '2000',
    allowance: '300',
    fullAttendance: '200',
    incomes: [
      { key: '交通补贴', amount: '400' },
      { key: '餐补', amount: '600' },
    ],
    deductions: [
      { key: '养老保险', mode: 'baseRate', rate: 8 },
      { key: '医疗保险', amount: '100' },
      { key: '住房公积金', amount: '500' },
    ],
    note: '测试档案',
  })
  const savedProfile = (await call('payroll/profiles')).profiles.find((p) => p.employeeId === contact.id)
  assert.deepEqual(savedProfile.incomes, [
    { key: '交通补贴', amountCents: 40000 },
    { key: '餐补', amountCents: 60000 },
  ])
  assert.deepEqual(savedProfile.deductions, [
    { key: '养老保险', mode: 'baseRate', rate: 8, amountCents: 0 },
    { key: '医疗保险', mode: 'fixed', amountCents: 10000 },
    { key: '住房公积金', mode: 'fixed', amountCents: 50000 },
  ])

  const locked = new Date().toISOString()
  const person = { id: contact.id, empNo: 'P001', name: '测试甲', department: '技术部' }
  store.saveAttendance('2026-11', {
    month: '2026-11',
    people: [person],
    rules: structuredClone(defaults),
    calendar: {},
    punches: [],
    resolutions: [],
    events: [],
    version: 1,
    locked,
    snapshot: {
      daily: [],
      summary: [
        {
          ...person,
          expected: 21,
          present: 21,
          days: 21,
          worked: 10080,
          late: 0,
          lateCount: 0,
          early: 0,
          earlyCount: 0,
          absent: 0,
          pending: 0,
        },
      ],
      pending: 0,
    },
  })

  assert.deepEqual((await call('payroll/months')).months, ['2026-11'])
  const generated = await call('payroll/generate', { month: '2026-11' })
  assert.equal(generated.status, 'draft')
  assert.equal(generated.version, 1)
  assert.equal(generated.rows[0].gross, '8500.00')
  assert.equal(generated.rows[0].net, '7500.00')
  assert.equal(generated.reused, false)
  assert.equal((await call('payroll/generate', { month: '2026-11' })).reused, true)

  await call('payroll/runs/' + generated.id + '/adjust', {
    employeeId: contact.id,
    key: '绩效奖金',
    amount: '500',
    reason: '月度考核',
  })
  const adjusted = await call('payroll/runs/' + generated.id)
  assert.equal(adjusted.rows[0].net, '8000.00')

  const refreshed = await call('payroll/generate', { month: '2026-11' })
  assert.equal(refreshed.reused, true)
  assert.equal(refreshed.id, generated.id)
  assert.equal(refreshed.rows[0].net, '8000.00')

  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-11',
    method: 'fixed',
    base: '6000',
    position: '2000',
    allowance: '300',
    fullAttendance: '200',
    incomes: [
      { key: '交通补贴', amount: '400' },
      { key: '餐补', amount: '600' },
    ],
    deductions: [
      { key: '养老保险', mode: 'baseRate', rate: 8 },
      { key: '医疗保险', amount: '100' },
      { key: '住房公积金', amount: '500' },
    ],
  })
  const history = await call('payroll/profiles/' + contact.id + '/history')
  assert.equal(history.history.length, 2)
  assert.equal(history.history[0].baseCents, 600000)
  assert.equal(history.history[0].incomes.length, 2)
  assert.deepEqual(history.history[0].deductions[0], {
    key: '养老保险',
    mode: 'baseRate',
    rate: 8,
    amountCents: 0,
  })
  assert.equal(history.history[1].baseCents, 500000)

  const recalculated = await call('payroll/generate', { month: '2026-11' })
  assert.equal(recalculated.rows[0].gross, '10000.00')
  assert.equal(recalculated.rows[0].net, '8920.00')

  const removed = await call('payroll/runs/' + generated.id + '/adjust/remove', {
    employeeId: contact.id,
    key: '绩效奖金',
  })
  assert.equal(removed.row.gross, '9500.00')
  assert.equal(removed.row.net, '8420.00')

  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-11',
    method: 'fixed',
    base: '6000',
    incomes: [
      { key: '交通补贴', amount: '100' },
      { key: '交通补贴', amount: '200' },
    ],
  }, 400)
  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-11',
    method: 'fixed',
    base: '6000',
    incomes: [{ key: '基本工资', amount: '100' }],
  }, 400)
  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-11',
    method: 'fixed',
    base: '6000',
    deductions: [{ key: '养老保险', mode: 'baseRate', rate: 0 }],
  }, 400)
  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-11',
    method: 'fixed',
    base: '6000',
    deductions: [{ key: '养老保险', mode: 'baseRate', rate: 8.555 }],
  }, 400)

  await call('payroll/runs/' + generated.id + '/lock', {})
  assert.equal((await call('payroll/runs/' + generated.id)).status, 'locked')
  await call('payroll/runs/' + generated.id + '/adjust', {
    employeeId: contact.id,
    key: '绩效奖金',
    amount: '100',
    reason: '锁定后应拒绝',
  }, 400)
  await call('payroll/runs/' + generated.id + '/adjust/remove', {
    employeeId: contact.id,
    key: '绩效奖金',
  }, 400)

  const used = await call('payroll/runs/' + generated.id + '/use', {})
  assert.equal(used.count, 1)
  assert.equal(used.month, '2026-11')
  const { employees, meta } = await call('employees')
  assert.equal(employees.length, 1)
  assert.equal(employees[0].total, '8420.00')
  assert.match(meta.source, /薪资管理系统/)
  assert.equal(meta.batch.month, '2026-11')

  const check = await call('check')
  assert.equal(check.ok, true, JSON.stringify(check.issues))
  const approved = await call('batch', { revision: meta.batch.revision, approve: true })
  const job = await call('send', { ids: employees.map((e) => e.id), force: false, revision: approved.revision })
  for (let i = 0; i < 100 && (await call('job/' + job.jobId)).state === 'running'; i++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(sent, 1)
  assert.equal((await call('job/' + job.jobId)).state, 'done')

  const logList = await call('logs')
  const sentLog = logList.logs.find((l) => l.status === 'success' && l.email === 'jia@example.org')
  assert.ok(sentLog?.hasMail)
  assert.equal(sentLog.sent, undefined)
  const stored = await call('logs/' + sentLog.id + '/mail')
  assert.equal(stored.mail.to, 'jia@example.org')
  assert.match(stored.mail.subject, /2026年11月/)
  assert.ok(stored.mail.html.includes('测试甲'))
  assert.ok(stored.mail.text.includes('测试甲'))
  assert.ok(stored.mail.text.length > 20)
  assert.ok(stored.mail.items.some((i) => i.key === '实发总计' && i.value === '8420.00'))
  assert.equal(stored.mail.version, 1)
})
