import ExcelJS from 'exceljs'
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

function revision(id) {
  return { updatedAt: store.payrollRun(id).updatedAt }
}
function recalculate(run, options = {}) {
  return call('payroll/generate', { month:run.month, draftId:run.id, ...revision(run.id), ...options })
}

test('锁定出勤 → 生成工资条 → 调整锁定 → 载入发送', async () => {
  assert.equal((await call('auth/login', { password: 'payroll-secret' })).ok, false)
  assert.equal((await call('auth/login', { username:'hr', password: 'payroll-secret' })).ok, false)
  await call('auth/login', { username:'admin', password: 'payroll-secret' })

  const directory = await call('contacts')
  const withDepartment = await call('departments', { revision: directory.revision, name: '技术部' })
  const added = await call('contacts', {
    initialPassword: 'onboarding-1234',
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
      { key: '养老保险', mode: 'baseRate', personalBase:'5000', rate: 8 },
      { key: '医疗保险', amount: '100' },
      { key: '住房公积金', amount: '500' },
    ],
    note: '测试档案',
  })
  for (const personalBase of [undefined,'','0','-10','100.001']) {
    await call('payroll/profiles',{employeeId:contact.id,effectiveFrom:'2026-11',base:'5000',
      deductions:[{key:'个人缴费',mode:'baseRate',rate:8,personalBase}]},400)
  }
  const savedProfile = (await call('payroll/profiles')).profiles.find((p) => p.employeeId === contact.id)
  assert.deepEqual(savedProfile.incomes, [
    { key: '岗位工资', amountCents: 200000, absenceBase:true },
    { key: '津贴', amountCents: 30000, absenceBase:true },
    { key: '交通补贴', amountCents: 40000 },
    { key: '餐补', amountCents: 60000 },
  ])
  assert.deepEqual(savedProfile.deductions, [
    { key: '养老保险', mode: 'baseRate', personalBaseCents:500000, rate: 8, amountCents: 0 },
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
          worked: 9450,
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
  assert.deepEqual(await call('payroll/progress'),[{month:'2026-11',version:1,total:1,sent:0,issues:0}])
  assert.equal(generated.status, 'draft')
  assert.equal(generated.version, 1)
  assert.equal(generated.rows[0].gross, '8500.00')
  assert.equal(generated.rows[0].net, '7500.00')
  assert.equal(generated.reused, false)
  assert.equal((await recalculate(generated)).reused, true)

  for (const key of ['应发合计', '扣款合计', '实发总计']) {
    const rejected = await call('payroll/runs/' + generated.id + '/adjust', {
    ...revision(generated.id),
      employeeId: contact.id,
      key,
      amount: '100',
      reason: '验证系统字段保护',
    }, 400)
    assert.match(rejected.error, /工资条系统字段/)
  }
  await call('payroll/runs/' + generated.id + '/adjust', {
    ...revision(generated.id),
    employeeId: contact.id,
    key: '绩效奖金',
    amount: '500',
    reason: '月度考核',
  })
  const adjusted = await call('payroll/runs/' + generated.id)
  const exportPath = 'payroll/runs/' + generated.id + '/export'
  async function download(query = '') {
    const response = await fetch(base + exportPath + query, { headers: { cookie } })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /no-store/)
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(Buffer.from(await response.arrayBuffer()))
    return book.getWorksheet('工资明细')
  }
  const draftSheet = await download('?updatedAt=' + encodeURIComponent(adjusted.updatedAt))
  assert.match(draftSheet.getCell('A1').value, /2026-11.*草稿/)
  const exported = key => draftSheet.getRow(4).getCell(draftSheet.getRow(3).values.indexOf(key)).value
  assert.equal(exported('绩效奖金'), 500)
  assert.equal(exported('养老保险'), 400)
  assert.equal(exported('实发总计'), 8000)
  await call(exportPath+'?employeeId=missing',undefined,404)
  await call(exportPath+'?updatedAt=old',undefined,409)
  const exportAudit = async () => (await call('audit')).entries.filter(a => a.action.startsWith('导出工资条'))
  const draftExports = await exportAudit()
  assert.ok(draftExports.some(a => a.action.includes('整月') && a.action.includes('成功')), '整月导出应写入操作记录')
  assert.ok(draftExports.some(a => a.action.includes('失败（没有可导出的员工工资条）')))
  assert.ok(draftExports.some(a => a.action.includes('失败（工资条已更新')))
  assert.equal(adjusted.rows[0].net, '8000.00')

  const refreshed = await recalculate(generated)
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
      { key: '养老保险', mode: 'baseRate', personalBase:'5000', rate: 8 },
      { key: '医疗保险', amount: '100' },
      { key: '住房公积金', amount: '500' },
    ],
  })
  const history = await call('payroll/profiles/' + contact.id + '/history')
  assert.equal(history.history.length, 2)
  assert.equal(history.history[0].baseCents, 600000)
  assert.equal(history.history[0].incomes.length, 4)
  assert.deepEqual(history.history[0].deductions[0], {
    key: '养老保险',
    mode: 'baseRate',
    personalBaseCents:500000,
    rate: 8,
    amountCents: 0,
  })
  assert.equal(history.history[1].baseCents, 500000)

  const recalculated = await recalculate(generated)
  assert.equal(recalculated.rows[0].gross, '10000.00')
  assert.equal(recalculated.rows[0].net, '9000.00')

  const removed = await call('payroll/runs/' + generated.id + '/adjust/remove', {
    ...revision(generated.id),
    employeeId: contact.id,
    key: '绩效奖金',
  })
  assert.equal(removed.row.gross, '9500.00')
  assert.equal(removed.row.net, '8500.00')

  await call(
    'payroll/profiles',
    {
      employeeId: contact.id,
      effectiveFrom: '2026-11',
      method: 'fixed',
      base: '6000',
      incomes: [
        { key: '交通补贴', amount: '100' },
        { key: '交通补贴', amount: '200' },
      ],
    },
    400,
  )
  await call(
    'payroll/profiles',
    {
      employeeId: contact.id,
      effectiveFrom: '2026-11',
      method: 'fixed',
      base: '6000',
      incomes: [{ key: '基本工资', amount: '100' }],
    },
    400,
  )
  await call(
    'payroll/profiles',
    {
      employeeId: contact.id,
      effectiveFrom: '2026-11',
      method: 'fixed',
      base: '6000',
      deductions: [{ key: '养老保险', mode: 'baseRate', rate: 0 }],
    },
    400,
  )
  await call(
    'payroll/profiles',
    {
      employeeId: contact.id,
      effectiveFrom: '2026-11',
      method: 'fixed',
      base: '6000',
      deductions: [{ key: '养老保险', mode: 'baseRate', rate: 8.555 }],
    },
    400,
  )

  // 同一份工资条的制单账号不可复核，个人授权优先于部门。
  await call('payroll/review-setting',{enabled:true})
  const lockPath = 'payroll/runs/'+generated.id+'/lock'
  await call(lockPath,revision(generated.id),400)
  assert.equal((await call('payroll/runs/'+generated.id)).canLock,false)
  const adminSession = cookie
  const setPerson = async (changes) => {
    const directory = await call('contacts')
    const original = directory.contacts.find(c=>c.id===contact.id)
    return call('contacts',{...original,revision:directory.revision,...changes})
  }
  await setPerson({accessOverride:'finance'})
  await call('auth/login',{username:contact.empNo,password:'onboarding-1234'})
  assert.equal((await call('auth/state')).role,'finance')
  await call('audit',undefined,403)
  await call('payroll/review-setting',{enabled:false},403)
  assert.equal((await call('payroll/runs/'+generated.id)).canLock,true)
  await call(lockPath,revision(generated.id))
  await download()
  cookie=adminSession
  assert.equal(store.payrollRun(generated.id).reviewer,contact.id)
  await setPerson({accessOverride:''})
  await call('payroll/review-setting',{enabled:false})
  const individual = await download('?employeeId=' + encodeURIComponent(contact.id))
  assert.match(individual.getCell('A1').value, /已锁定/)
  assert.equal(individual.getCell('A4').value, 'P001')
  assert.equal(individual.rowCount, 4)
  assert.ok((await exportAudit()).some(a => a.action.includes('个人 P001') && a.action.includes('成功 · 1 行')), '个人导出应写入操作记录')
  assert.equal((await call('payroll/runs/' + generated.id)).status, 'locked')
  await call(
    'payroll/runs/' + generated.id + '/adjust',
    {
      employeeId: contact.id,
      key: '绩效奖金',
      amount: '100',
      reason: '锁定后应拒绝',
    },
    409,
  )
  await call(
    'payroll/runs/' + generated.id + '/adjust/remove',
    {
      employeeId: contact.id,
      key: '绩效奖金',
    },
    409,
  )

  const usePath='payroll/runs/'+generated.id+'/use'
  await setPerson({email:'changed@example.org'})
  const changedRun = await call('payroll/runs/'+generated.id)
  assert.equal(changedRun.emailChanges[0].before,'jia@example.org')
  assert.equal(changedRun.emailChanges[0].after,'changed@example.org')
  await call(usePath,{},409)
  await call(usePath,{confirmedChanges:changedRun.emailChanges.map(c=>({...c,after:'other@example.org'}))},409)
  await call(usePath,{confirmedChanges:changedRun.emailChanges})
  const audit = (await call('audit')).entries
  assert.ok(audit.some(a=>a.action.includes('邮箱变更') && a.action.includes('P001')))
  assert.ok(audit.some(a=>a.action.includes('权限') && a.action.includes('finance')))
  assert.ok(audit.some(a=>a.action.includes('复核锁定') && a.actor.includes('P001')))
  const downloads = audit.filter(a=>a.action.startsWith('导出工资条 '))
  assert.equal(downloads.length,5)
  assert.ok(downloads.some(a=>a.actor.includes('P001') && a.role==='finance' && /已锁定.*整月.*成功/.test(a.action)))
  assert.ok(downloads.some(a=>a.role==='admin' && /个人.*P001.*成功/.test(a.action)))
  const lockedAudit = audit.find(a => a.action.includes('复核锁定'))
  assert.equal(lockedAudit.role, 'finance', '调岗后历史记录仍保留写入时的角色')
  assert.match(lockedAudit.actor, /^P001 /, '操作人应显示工号姓名快照')
  assert.ok(!JSON.stringify(audit).includes('changed@example.org'))
  await setPerson({email:'jia@example.org'})
  assert.ok((await call('check')).issues.some(i=>i.text.includes('邮箱')))
  const used = await call(usePath, {})
  assert.equal(used.count, 1)
  assert.equal(used.month, '2026-11')
  const { employees, meta } = await call('employees')
  assert.equal(employees.length, 1)
  assert.equal(employees[0].total, '8500.00')
  assert.match(meta.source, /薪资管理系统/)
  assert.equal(meta.batch.month, '2026-11')

  await setPerson({accessOverride:'finance'})
  await call('auth/login',{username:contact.empNo,password:'onboarding-1234'})
  await call('test-slip',{id:employees[0].id,revision:meta.batch.revision,to:process.env.SMTP_USER,confirmed:true})
  assert.equal(sent,1)
  sent=0 // 后续断言只计正式发送
  cookie=adminSession
  await setPerson({accessOverride:''})
  const mailAudit=(await call('audit')).entries.filter(e=>e.action.includes('测试工资条'))
  assert.equal(mailAudit.length,1)
  assert.equal(mailAudit[0].role,'finance')
  assert.ok(mailAudit[0].actor.includes(contact.empNo))
  assert.ok(!JSON.stringify(mailAudit).includes(process.env.SMTP_USER))
  const check = await call('check')
  assert.equal(check.ok, true, JSON.stringify(check.issues))
  const approved = await call('batch', { revision: meta.batch.revision, approve: true })
  // 在批次确认后变更生效月工资，手动发送前需要再次核对。
  const snapshot=store.payrollProfiles().find(p=>p.employeeId===contact.id && p.effectiveFrom==='2026-11')
  await call('payroll/profiles',{employeeId:contact.id,effectiveFrom:'2026-11',method:'fixed',base:'9700'})
  await call('send',{ids:employees.map(e=>e.id),revision:approved.revision,force:true},400)
  assert.equal(sent,0)
  store.savePayrollProfile(snapshot)
  const job = await call('send', {
    ids: employees.map((e) => e.id),
    force: false,
    revision: approved.revision,
  })
  for (let i = 0; i < 100 && (await call('job/' + job.jobId)).state === 'running'; i++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(sent, 1)
  assert.equal((await call('job/' + job.jobId)).state, 'done')

  const reloadedSameRun = await call('payroll/runs/' + generated.id + '/use', {})
  assert.equal(reloadedSameRun.count, 1)
  const afterReload = await call('employees')
  assert.equal(afterReload.meta.batch.id, meta.batch.id)
  assert.equal(afterReload.employees[0].lastStatus, 'success')
  assert.equal((await call('history')).batches.filter((b) => b.id === meta.batch.id).length, 1)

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
  assert.ok(stored.mail.items.some((i) => i.key === '实发总计' && i.value === '8500.00'))
  assert.equal(stored.mail.version, 1)
  const progress = async () => (await call('payroll/progress')).find(row => row.month === '2026-11')
  const delivery = { ...sentLog, id: crypto.randomUUID(), status: 'failed', error: '重发失败' }
  store.record(delivery)
  assert.equal((await progress()).sent, 1)
  assert.equal((await progress()).issues, 0)
  assert.equal((await call('employees')).employees[0].lastStatus, 'success')
  store.record({ ...delivery, status: 'unknown', error: '超时' })
  assert.equal((await progress()).issues, 1)
  assert.equal((await call('employees')).employees[0].lastStatus, 'unknown')
  await call('reconcile', { batchId: delivery.batchId, logId: delivery.id, status: 'success' })
  const confirmed = (await call('employees')).employees[0]
  assert.equal(confirmed.lastStatus, 'success')
  assert.ok(confirmed.lastReconciledAt)
  assert.equal(confirmed.lastError, undefined)
  assert.equal((await progress()).sent, 1)
  assert.equal(store.logs[0].error, '超时')
  const path = 'payroll/runs/' + generated.id
  assert.equal(meta.batch.payrollId, generated.id)
  const events = (await call(path)).adjustmentsLog
  assert.deepEqual(
    events.map((e) => [e.beforeCents, e.amountCents]),
    [
      [0, 50000],
      [50000, 0],
    ],
  )
  await call('batch', { revision: approved.revision, month: '2026-11', version: 2, type: '月度工资' }, 400)
  await call('payroll/profiles', {
    employeeId: contact.id,
    effectiveFrom: '2026-12',
    method: 'fixed',
    base: '9000',
  })
  assert.equal((await call(path)).blocked,'','未来月份调薪不影响当月')
  const priorProfile=store.payrollProfiles().find(p=>p.employeeId===contact.id && p.effectiveFrom==='2026-11')
  await call('payroll/profiles',{employeeId:contact.id,effectiveFrom:'2026-11',method:'fixed',base:'9800'})
  assert.match((await call(path)).blocked,/测试甲.*8500.00.*9800.00/)
  await call(path+'/use',{},400)
  assert.equal((await call('check')).ok,false)
  store.savePayrollProfile(priorProfile)
  const newer = await call('payroll/generate', { month: '2026-11', newVersion: true })
  assert.equal(newer.rows[0].profile.baseCents, 600000)
  await call('payroll/generate', { month: newer.month, newVersion: true }, 409)
  await call('payroll/generate', { month: newer.month }, 409)
  const latestDraft = { ...newer, id:crypto.randomUUID(), version:newer.version+1 }
  delete latestDraft.reused
  store.savePayrollRun(latestDraft)
  await call('payroll/runs/' + newer.id + '/adjust', {
    ...revision(newer.id),
    employeeId: contact.id, key: '版本调整', amount: '100', reason: '验证指定草稿',
  })
  const stale = { updatedAt:newer.updatedAt }
  for (const action of ['adjust','adjust/remove','lock']) {
    await call('payroll/runs/'+newer.id+'/'+action, stale, 409)
    await call('payroll/runs/'+newer.id+'/'+action, {}, 409)
  }
  await call('payroll/generate',{month:newer.month,draftId:newer.id,...stale},409)
  const recalculatedDraft = await recalculate(newer)
  assert.equal(recalculatedDraft.id, newer.id)
  assert.equal(recalculatedDraft.rows[0].adjustments[0].key, '版本调整')
  const { reused: _, ...untouchedDraft } = latestDraft
  assert.deepEqual(await call('payroll/runs/' + latestDraft.id), { ...untouchedDraft, blocked: '', emailChanges:[], canLock:true })
  assert.match((await call('payroll/generate', { month: '2026-11', draftId: generated.id }, 409)).error, /锁定/)
  await call('payroll/runs/' + newer.id + '/lock', revision(newer.id))
  const deleteRun = (row, status) => call('payroll/runs/' + row.id + '?updatedAt=' + encodeURIComponent(row.updatedAt), undefined, status, 'DELETE')
  await deleteRun(newer, 409)
  await deleteRun({ ...latestDraft, updatedAt:'stale' }, 409)
  assert.equal((await call('payroll/runs/' + latestDraft.id)).status, 'draft')
  await deleteRun(latestDraft, 200)
  await deleteRun(latestDraft, 404)
  const following = await call('payroll/generate', {month:newer.month,newVersion:true})
  assert.equal(following.version, latestDraft.version + 1)
  await deleteRun(following, 200)
  assert.equal((await call('payroll/runs/' + newer.id)).status, 'locked')
  assert.equal((await call('payroll/runs/' + generated.id)).status, 'locked')
  assert.ok((await call('audit')).entries.some(entry => entry.action.includes(latestDraft.id)))
  await call(path + '/use', {}, 400)
  await call('send', { revision: approved.revision, ids: [employees[0].id], force: true }, 400)
  await call('attendance/2026-11', { version: 1, action: 'unlock', reason: '复核' })
  await call('payroll/runs/' + newer.id + '/use', {}, 400)
  assert.equal(sent, 1)
})

