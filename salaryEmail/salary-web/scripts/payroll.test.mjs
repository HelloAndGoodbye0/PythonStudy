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
    deductions: [
      { key: '养老保险', amount: '400' },
      { key: '医疗保险', amount: '100' },
      { key: '住房公积金', amount: '500' },
    ],
    note: '测试档案',
  })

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
  assert.equal(generated.rows[0].net, '6500.00')
  assert.equal(generated.reused, false)
  assert.equal((await call('payroll/generate', { month: '2026-11' })).reused, true)

  await call('payroll/runs/' + generated.id + '/adjust', {
    employeeId: contact.id,
    key: '绩效奖金',
    amount: '500',
    reason: '月度考核',
  })
  const adjusted = await call('payroll/runs/' + generated.id)
  assert.equal(adjusted.rows[0].net, '7000.00')

  const refreshed = await call('payroll/generate', { month: '2026-11' })
  assert.equal(refreshed.reused, true)
  assert.equal(refreshed.id, generated.id)
  assert.equal(refreshed.rows[0].net, '7000.00')

  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-11',
    method: 'fixed',
    base: '6000',
    position: '2000',
    allowance: '300',
    fullAttendance: '200',
    deductions: [
      { key: '养老保险', amount: '400' },
      { key: '医疗保险', amount: '100' },
      { key: '住房公积金', amount: '500' },
    ],
  })
  const recalculated = await call('payroll/generate', { month: '2026-11' })
  assert.equal(recalculated.rows[0].gross, '9000.00')
  assert.equal(recalculated.rows[0].net, '8000.00')

  const removed = await call('payroll/runs/' + generated.id + '/adjust/remove', {
    employeeId: contact.id,
    key: '绩效奖金',
  })
  assert.equal(removed.row.gross, '8500.00')
  assert.equal(removed.row.net, '7500.00')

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
  assert.equal(employees[0].total, '7500.00')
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
})