test('部分出勤、独立折算、零应出勤和单价计薪', async () => {
  const { calculateRow } = await import('../shared/salary.ts')
  const profile = {
    baseCents: 10000,
    positionCents: 0,
    allowanceCents: 0,
    fullAttendanceCents: 0,
    deductions: [],
    incomes: [{ key: '餐补', amountCents: 2000, method: 'fixed' }],
  }
  const calc = (method, expected = 2) =>
    calculateRow({
      profile: { ...profile, method },
      attendance: { expected, present: 1, worked: 240, absent: 0, pending: 0 },
      standardMinutes: 480,
      adjustments: [],
    }).grossCents
  assert.throws(() => calc('fixed', 0), /应出勤/)
  assert.equal(calc('days'), 7000)
  assert.equal(calc('hours'), 4500)
  assert.equal(calc('daily'), 12000)
  assert.equal(calc('hourly'), 42000)
  profile.incomes = [{ key: '奖金', rate: 10, amountCents: 0 }]
  assert.equal(calc('hours'), 2750)
})

test('考勤扣款规则按计量依据计算并写入工资条', async () => {
  const { calculateAttendancePenalties, normalizePenaltyRules } = await import('../shared/attendancePenalty.ts')
  const { calculateRow } = await import('../shared/salary.ts')
  const rules = normalizePenaltyRules({
    items: [
      { key: '迟到扣款', enabled: true, basis: 'lateCount', free: 1, step: 1, amountCents: 2000, capCents: 3000 },
      { key: '早退扣款', enabled: true, basis: 'earlyMinutes', free: 0, step: 30, amountCents: 1000, capCents: 0 },
      { key: '缺卡扣款', enabled: true, basis: 'missedCount', free: 0, step: 1, amountCents: 1500, capCents: 0 },
    ],
  }, 'test-rule', '2026-12-22')
  const penalties = calculateAttendancePenalties(
    { late: 60, lateCount: 3, early: 45, earlyCount: 1, missedCount: 2 },
    rules,
  )
  assert.deepEqual(penalties.map((p) => [p.key, p.cents]), [
    ['迟到扣款', 3000],
    ['早退扣款', 2000],
    ['缺卡扣款', 3000],
  ])
  const result = calculateRow({
    profile: {
      method: 'fixed',
      baseCents: 100000,
      fullAttendanceCents: 0,
      incomes: [],
      deductions: [],
    },
    attendance: {
      expected: 21,
      present: 21,
      worked: 9450,
      absent: 0,
      late: 60,
      lateCount: 3,
      early: 45,
      earlyCount: 1,
      missedCount: 2,
      pending: 0,
    },
    standardMinutes: 450,
    adjustments: [],
    penaltyRules: rules,
  })
  assert.equal(result.deductionCents, 8000)
  assert.match(result.items.find((i) => i.key === '迟到扣款').note, /迟到次数 3/)
  assert.match(result.items.find((i) => i.key === '备注').value, /迟到 3 次 \/ 共 60 分钟；缺勤 0 分钟/)
  assert.doesNotMatch(result.items.find((i) => i.key === '备注').value, /计薪方式/)
})

test('扣款规则支持制度默认和阶梯区间', async () => {
  const {
    calculateAttendancePenalties,
    defaultPenaltyRules,
    normalizePenaltyRules,
  } = await import('../shared/attendancePenalty.ts')
  const defaults = defaultPenaltyRules('default-rule', '2026-12-22')
  assert.equal(defaults.items[0].mode, 'progressiveRate')
  assert.equal(defaults.items[0].basis, 'lateMinutes')
  assert.equal(defaults.items[0].free, 0)
  assert.deepEqual(defaults.items[0].tiers.map((t) => t.rateCents), [0, 250, 500, 750])
  assert.equal(defaults.items[1].mode, 'eventCount')
  assert.equal(defaults.items[1].free, 10)
  assert.equal(defaults.items[2].mode, 'perDuration')
  assert.equal(defaults.items[4].mode, 'hourly')

  const tiered = normalizePenaltyRules({
    items: [{
      key: '迟到扣款',
      enabled: true,
      mode: 'tiered',
      free: 0,
      tiers: [
        { from: 0, amountCents: 1000 },
        { from: 30, amountCents: 2000 },
        { from: 60, amountCents: 5000 },
      ],
    }],
  }, 'tier-rule', '2026-12-22')
  const calc = (late) => calculateAttendancePenalties(
    { late, lateCount: 1, early: 0, earlyCount: 0, missedCount: 0 },
    tiered,
  )[0]
  assert.equal(calc(20).cents, 1000)
  assert.equal(calc(45).cents, 2000)
  assert.equal(calc(75).cents, 5000)
  assert.match(calc(45).note, /30-59分钟/)
})

test('制度示例：迟到 64 分钟按分段费率加次数条款共扣 430 元', async () => {
  const { calculateAttendancePenalties, defaultPenaltyRules } = await import('../shared/attendancePenalty.ts')
  const rules = defaultPenaltyRules('policy-example', '2026-12-22')
  const penalties = calculateAttendancePenalties(
    {
      late: 64,
      lateCount: 8,
      lateEvents: [5, 6, 5, 11, 18, 7, 6, 6],
      early: 0,
      earlyCount: 0,
      missedCount: 0,
      absent: 0,
    },
    rules,
  )
  assert.deepEqual(penalties.map((p) => [p.key, p.cents]), [
    ['迟到扣款', 23000],
    ['迟到次数附加扣款', 20000],
  ])
  assert.match(penalties[0].note, /累计迟到 64 分钟/)
  assert.match(penalties[1].note, /超出 10 分钟后 6 次/)

  const legacy = calculateAttendancePenalties(
    { late: 64, lateCount: 8, early: 0, earlyCount: 0, missedCount: 0, absent: 0 },
    rules,
  )
  assert.equal(legacy.find((p) => p.key === '迟到次数附加扣款')?.cents, 20000)
  assert.match(legacy.find((p) => p.key === '迟到次数附加扣款').note, /按平均分钟估算/)
})

test('考勤扣款规则随锁定快照进入工资条', async () => {
  await call('auth/login', { username:'admin', password: 'payroll-secret' })
  const { normalizePenaltyRules } = await import('../shared/attendancePenalty.ts')
  const contacts = (await call('contacts')).contacts
  const person = contacts.find((c) => c.empNo === 'P001')
  assert.ok(person)
  const month = '2027-01'
  const rules = normalizePenaltyRules({
    items: [
      { key: '迟到扣款', enabled: true, basis: 'lateCount', free: 0, step: 1, amountCents: 2000, capCents: 3000 },
      { key: '缺卡扣款', enabled: true, basis: 'missedCount', free: 0, step: 1, amountCents: 1500, capCents: 0 },
    ],
  }, 'penalty-2027-01', new Date().toISOString())
  store.saveAttendancePenaltyRules(rules)
  store.saveAttendance(month, {
    month,
    people: [{ id: person.id, empNo: person.empNo, name: person.name, department: person.department }],
    rules: structuredClone(defaults),
    penaltyRules: rules,
    calendar: {},
    punches: [],
    resolutions: [],
    events: [],
    version: 1,
    locked: new Date().toISOString(),
    snapshot: {
      daily: [],
      summary: [{
        id: person.id,
        empNo: person.empNo,
        name: person.name,
        department: person.department,
        expected: 21,
        present: 21,
        worked: 9450,
        absent: 0,
        late: 60,
        lateCount: 3,
        early: 0,
        earlyCount: 0,
        missedCount: 2,
        pending: 0,
      }],
      pending: 0,
    },
  })
  const run = await call('payroll/generate', {
    month,
    excluded: contacts.filter((c) => c.active && c.id !== person.id).map((c) => c.id),
  })
  assert.equal(run.penaltyRules.revision, 'penalty-2027-01')
  assert.equal(run.rows[0].items.find((i) => i.key === '迟到扣款').value, '30.00')
  assert.equal(run.rows[0].items.find((i) => i.key === '缺卡扣款').value, '30.00')
})

test('考勤扣款规则为公司统一配置，新月份自动沿用', async () => {
  await call('auth/login', { username:'admin', password: 'payroll-secret' })
  const first = await call('attendance/2027-02')
  const second = await call('attendance/2027-03')
  assert.equal(second.period.penaltyRules.revision, first.period.penaltyRules.revision)

  const saved = await call('attendance/2027-02', {
    version: first.period.version,
    action: 'penaltyRules',
    rules: {
      items: [
        { key: '缺卡扣款', enabled: true, basis: 'missedCount', free: 0, step: 1, amountCents: 1234, capCents: 0 },
      ],
    },
  })
  assert.notEqual(saved.period.penaltyRules.revision, first.period.penaltyRules.revision)
  const inherited = await call('attendance/2027-03')
  assert.equal(inherited.period.penaltyRules.revision, saved.period.penaltyRules.revision)
  assert.equal(inherited.period.penaltyRules.items.find((i) => i.key === '缺卡扣款').amountCents, 1234)
  assert.equal(inherited.period.version, second.period.version)
})

test('未参与算薪名单需确认，锁定前再次核对', async () => {
  await call('auth/login', { username:'admin', password: 'payroll-secret' })
  const dir = await call('contacts')
  const added = await call('contacts', {
    initialPassword: 'onboarding-1234',
    revision: dir.revision,
    name: '范围乙',
    empNo: 'P002',
    email: 'two@example.org',
    department: '技术部',
    active: true,
  })
  const p = store.attendance('2026-11')
  const snapshot = store.payrollRuns('2026-11')[0].rows[0]
  p.snapshot = { daily: [], pending: 0, summary: [{ ...p.people[0], ...snapshot.attendance }] }
  p.locked = new Date().toISOString()
  p.version++
  store.saveAttendance(p.month, p)
  const body = { month: p.month, newVersion: true }
  await call('payroll/generate', body, 400)
  const run = await call('payroll/generate', {
    ...body,
    excluded: [added.contacts.find((c) => c.empNo === 'P002').id],
  })
  assert.deepEqual(run.excluded, ['P002 范围乙'])
  await call('contacts', {
    revision: added.revision,
    initialPassword: 'onboarding-1234',
    name: '范围丙',
    empNo: 'P003',
    email: 'three@example.org',
    department: '技术部',
    active: true,
  })
  await call('payroll/runs/' + run.id + '/lock', revision(run.id), 400)
  await call('payroll/runs/'+run.id+'?updatedAt='+encodeURIComponent(run.updatedAt),undefined,200,'DELETE')
})

test('公司社保按月继承，个人按险种例外，旧扣款不重复，旧草稿需重算',async()=>{
  const endpoint='payroll/insurance'
  const month='2026-11'
  const rules=[{key:'养老保险',base:5000,rate:8},{key:'医疗保险',base:5000,rate:2},{key:'失业保险',base:5000,rate:0.5}]
  await call(endpoint,{month,rules:[{...rules[0],rate:-1}]},400)
  await call(endpoint,{month,rules:[rules[0],rules[0]]},400)
  const [saved]=await call(endpoint,{month:'2026-10',rules})
  const contacts=(await call('contacts')).contacts
  const body={month,excluded:contacts.filter(c=>c.empNo!=='P001').map(c=>c.id)}
  const run=await call('payroll/generate',{...body,newVersion:true})
  const fees=r=>Object.fromEntries(r.rows[0].profile.deductions.map(d=>[d.key,d.amountCents]))
  assert.equal(fees(run)['养老保险'],40000)
  assert.equal(run.rows[0].profile.deductions.filter(d=>d.key==='养老保险').length,1)
  assert.equal(fees(run)['失业保险'],2500)
  await call(endpoint,{month:'2026-10',rules},400)
  await call(endpoint,{month:'2026-10',revision:saved.revision,rules:[{...rules[0],rate:9},...rules.slice(1)]})
  await call('payroll/runs/'+run.id+'/lock',revision(run.id),400)
  const employeeId=run.rows[0].employeeId
  const data={employeeId,effectiveFrom:month,base:'6000',insurance:[{key:'养老保险',base:6000},{key:'医疗保险',rate:1.5},{key:'失业保险',skip:true}]}
  await call('payroll/profiles',data)
  const next=await recalculate(run,body)
  assert.deepEqual(fees(next),{'养老保险':54000,'医疗保险':7500})
  await call('payroll/runs/'+next.id+'/lock',revision(next.id))
  await call(endpoint,{month,rules:[]})
  const obsolete = await call('payroll/runs/'+next.id)
  assert.deepEqual(fees(obsolete),fees(next))
  assert.match(obsolete.blocked,/公司扣款/)
  await call('payroll/runs/'+next.id+'/use',{},400)
})

test('自定义扣款支持金额、比例、个人覆盖及同名替换',async()=>{
 const {validateRules,applyPolicy}=await import('../shared/insurance.ts')
 const rules=validateRules([{key:'住宿费',amount:120.55},{key:'住房公积金',base:5000,rate:7}])
 const policy={month:'2026-11',rules}
 const p={deductions:[{key:'住房公积金',amountCents:10000}]}
 assert.deepEqual(applyPolicy(p,policy).map(x=>x.amountCents),[12055,35000])
 const insurance=validateRules([{key:'住宿费',amount:60},{key:'住房公积金',base:6000}],true)
 assert.deepEqual(applyPolicy({...p,insurance},policy).map(x=>x.amountCents),[6000,42000])
 assert.throws(()=>validateRules([{key:'扣款合计',amount:1}]))
 assert.throws(()=>validateRules([{key:'餐费',amount:-1}]))
 assert.throws(()=>validateRules([...rules,rules[0]]))
})

test('旧岗位工资和津贴转换为可选收入，缺勤基数与折算结果不变',async()=>{
 const {calculateRow,normalizeProfile}=await import('../shared/salary.ts')
 const old={method:'fixed',baseCents:500000,positionCents:200000,allowanceCents:30000,incomes:[{key:'交通补贴',amountCents:20000}],deductions:[]}
 const calc=profile=>calculateRow({profile,attendance:{expected:20,present:19,worked:9120,absent:480,pending:0,lateCount:0,earlyCount:0},standardMinutes:480,adjustments:[]})
 const migrated=normalizeProfile(old)
 assert.equal(migrated.positionCents,undefined)
 assert.equal(migrated.allowanceCents,undefined)
 assert.deepEqual(normalizeProfile(migrated),migrated)
 assert.equal(old.positionCents,200000)
 assert.equal(calc(migrated).grossCents,750000)
 assert.equal(calc(migrated).deductionCents,36500)
 assert.equal(calc({...migrated,method:'days'}).netCents,712500)
 assert.equal(calc({...migrated,method:'hours'}).netCents,712500)
 assert.equal(calc({...migrated,incomes:[]}).deductionCents,25000)
 assert.equal(calc({...migrated,incomes:[]}).items.some(i=>['岗位工资','津贴'].includes(i.key)),false)
 assert.equal(normalizeProfile({...old,positionCents:0,allowanceCents:0}).incomes.length,1)
})

test('比例扣款必须使用个人基数，未配置时不取基本工资兜底',async()=>{
  const {calculateRow}=await import('../shared/salary.ts')
  const calc=(method,personalBaseCents)=>calculateRow({
    profile:{method,baseCents:800000,positionCents:0,allowanceCents:0,fullAttendanceCents:0,incomes:[],
      deductions:[{key:'个人缴费',mode:'baseRate',rate:8,personalBaseCents,amountCents:0}]},
    attendance:{expected:20,present:10,worked:4800,absent:0,pending:0},standardMinutes:480,adjustments:[]})
  for(const method of ['fixed','hours','days','daily','hourly'])assert.equal(calc(method,500000).deductionCents,40000)
  assert.throws(()=>calc('fixed'),/个人基数/)
})

test('工资表导出合并不同员工的动态列，收入扣款同名时各自合计', async () => {
  const { payrollWorkbook } = await import('../server/src/payrollWorkbook.ts')
  const row = (empNo, key) => ({
    empNo, name:'测试', department:'财务', gross:'100.00', deduction:'5.00', net:'95.00',
    items:[{key,value:'100.00'},{key:'应发合计'},{key:'减'},{key:'津贴',value:'5.00'},{key:'扣款合计'}],
  })
  const rows = [row('001','津贴'),row('002','补助')]
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await payrollWorkbook({month:'2026-11',version:1,status:'draft'},rows))
  const sheet=book.worksheets[0]
  assert.equal(sheet.getCell('A4').value,'001')
  assert.deepEqual(sheet.getRow(5).values.slice(4),[0,100,100,5,5,95])
  assert.deepEqual(sheet.getRow(6).values.slice(4),[100,100,200,10,10,190])
})

test('个人权限独立于部门，调岗保留且撤权立即生效', async () => {
  await call('auth/login', {username:'admin', password:'payroll-secret'})
  const create = async (department, empNo, accessOverride) => {
    let directory = await call('contacts')
    directory = await call('departments', {revision:directory.revision, name:department})
    const details = {revision:directory.revision, empNo, name:empNo, department, accessOverride, active:true, email:empNo+'@example.org'}
    await call('contacts',{...details,initialPassword:'short'},400)
    directory = await call('contacts',{...details,initialPassword:'personal-te1234'})
    const employee = directory.contacts.find(c => c.empNo === empNo)
    assert.equal(Object.hasOwn(employee,'initialPassword'),false)
    const login = await call('contacts/'+employee.id+'/login')
    assert.equal(login.username,empNo)
    assert.equal(login.enabled,true)
    return employee
  }
  const hr = await create('人事部', 'HR001','hr')
  const finance = await create('财务部', 'FIN001','finance')
  const admin = cookie
  assert.equal('departmentDefaults' in (await call('contacts')),false)
  assert.equal('roles' in (await call('departments/reviewers')),false)
  const unchanged = await call('contacts')
  await call('contacts',{...finance,revision:unchanged.revision,accessOverride:'admin'},400)
  const removed = await fetch(base+'departments/access',{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify({department:'人事部',role:'finance'})})
  assert.equal(removed.status,404)

  await call('auth/login',{username:'HR001',password:'personal-te1234'})
  const hrState = await call('auth/state')
  assert.equal(hrState.role,'hr')
  assert.equal(hrState.employeeId,hr.id)
  const directory = await call('contacts')
  await call('contacts',{...hr,department:'财务部',revision:directory.revision},403)
  const onboarding = {revision:directory.revision, department:'财务部', empNo:'HR-NEW-001',
    name:'人事新增员工', active:true, email:'hr-new-001@example.org'}
  await call('contacts',onboarding,400)
  await call('contacts',{...onboarding,accessOverride:'finance',department:'财务部',initialPassword:'hr-created-1234'},403)
  const hrCookie = cookie
  const created = await call('contacts',{...onboarding,initialPassword:'hr-created-1234'})
  const newEmployee = created.contacts.find(c=>c.empNo===onboarding.empNo)
  await call('contacts',{...newEmployee,revision:created.revision,initialPassword:'another-tes1234'},403)
  assert.equal((await call('auth/login',{username:onboarding.empNo,password:'hr-created-1234'})).ok,true)
  assert.equal((await call('auth/state')).role,'employee')
  cookie = hrCookie
  await call('payroll/runs',undefined,403)
  await call('history',undefined,403)
  await call('settings',undefined,403)
  await call('leave/requests',{from:'2026-11-10',to:'2026-11-10',startTime:'09:00',endTime:'11:00',type:'事假'},201)
  const mine = (await call('leave/requests')).requests.find(r=>r.employeeId===hr.id)
  assert.equal(mine.canReview,false)
  await call('leave/requests/'+mine.id,{action:'approve'},409)

  await call('auth/login',{username:'FIN001',password:'personal-te1234'})
  const financeCookie = cookie
  const financeState = await call('auth/state')
  assert.equal(financeState.role,'finance')
  assert.equal(financeState.employeeId,finance.id)
  await call('payroll/runs')
  await call('contacts',{},403)
  await call('attendance/2026-11',{},403)
  const history = await call('history')
  assert.ok(history.batches.length)
  await call('history/'+history.batches[0].id)
  await call('settings',undefined,403)
  assert.equal((await call('leave/requests')).requests.some(r=>r.employeeId===hr.id),false)
  assert.equal((await call('auth/login',{username:'finance',password:'finance-test'})).ok,false)

  cookie = admin
  const current = await call('contacts')
  const limited=await call('contacts',{...finance,accessOverride:'employee',revision:current.revision})
  cookie=financeCookie
  assert.equal((await call('auth/state')).role,'employee')
  await call('payroll/runs',undefined,403)
  cookie=admin
  const assigned=await call('contacts',{...finance,accessOverride:'finance',revision:limited.revision})
  await call('contacts',{...finance,department:'技术部',revision:assigned.revision})
  const beforeRename = await call('contacts')
  await call('departments',{revision:beforeRename.revision,previous:'财务部',name:'财务中心'})
  cookie=financeCookie
  assert.equal((await call('auth/state')).role,'finance')
  await call('payroll/runs')
  cookie=admin
  const latest=await call('contacts')
  await call('contacts',{...finance,department:'技术部',accessOverride:'employee',revision:latest.revision})
  cookie=financeCookie
  assert.equal((await call('auth/state')).role,'employee')
  await call('payroll/runs',undefined,403)
})

test('请假计薪按计薪方式只扣一次，带薪假可保留全勤奖', async () => {
  const { calculateRow } = await import('../shared/salary.ts')
  const { summarizeLeavePay } = await import('../shared/leavePay.ts')
  const date = '2025-09-01'
  const cases = [
    {method:'fixed', base:660000, full:6600, net:6450},
    {method:'days', base:660000, full:6600, net:6450},
    {method:'daily', base:30000, full:6600, net:6450},
    {method:'hours', base:660000, full:6600, net:6450},
    {method:'hourly', base:4000, full:6600, net:6450},
  ]
  for (const entry of cases) {
    const profile = {method:entry.method,baseCents:entry.base,fullAttendanceCents:20000,deductions:[],incomes:[]}
    const leave = {type:'病假', date, hours:7.5}
    const day = {date,work:true,worked:0}
    const attendance = {expected:22,present:21,worked:9450,absent:0,pending:0,leaveCount:1}
    const result = (percent, affectsFullAttendance) => calculateRow({
      profile,
      attendance: {...attendance,leavePay:summarizeLeavePay([leave],[day],1,{
        rules:[{type:'病假',percent,affectsFullAttendance}],
      },450)},
      adjustments:[],standardMinutes:450,
    })
    const paid = result(100,false)
    assert.equal(paid.netCents,(entry.full+200)*100,entry.method)
    const half = result(50,true)
    assert.equal(half.netCents,entry.net*100,entry.method)
    assert.equal(half.items.find(i=>i.key==='请假扣款')?.value,'150.00')
    assert.equal(result(0,true).netCents,630000,entry.method)
  }
  const partial = summarizeLeavePay([{type:'事假',date,hours:1}],[{date,work:true,worked:390}],1,{
    rules:[{type:'事假',percent:0,affectsFullAttendance:false}],
  },450)
  const partialDaily = calculateRow({
    profile:{method:'daily',baseCents:30000,fullAttendanceCents:0,incomes:[],deductions:[]},
    attendance:{expected:1,present:1,worked:390,absent:0,pending:0,leaveCount:1,leavePay:partial},
    adjustments:[],standardMinutes:450,
  })
  assert.equal(partialDaily.netCents,26000)
  assert.equal(partialDaily.items.find(i=>i.key==='请假扣款')?.value,'40.00')
})

test('旷工扣款不与非固定月薪的出勤折算重复扣减', async () => {
  const { calculateRow } = await import('../shared/salary.ts')
  const { defaultPenaltyRules } = await import('../shared/attendancePenalty.ts')
  const { defaults, analyze } = await import('../shared/attendance.ts')
  const penaltyRules = defaultPenaltyRules('absent-check', '2026-12-24')
  const centsOf = (result, key) => Math.round(Number(result.items.find(i => i.key === key)?.value ?? 0) * 100)
  const calc = (method, baseCents, attendance) => calculateRow({
    profile: { method, baseCents, fullAttendanceCents: 0, incomes: [], deductions: [] },
    attendance: {
      expected: 22, present: 22, worked: 22 * 480, absent: 0, pending: 0,
      lateCount: 0, earlyCount: 0, ...attendance,
    },
    adjustments: [],
    standardMinutes: 480,
    penaltyRules,
  })

  // 按工时 / 时薪折算：旷工分钟已从实到工时中扣掉，不再叠加旷工扣款
  const hoursHalf = calc('hours', 660000, {
    worked: 22 * 480 - 240, absent: 240, policyAbsent: 240, policyAbsentPartial: 240,
  })
  assert.equal(centsOf(hoursHalf, '旷工扣款'), 0)
  assert.equal(hoursHalf.netCents, 645000)

  const hourlyFull = calc('hourly', 4000, {
    present: 21, worked: 21 * 480, absent: 480, policyAbsent: 480, policyAbsentPartial: 0,
  })
  assert.equal(centsOf(hourlyFull, '旷工扣款'), 0)
  assert.equal(hourlyFull.netCents, 672000)

  // 按天 / 日薪折算：全天旷工已少算 1 天，不重复扣；半天旷工当天仍算到岗，单独扣半天工资
  const daysFull = calc('days', 660000, {
    present: 21, worked: 21 * 480, absent: 480, policyAbsent: 480, policyAbsentPartial: 0,
  })
  assert.equal(centsOf(daysFull, '旷工扣款'), 0)
  assert.equal(daysFull.netCents, 630000)

  const daysHalf = calc('days', 660000, {
    worked: 22 * 480 - 240, absent: 240, policyAbsent: 240, policyAbsentPartial: 240,
  })
  assert.equal(centsOf(daysHalf, '旷工扣款'), 15000)
  assert.equal(daysHalf.netCents, 645000)

  const dailyFull = calc('daily', 30000, {
    present: 21, worked: 21 * 480, absent: 480, policyAbsent: 480, policyAbsentPartial: 0,
  })
  assert.equal(centsOf(dailyFull, '旷工扣款'), 0)
  assert.equal(dailyFull.netCents, 630000)

  const dailyHalf = calc('daily', 30000, {
    worked: 22 * 480 - 240, absent: 240, policyAbsent: 240, policyAbsentPartial: 240,
  })
  assert.equal(centsOf(dailyHalf, '旷工扣款'), 15000)
  assert.equal(dailyHalf.netCents, 645000)

  // 固定月薪口径不变：缺勤扣薪排除制度旷工，由旷工扣款单独扣一次
  const fixedHalf = calc('fixed', 660000, {
    worked: 22 * 480 - 240, absent: 240, policyAbsent: 240, policyAbsentPartial: 240,
  })
  assert.equal(centsOf(fixedHalf, '缺勤扣薪'), 0)
  assert.equal(centsOf(fixedHalf, '旷工扣款'), 15000)
  assert.equal(fixedHalf.netCents, 645000)
  // 对月累计时长只取整一次，半分向上舍入，不能分别按两次半天舍入。
  assert.equal(centsOf(calc('daily', 32001, { policyAbsentPartial: 240 }), '旷工扣款'), 16001)
  assert.equal(centsOf(calc('daily', 32001, { policyAbsentPartial: 480 }), '旷工扣款'), 32001)
  assert.equal(centsOf(calc('fixed', 840000, { expected:21, present:21, worked:9840, policyAbsent:240, absent:240 }), '旷工扣款'), 20000)
  assert.equal(centsOf(calc('daily', 32000, { policyAbsentPartial:240 }), '旷工扣款'), 16000)

  // 考勤分析正确区分旷工半天与全天，人工核对后清零
  const period = (times, resolutions = []) => ({
    rules: structuredClone(defaults),
    calendar: {},
    month: '2026-12',
    people: [{ id: 'A', empNo: 'A1', name: '甲', department: '测试部' }],
    punches: times.map(time => ({ person: 'A', date: '2026-12-01', time, source: '测试' })),
    resolutions,
  })
  const day = analyze(period(['09:31', '14:00', '18:00']), '2026-12-31').summary[0]
  assert.equal(day.policyAbsent, 240)
  assert.equal(day.policyAbsentPartial, 240)
  const fullDay = analyze(period(['09:31']), '2026-12-31').summary[0]
  assert.equal(fullDay.policyAbsent, 480)
  assert.equal(fullDay.policyAbsentPartial, 0)
  const resolved = analyze(period(['09:31', '14:00', '18:00'], [
    { person: 'A', date: '2026-12-01', kind: '确认出勤' },
  ]), '2026-12-31').summary[0]
  assert.equal(resolved.policyAbsentPartial, 0)
})

test('迟到分段累计费率尊重免扣分钟', async () => {
  const { calculateAttendancePenalties, defaultPenaltyRules } = await import('../shared/attendancePenalty.ts')
  const standard = defaultPenaltyRules('late-free', '2026-12-24').items[0]
  const withFree = { ...standard, free: 10 }
  const penalty = (rule, late) => calculateAttendancePenalties(
    { late, lateCount: 1, early: 0, earlyCount: 0, missedCount: 0 },
    { revision: 'r', updatedAt: '2026-12-24', items: [rule] },
  )[0]
  assert.equal(penalty(withFree, 5), undefined)
  assert.equal(penalty(withFree, 20), undefined)
  assert.equal(penalty(withFree, 40).cents, 5000)
  assert.match(penalty(withFree, 40).note, /免 10 分钟/)
  assert.equal(penalty(standard, 64).cents, 23000)
})

test('请假计薪规则为公司统一配置，规则变化后须重新核算', async () => {
  await call('auth/login',{username:'admin',password:'payroll-secret'})
  const {defaults, analyze} = await import('../shared/attendance.ts')
  const {leaveTypes, approvedLeaveRows, changedLockedLeaveRequests} = await import('../shared/leave.ts')
  const month='2025-09'
  const person=(await call('contacts')).contacts.find(c=>c.empNo==='P001')
  const date=month+'-01'
  const request={id:'full-leave',employeeId:person.id,department:person.department,name:person.name,
    type:'事假',from:date,to:date,startHalf:'am',endHalf:'pm',reason:'私人请假事由',status:'approved',history:[]}
  const p={month,people:[{...person,from:date,to:date}],rules:defaults,calendar:{},punches:[],
    leaves:[],approvedLeaves:[],resolutions:[],events:[],version:1,locked:new Date().toISOString()}
  p.approvedLeaves=approvedLeaveRows(p,[request])
  store.saveLeaveRequest(request)
  p.snapshot=analyze(p,'2025-10-01')
  store.saveAttendance(month,p)
  await call('payroll/profiles',{employeeId:person.id,effectiveFrom:month,base:'6600',method:'fixed',fullAttendance:'200'})
  assert.match((await call('payroll/generate',{month},400)).error,/请假计薪规则/)
  const endpoint='payroll/leave-pay'
  const rules=leaveTypes.map(type=>({type,mode:type==='事假'?'ratio':'paid',percent:50,affectsFullAttendance:type==='事假'}))
  await call(endpoint,{rules:rules.slice(1)},400)
  const policy=await call(endpoint,{rules})
  assert.equal('month' in policy,false)
  assert.deepEqual(await call(endpoint),policy)
  const excluded=(await call('contacts')).contacts.filter(c=>c.active&&c.id!==person.id).map(c=>c.id).sort()
  const run=await call('payroll/generate',{month,excluded})
  assert.equal(run.leavePayPolicy.revision,policy.revision)
  assert.equal(run.rows[0].items.find(i=>i.key==='请假扣款')?.value,'3300.00')
  assert.deepEqual(run.rows[0].attendance.leaveDetails, [
    { date, type:'事假', time:'全天', minutes:480, percent:50 },
  ])
  // 统一配置不跟随月份：新月份直接使用同一版本
  const other='2025-10'
  const otherDate=other+'-01'
  const otherRequest={...request,id:'other-leave',from:otherDate,to:otherDate}
  const otherPeriod={month:other,people:[{...person,from:otherDate,to:otherDate}],rules:defaults,calendar:{},punches:[],
    leaves:[],approvedLeaves:[],resolutions:[],events:[],version:1,locked:new Date().toISOString()}
  otherPeriod.approvedLeaves=approvedLeaveRows(otherPeriod,[otherRequest])
  otherPeriod.snapshot=analyze(otherPeriod,'2025-10-01')
  store.saveLeaveRequest(otherRequest)
  store.saveAttendance(other,otherPeriod)
  await call('payroll/profiles',{employeeId:person.id,effectiveFrom:other,base:'6600',method:'fixed',fullAttendance:'200'})
  const otherRun=await call('payroll/generate',{month:other,excluded})
  assert.equal(otherRun.leavePayPolicy.revision,policy.revision)
  assert.equal(otherRun.rows[0].items.find(i=>i.key==='请假扣款')?.value,'3300.00')
  const lock='payroll/runs/'+run.id+'/lock'
  await call(lock,revision(run.id))
  const changed=rules.map(rule=>rule.type==='事假'?{...rule,mode:'paid',affectsFullAttendance:false}:rule)
  await call(endpoint,{rules:changed,revision:policy.revision})
  const result=await call('payroll/runs/'+run.id)
  assert.match(result.blocked,/请假计薪规则已变更/)
  await call('payroll/runs/'+run.id+'/use',{},400)
  const fresh=await call('payroll/generate',{month,excluded,newVersion:true})
  assert.equal(fresh.rows[0].items.find(i=>i.key==='全勤奖')?.value,'200.00')
  assert.equal(fresh.rows[0].items.some(i=>i.key==='请假扣款'),false)
  assert.equal(changedLockedLeaveRequests(p,[request]).size,0)
  assert.deepEqual([...changedLockedLeaveRequests({...p,approvedLeaves:[]},[request])],[request.id])
  const freshPath='payroll/runs/'+fresh.id
  await call(freshPath+'/lock',revision(fresh.id))
  await call(freshPath+'/use',{})
  const workspace = await call('employees')
  const employeeId = workspace.employees[0].id
  const preview = await call('employees/' + employeeId + '/render')
  for (const body of [preview.html, preview.text]) {
    assert.match(body, /请假详情/)
    assert.match(body, /2025-09-01 · 全天 · 事假 · 8 小时 · 带薪/)
    assert.doesNotMatch(body, /私人请假事由/)
  }
  const approved = await call('batch', { revision: workspace.meta.batch.revision, approve: true })
  const { jobId } = await call('send', { ids: [employeeId], revision: approved.revision })
  assert.equal((await call('job/' + jobId)).success, 1)
  const delivery = (await call('history/' + workspace.meta.batch.id)).logs[0]
  const { mail } = await call('logs/' + delivery.id + '/mail')
  assert.equal(mail.html, preview.html)
  assert.equal(mail.text, preview.text)
  store.saveLeaveRequest({...request,status:'cancelled'})
  const leaveList=await call('leave/requests')
  assert.deepEqual(leaveList.requests.find(r=>r.id===request.id).lockedMonths,[month])
  assert.match((await call(freshPath)).blocked,/待同步的请假变更/)
  assert.equal((await call('check')).ok,false)
  await call(freshPath+'/use',{},400)
  await call('payroll/generate',{month,excluded,newVersion:true},400)
})

test('请假汇总在工资条备注与邮件预览中显示简短时长，如年假:8h', async () => {
  const { leaveSummaryText } = await import('../shared/leavePay.ts')
  const { calculateRow } = await import('../shared/salary.ts')
  const { renderHtml, renderText } = await import('../shared/render.ts')
  assert.equal(leaveSummaryText([{ type: '年假', minutes: 480 }, { type: '事假', minutes: 90 }]), '年假:8h、事假:1.5h')
  const result = calculateRow({
    profile: { method: 'fixed', baseCents: 500000, fullAttendanceCents: 0, incomes: [], deductions: [],
      empNo: 'E001', name: '李强', department: '技术部' },
    attendance: {
      expected: 21, present: 20, worked: 10080, absent: 0, late: 0, lateCount: 0,
      early: 0, earlyCount: 0, missedCount: 0, pending: 0,
      leavePay: { minutes: 480, unpaidMinutes: 0, addedPayDays: 1, addedFullAttendanceDays: 0,
        records: [{ type: '年假', minutes: 480, percent: 100 }], fullAttendanceBlocked: true },
    },
    standardMinutes: 480,
    adjustments: [],
  })
  assert.match(result.items.find((i) => i.key === '备注').value, /请假：年假:8h/)
  const legacyNote = '出勤：应 21 天 / 实 20 天；迟到 0 次 / 共 0 分钟；缺勤 0 分钟'
  const emp = {
    id: 'e1', sheet: '2026-11 工资条', name: '李强', email: 'li@example.org', valid: true,
    empNo: 'E001', hasIncomeColumns: true,
    items: result.items.map((i) => (i.key === '备注' ? { ...i, value: legacyNote } : i)),
    leaveRecords: [{ type: '年假', minutes: 480 }],
  }
  for (const body of [renderHtml(emp, '2026-11 工资条'), renderText(emp, '2026-11 工资条')]) {
    assert.match(body, /请假：年假:8h/)
  }
  assert.equal(emp.items.find((i) => i.key === '备注').value, legacyNote)
})

test('已载入旧批次单个员工邮件预览自动补齐请假汇总', async () => {
  const { analyze } = await import('../shared/attendance.ts')
  const month = '2025-08', date = month + '-01'
  const person = { id: 'legacy-emp', empNo: 'L001', name: '旧快照', department: '技术部',
    from: date, to: date, active: true, email: 'l001@example.org' }
  const period = { month, people: [person], rules: defaults, calendar: {}, punches: [],
    leaves: [], approvedLeaves: [], resolutions: [], events: [], version: 1, locked: new Date().toISOString() }
  period.snapshot = analyze(period, '2025-09-01')
  store.saveAttendance(month, period)
  const runId = 'legacy-run-1'
  store.savePayrollRun({
    id: runId, month, version: 1, status: 'locked', source: { ...period },
    rows: [{
      employeeId: person.id, empNo: person.empNo, name: person.name, department: person.department,
      items: [], adjustments: [],
      attendance: { expected: 21, present: 20, worked: 10080, absent: 0, late: 0, lateCount: 0,
        leavePay: { minutes: 480, unpaidMinutes: 0, addedPayDays: 1, addedFullAttendanceDays: 0,
          records: [{ type: '年假', minutes: 480, percent: 100 }], fullAttendanceBlocked: true } },
    }],
  })
  const emp = {
    id: 'legacy-e1', sheet: month + ' 工资条', name: person.name, email: person.email,
    valid: true, empNo: person.empNo, hasIncomeColumns: true,
    items: [
      { key: '工号', value: person.empNo, bold: false },
      { key: '姓名', value: person.name, bold: false },
      { key: '部门', value: person.department, bold: false },
      { key: '基本工资', value: '5000.00', bold: false },
      { key: '应发合计', value: '5000.00', bold: true },
      { key: '减', value: '', bold: false },
      { key: '扣款合计', value: '0.00', bold: true },
      { key: '实发总计', value: '5000.00', bold: true },
      { key: '备注', value: '出勤：应 21 天 / 实 20 天；迟到 0 次 / 共 0 分钟；缺勤 0 分钟', bold: false },
    ],
  }
  store.setEmployees([emp], '旧快照测试', store.payrollRun(runId))
  const preview = await call('employees/' + emp.id + '/render')
  for (const body of [preview.html, preview.text]) {
    assert.match(body, /请假：年假:8h/)
  }
  assert.doesNotMatch(store.find(emp.id).items.find(i => i.key === '备注').value, /请假：年假:8h/)
})
