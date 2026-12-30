import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import nodemailer from 'nodemailer'
const dir = mkdtempSync(join(tmpdir(), 'salary-test-'))
// 在旧版审计表上启动，覆盖已有系统升级和旧邮箱展示。
const prior = new DatabaseSync(join(dir, 'salary.sqlite'))
prior.exec('CREATE TABLE audit(time TEXT, actor TEXT, action TEXT, batch TEXT)')
const insert = prior.prepare('INSERT INTO audit VALUES(?,?,?,?)')
insert.run('2026-01-01T10:00:00Z','127.0.0.1','测试工资条 demo 至 sender@example.org','')
insert.run('2026-01-01T11:00:00Z','员工 old-id','finance POST /batch 200','')
prior.close()
Object.assign(process.env, {
  SALARY_DATA_DIR: dir,
  HOST: '127.0.0.1',
  PORT: '0',
  WEB_PASSWORD: 'test-secret',
  SMTP_USER: 'sender@example.org',
  SMTP_PASS: 'fake',
  APP_ENV: 'production',
})
writeFileSync(
  join(dir, 'db.json'),
  JSON.stringify({
    employees: [],
    contacts: [],
    schedule: { enabled: true, day: 1, hour: 9, minute: 0 },
    scheduleRunKey: 'old-trigger',
    scheduleLastRun: '2026-01-31T09:00:00+08:00',
    logs: [
      {
        id: 'old',
        batchId: 'old',
        time: '2026-01-01',
        name: 'legacy',
        email: 'legacy@example.org',
        status: 'success',
        sheet: '2026年1月',
      },
    ],
  }),
)
let lastMail
let calls = 0,
  mode = 'ok',
  release
nodemailer.createTransport = () => ({
  close() {},
  async sendMail(mail) {
    lastMail=mail
    calls++
    if (mode === 'wait')
      await new Promise((resolve) => {
        release = resolve
      })
    if (mode === 'timeout') throw Object.assign(Error('timeout'), { code: 'ETIMEDOUT' })
    if (mode === 'bounce') return { accepted: ['archive@example.org'] }
    return { accepted: [mail.to], messageId: 'mock' }
  },
})
const { server } = await import('../server/src/index.ts')
if (!server.listening) await once(server, 'listening')
after(() => server.close())
const { store } = await import('../server/src/store.ts')
const base = 'http://127.0.0.1:' + server.address().port + '/api/'
let cookie = ''
async function call(path, body, status = 200, method = body ? 'POST' : 'GET') {
  const form = body instanceof FormData
  const res = await fetch(base + path, {
    method,
    headers: { cookie, ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form ? body : JSON.stringify(body),
  })
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
  const data = await res.json()
  assert.equal(res.status, status, path + ': ' + (data.error || ''))
  return data
}
async function upload(csv, path = 'import', file = '2026-10.csv') {
  const fd = new FormData()
  fd.append('file', new Blob([csv]), file)
  return call(path, fd)
}
async function setContactDates(id, patch = {}, status = 200) {
  const dir = await call('contacts')
  const contact = dir.contacts.find(c => c.id === id)
  assert.ok(contact, '测试需要有效的员工档案')
  return call('contacts', { ...contact, ...patch, revision: dir.revision }, status)
}
async function current() {
  const { employees, meta } = await call('employees')
  return { ids: employees.map((e) => e.id), revision: meta.batch.revision }
}
async function approve() {
  await call('batch', { ...(await current()), approve: true })
  return current()
}
const pay = '姓名,工号,邮箱,实发工资\n甲,001,a@example.org,1000'
test('升级时迁移原部门权限，保留个人例外，重启后不会重新授权', () => {
  const temp=mkdtempSync(join(tmpdir(),'employee-access-'))
  const employees=[
    {id:'f1',department:'财务部',active:true}, {id:'f2',department:'财务部',active:true},
    {id:'h1',department:'人事部',active:false}, {id:'e1',department:'技术部',active:true},
    {id:'f3',department:'财务部',active:true},
  ]
  writeFileSync(join(temp,'db.json'),JSON.stringify({employees:[],logs:[],contacts:employees}))
  const priorDb = new DatabaseSync(join(temp,'salary.sqlite'))
  priorDb.exec(`
    CREATE TABLE department_access(department TEXT PRIMARY KEY,role TEXT NOT NULL);
    INSERT INTO department_access VALUES ('财务部','finance'), ('人事部','hr');
    CREATE TABLE employee_access(employee_id TEXT PRIMARY KEY,role TEXT NOT NULL);
    INSERT INTO employee_access VALUES ('f2','employee'), ('f3','hr');
  `)
  priorDb.close()
  const probe = `
    import { store } from './server/src/store.ts'
    const roles = store.contacts.map(c=>store.employeeRole(c))
    console.log(JSON.stringify(roles))
    store.setAccessOverride('f1','employee')
  `
  for(const expected of [['finance','employee','hr','employee','hr'],['employee','employee','hr','employee','hr']]){
    const result=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',probe],{
      env:{...process.env,SALARY_DATA_DIR:temp},encoding:'utf8'
    })
    assert.equal(result.status,0,result.stderr)
    assert.ok(result.stdout.includes(JSON.stringify(expected)),result.stdout)
  }
})

test('production login and migration', async () => {
  await call('employees', undefined, 401)
  await call('auth/login', { username:'admin', password: 'test-secret' })
  assert.ok(!('schedule' in store))
  assert.equal(calls, 0)
  // 工作中的 SQLite 使用独占锁，从测试实例刚启动的备份校验迁移结果。
  const migrated = new DatabaseSync(join(dir, 'backups', store.backup()), { readOnly:true })
  const data = JSON.parse(migrated.prepare('SELECT data FROM workspace WHERE id=1').get().data)
  migrated.close()
  assert.equal(Object.keys(data).some(key => key.startsWith('schedule')), false)
  assert.equal(store.logs[0].period, '2026-01/月度工资/1')
  assert.ok(existsSync(join(dir, 'db.json')))
  assert.ok(existsSync(join(dir, 'backups', store.backup())))
})
test('conflicting employee number, inactive contact and duplicate address block confirmation', async () => {
  const initial=await call('contacts')
  const dir=await call('departments',{revision:initial.revision,name:'技术部'})
  const person={name:'甲',empNo:'002',department:'技术部',email:'b@example.org',active:true,phone:'10000000001'}
  await call('contacts',{...person,revision:dir.revision,initialPassword:'Test123'},400)
  await call('contacts',{...person,revision:dir.revision,initialPassword:'a'.repeat(17)},400)
  const added=await call('contacts',{...person,revision:dir.revision,initialPassword:'Test1234'})
  await upload(pay)
  assert.equal(store.employees[0].empNo, '001')
  await call('batch', { ...(await current()), approve: true }, 400)
  const inactive=await call('contacts',{...added.contacts[0],empNo:'001',email:'a@example.org',active:false,revision:added.revision})
  await upload(pay)
  assert.equal(store.employees[0].valid, false)
  await call('contacts',{...inactive.contacts[0],active:true,revision:inactive.revision})
  await upload(pay + '\n乙,003,a@example.org,1500')
  assert.equal((await call('check')).ok, false)
  assert.equal(calls, 0)
})
test('stale approvals, concurrent sends, per-recipient recording and deduplication', async () => {
  await upload(pay)
  const stale = await current()
  await call('send', stale, 400)
  const req = await approve()
  await call('send', stale, 400)
  mode = 'wait'
  await call('send', req)
  assert.equal(store.logs[0].status, 'sending')
  await call('send', req, 409)
  await call('employees', undefined, 409, 'DELETE')
  release()
  await new Promise((r) => setImmediate(r))
  mode = 'ok'
  await call('send', req)
  assert.equal(calls, 1)
  assert.equal(store.logs[0].status, 'success')
  await upload(pay)
  await call('send', await approve())
  assert.equal(calls, 1)
  const resend = await current()
  mode = 'bounce'
  await call('send', { ...resend, force: true })
  assert.equal(store.logs[0].status, 'failed')
  mode = 'ok'
  await call('send', resend)
  assert.equal(calls, 2)
})
test('密送被拒时保留主收件人的成功结果', async () => {
  const { sendMail } = await import('../server/src/mailer.ts')
  const smtp = { sendMail: async () => ({
    accepted: ['user@example.org', 'copy@example.org'], rejected: ['archive@example.org'], messageId: 'mock'
  }) }
  const result = await sendMail(smtp, {
    from: { name: '', address: 'sender@example.org' }, to: 'user@example.org', bcc: ['copy@example.org', 'archive@example.org']
  })
  assert.deepEqual(result, { messageId: 'mock', rejectedBcc: ['archive@example.org'] })
})
test('new period, unknown SMTP outcome, human reconciliation, partial rejection', async () => {
  await upload(pay, 'import', '2026-11.csv')
  const req = await approve()
  mode = 'timeout'
  await call('send', req)
  assert.equal(store.logs[0].status, 'unknown')
  assert.equal((await call('history')).batches.find(b=>b.id===store.batch.id).uncertain,1)
  await call('send', { ...req, force: true }, 400)
  const { id: logId, batchId } = store.logs[0]
  await call('reconcile', { batchId, logId: 'wrong-record', status: 'failed' }, 400)
  await call('reconcile', { batchId, logId, status: 'failed' })
  await call('reconcile', { batchId, logId, status: 'success' }, 400)
  assert.equal((await call('history/' + batchId)).logs[0].status, 'failed')
  mode = 'bounce'
  await call('send', req)
  assert.equal(store.logs[0].status, 'failed')
  assert.equal(calls, 4)
})
test('旧预约接口不可用，手动发送和收件邮箱复核仍可用', async () => {
  mode = 'ok'
  const req = await current()
  const before = calls
  for (const [method, path] of [['GET', 'schedule'], ['PUT', 'schedule'], ['POST', 'schedule/run']]) {
    const res = await fetch(base + path, {
      method,
      headers: { cookie, 'Content-Type':'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify({ ...req, enabled:true }),
    })
    assert.equal(res.status, 404)
  }
  assert.equal(calls, before)
  assert.ok(!Object.hasOwn((await call('employees')).meta,'scheduled'))
  const id = store.batch.id
  await call('send',req)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, before + 1)
  assert.equal((await call('employees/resolve', {})).changedCount, 0)
  assert.equal(store.batch.revision, req.revision)
  store.employees[0].email = 'old-recipient@example.org'
  const proposal = await call('employees/resolve', {})
  assert.equal(proposal.changedCount, 1)
  assert.ok(proposal.confirmationToken)
  assert.equal(store.employees[0].email, 'old-recipient@example.org')
  await call('employees/resolve', { confirmationToken: 'stale' }, 400)
  const applied = await call('employees/resolve', { confirmationToken: proposal.confirmationToken })
  assert.equal(applied.changedCount,1)
  assert.equal(store.batch.approved, false)
  assert.notEqual(store.batch.id, id)
  assert.equal((await call('history/' + id)).logs[0].status, 'success')
  const history=await call('history')
  assert.ok((await call('audit')).entries.length)
  const archived=history.batches.find(b=>b.id===id)
  assert.equal(archived.sent,1)
  assert.equal(archived.failed,0)
  assert.equal(archived.uncertain,0)
  assert.equal(history.batches.find(b=>b.id===store.batch.id).sent,0)
})

test('interrupted deliveries survive restart as unknown; invalid legacy JSON stops startup', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'salary-restart-'))
  const run = (code) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', "import {store} from './server/src/store.ts';" + code],
      { env: { ...process.env, SALARY_DATA_DIR: tmp }, encoding: 'utf8', timeout: 15000 },
    )
  writeFileSync(join(tmp, 'db.json'), '{')
  assert.notEqual(run('').status, 0)
  writeFileSync(join(tmp, 'db.json'), JSON.stringify({ employees: [], contacts: [], logs: [] }))
  const first = run("store.record({id:'pending',batchId:'test',status:'sending',period:'test'})")
  assert.equal(first.status, 0, first.stderr)
  const second = run('console.log(store.logs[0].status)')
  assert.equal(second.status, 0, second.stderr)
  assert.equal(second.stdout.trim(), 'unknown')
})
test('sensitive settings require password, template renders escaped and changes cancel approval', async () => {
  await approve()
  await call('settings', { bcc: 'archive@example.org' }, 400, 'PUT')
  await call(
    'settings',
    {
      password: 'test-secret',
      bcc: 'archive@example.org',
      footer: '<sample>',
      templates: [{ name: 'standard', subject: '{month}', footer: '<sample>' }],
    },
    200,
    'PUT',
  )
  assert.equal(store.batch.approved, false)
  assert.equal((await call('settings')).templates.length, 1)
  const { ids } = await current()
  assert.ok((await call('employees/' + ids[0] + '/render')).html.includes('&lt;sample&gt;'))
})

test('address owned by another employee blocks approval, a new version has independent status',async()=>{
  await upload('姓名,工号,邮箱,实发工资\n陌生员工,777,a@example.org,1200')
  assert.equal((await call('check')).ok,false)
  await upload(pay,'import','2026-11.csv')
  assert.equal((await call('employees')).employees[0].lastStatus,'success')
  await call('batch',{...await current(),month:'2026-11',type:'月度工资',version:2})
  assert.equal((await call('employees')).employees[0].lastStatus,null)
})

test('single confirmation sends only selected employees and rejects stale revisions',async()=>{
  await upload(pay+'\n乙,003,c@example.org,2000','import','2026-12.csv')
  const draft=await current()
  const before=calls
  const {revision}=await call('batch',{revision:draft.revision,approve:true})
  assert.ok(revision&&revision!==draft.revision)
  assert.equal(calls,before)
  const ids=[draft.ids[1]]
  await call('send',{ids,revision:draft.revision},400)
  await call('send',{ids,revision})
  assert.equal(calls,before+1)
  assert.equal(store.logs[0].email,'c@example.org')
  const rows=await call('employees')
  assert.equal(rows.employees[0].lastStatus,null)
  assert.equal(rows.meta.smtpReady,true)
})
test('simulation renders draft without SMTP, deliveries, approval or report changes',async()=>{
  await upload(pay,'import','2027-01.csv')
  const currentBatch=await current()
  const before=[calls,store.logs.length,store.reports().length]
  const {jobId}=await call('simulate',currentBatch)
  const job=await call('job/'+jobId)
  assert.equal(job.simulation,true)
  assert.equal(job.success,1)
  assert.equal(store.batch.approved,false)
  assert.deepEqual([calls,store.logs.length,store.reports().length],before)
  await call('simulate',{...currentBatch,revision:'stale'},400)
  const check=await call('check')
  assert.equal(check.compare.prevMonth,'2026-12')
  assert.ok(check.changes.some(e=>e.flags.includes('本期缺少')))
})
test('style, preview and salary test recipient are enforced server-side',async()=>{
  const style={company:'Demo <Co>',color:'#603abc',hidden:['工号'],logo:''}
  await call('settings',{style},200,'PUT')
  const {ids,revision}=await current()
  const id=ids[0]
  const preview=await call('employees/'+id+'/render')
  assert.match(preview.html,/Demo &lt;Co&gt;/)
  assert.match(preview.html,/#603abc/)
  assert.ok(!preview.text.includes('工号'))
  const before=store.logs.length
  const payload={id,revision,to:preview.testTo,confirmed:true}
  await call('test-slip',{...payload,to:'different@example.org'},400)
  await call('test-slip',{...payload,confirmed:false},400)
  await call('test-slip',payload)
  const slips=(await call('audit')).entries.filter(e=>e.action.includes('测试工资条') && !e.action.includes('测试工资条 demo'))
  assert.equal(slips.length,3)
  assert.equal(slips.filter(e=>e.action.includes('失败')).length,2)
  assert.ok(slips.every(e=>e.actor==='管理员' && e.role==='admin'))
  assert.ok(!JSON.stringify(slips).includes('sender@example.org'))
  const previous=(await call('audit')).entries.find(e=>e.action.includes('测试工资条 demo'))
  assert.ok(previous && !previous.action.includes('sender@example.org'))
  assert.equal(previous.role,'unknown')
  assert.equal((await call('audit')).entries.find(e=>e.action==='finance POST /batch 200').role,'finance')
  assert.equal(lastMail.to,'sender@example.org')
  assert.equal(lastMail.bcc,undefined)
  assert.equal(lastMail.html,preview.html)
  assert.equal(store.logs.length,before)
  await call('settings',{style:{...style,logo:'https://invalid.example/logo'}},400,'PUT')
})
test('completed report persists without counting unknown deliveries as failed',async()=>{
  mode='timeout'
  const {jobId}=await call('send',await approve())
  const saved=store.report(jobId)
  assert.equal(saved.unknown,1)
  assert.equal(saved.failed,0)
  assert.equal(saved.results[0].unknown,true)
  assert.ok(saved.endedAt>=saved.startedAt)
  assert.equal((await call('reports'))[0].id,jobId)
})

test('salary mail groups the template, escapes notes and respects hidden fields in both formats', async () => {
  const { renderHtml, renderText } = await import('../shared/render.ts')
  const emp = {name:'模拟员工',sheet:'明细',items:[
    {key:'工号',value:'0012'}, {key:'姓名',value:'模拟员工'}, {key:'部门',value:'隐藏部门'},
    {key:'基本工资',value:'6000'}, {key:'应发合计',value:'6000',bold:true},
    {key:'减',value:'',bold:true}, {key:'养老保险',value:'480'},
    {key:'实发总计',value:'5520',bold:true}, {key:'备注',value:'<a> & 测试'}
  ]}
  const style = {company:'',color:'#008575',logo:'',hidden:['部门']}
  for (const render of [renderHtml,renderText]) {
    const body = render(emp,'月度工资','',style)
    assert.match(body,/0012[\s\S]*工资收入[\s\S]*6,000\.00[\s\S]*扣款明细[\s\S]*480\.00[\s\S]*5,520\.00[\s\S]*备注/)
    assert.doesNotMatch(body,/隐藏部门/)
    assert.equal(body.split('模拟员工').length - 1,1)
    assert.equal(body.split('5,520.00').length,2)
  }
  assert.match(renderHtml(emp,'工资'),/&lt;a&gt; &amp; 测试/)
  assert.doesNotMatch(renderHtml({...emp,items:emp.items.slice(0,4)},'工资'),/实发/)
})

test('deductions use original values, include cents, and do not double count the total', async () => {
  const { payroll } = await import('../shared/payroll.ts')
  const { renderHtml, renderText } = await import('../shared/render.ts')
  const items = Object.entries({
    应发合计:'6,520', 养老保险:'420', 医疗保险:'105', 失业保险:'26.25', 住房公积金:'350',
    个人所得税:'18', 请假扣款:'125', 其他扣款:'50', 实发总计:'5425.75', 备注:'示例',
  }).map(([key,value])=>({key,value,bold:key.includes('合计')}))
  const emp={name:'员工',sheet:'明细',items}
  const style={company:'',color:'#008575',logo:'',hidden:['医疗保险']}
  for (const existing of [false,true]) {
    if(existing) items.push({key:'扣款合计',value:'1094.25',bold:true})
    assert.deepEqual(payroll(items),{total:'1094.25'})
    for (const render of [renderText,renderHtml]) {
      const mail=render(emp,'工资','',style)
      assert.match(mail,/其他扣款[\s\S]*扣款合计[\s\S]*1,094.25[\s\S]*实发总计[\s\S]*备注/)
      assert.equal(mail.split('扣款合计').length,2)
      assert.doesNotMatch(mail,/医疗保险/)
      assert.doesNotMatch(render(emp,'工资','',{...style,hidden:['扣款合计']}),/扣款合计/)
    }
  }
  items.at(-1).value='1094.24'
  assert.match(payroll(items).error,/差额 0.01/)
  assert.match(payroll([{key:'其他扣款',value:'无'}]).error,/无效/)
  assert.deepEqual(payroll([{key:'应发合计',value:'50'},{key:'实发工资',value:'50'}]),{total:'0.00'})
})

test('salary difference blocks approval, simulation and test email',async()=>{
  const csv='姓名,工号,邮箱,应发合计,养老保险,其他扣款,实发总计\n甲,001,a@example.org,5000,100,0.10,'
  await upload(csv+'4899.89','import','2027-02.csv')
  const check=await call('check')
  assert.equal(check.ok,false)
  assert.ok(check.issues.some(i=>i.level==='error' && /甲.*金额不一致.*差额 0.01/.test(i.text)))
  const draft=await current()
  await call('batch',{...draft,approve:true},400)
  await call('simulate',draft,400)
  await call('test-slip',{id:draft.ids[0],revision:draft.revision,to:'sender@example.org',confirmed:true},400)
  await upload(csv+'4899.90','import','2027-02.csv')
  assert.equal((await call('check')).ok,true)
  const {ids}=await current()
  const preview=await call('employees/'+ids[0]+'/render')
  assert.match(preview.text,/扣款合计: 100.10/)
})

test('template delimiters classify new income and deductions before hiding fields', async()=>{
  const { parseWorkbook } = await import('../server/src/excel.ts')
  const { payroll, classify } = await import('../shared/payroll.ts')
  const { renderHtml, renderText } = await import('../shared/render.ts')
  for (const marker of ['减','<b>减</b>']) {
    const csv='姓名,工号,部门,基本工资,高温津贴,<b>应发合计</b>,'+marker+',住宿费,水电费,加班小时数,扣款合计,<b>实发总计</b>,备注\n甲,001,生产,5000,300,5300,,150,20.35,12,170.35,5129.65,正常'
    const {employees:[e]}=await parseWorkbook(Buffer.from(csv),'csv')
    const {fields,structured}=classify(e.items)
    assert.ok(structured)
    const kinds=Object.fromEntries([...fields].map(([item,kind])=>[item.key,kind]))
    assert.equal(kinds['高温津贴'],'income')
    assert.equal(kinds['住宿费'],'deduction')
    assert.equal(kinds['加班小时数'],'other')
    assert.deepEqual(payroll(e.items),{total:'170.35'})
    for (const render of [renderHtml,renderText]) {
      const msg=render(e,'工资','',{company:'',logo:'',color:'#008575',hidden:['减','住宿费','应发合计']})
      assert.doesNotMatch(msg,/住宿费/)
      assert.match(msg,/工资收入[\s\S]*高温津贴[\s\S]*扣款明细[\s\S]*水电费[\s\S]*170.35[\s\S]*实发总计/)
    }
  }
})
test('review reports categories, validates new deductions and rejects broken separators',async()=>{
  const csv='姓名,工号,邮箱,津贴,应发合计,减,水电费,实发总计\n甲,001,a@example.org,500,500,,10,490'
  await upload(csv,'import','2027-03.csv')
  const report=await call('check')
  assert.equal(report.ok,true)
  assert.deepEqual(report.classifications[0].income,['津贴'])
  assert.deepEqual(report.classifications[0].deduction,['水电费'])
  await upload(csv.replace(',,10,',',,12,'),'import','2027-03.csv')
  assert.ok((await call('check')).issues.some(i=>i.text.includes('差额 2.00')))
  await upload(csv.replace('减,水电费','减,减'),'import','2027-03.csv')
  assert.equal((await call('check')).ok,false)
})

test('income check catches an omitted Excel allowance even when gross minus deductions matches net', async () => {
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('明细')
  sheet.addRow(['姓名','工号','邮箱','部门','出勤天数','基本工资','岗位工资','交通补贴','<b>应发合计</b>','<b>减</b>','养老保险','<b>实发总计</b>'])
  sheet.addRow(['甲','001','a@example.org','研发',22,5000,2000,500,null,null,1000])
  async function importExample(corrected) {
    sheet.getCell('I2').value = corrected
      ? {formula:'SUM(F2:H2)',result:7500}
      : {formula:'SUM(F2:G2)',result:7000}
    sheet.getCell('L2').value = {formula:'I2-K2',result:corrected ? 6500 : 6000}
    const fd = new FormData()
    fd.append('file',new Blob([await book.xlsx.writeBuffer()]),'2027-04.xlsx')
    await call('import',fd)
    return call('check')
  }
  const report = await importExample(false)
  assert.equal(report.ok,false)
  assert.ok(report.issues.some(i=>i.level==='error' && /甲（001）收入金额不一致.*7500.00.*7000.00.*差额 500.00/.test(i.text)))
  const draft = await current()
  await call('batch',{...draft,approve:true},400)
  await call('simulate',draft,400)
  await call('test-slip',{id:draft.ids[0],revision:draft.revision,to:'sender@example.org',confirmed:true},400)
  assert.equal((await importExample(true)).ok,true)
})

test('income check respects cents, empty cells, invalid values and summary-only sheets',async()=>{
  const {parseWorkbook}=await import('../server/src/excel.ts')
  const {payroll}=await import('../shared/payroll.ts')
  async function check(row){
    const {employees:[e]}=await parseWorkbook(Buffer.from('姓名,基本工资,交通补贴,应发合计,减,实发总计\n甲,'+row),'csv')
    return payroll(e.items,e.hasIncomeColumns)
  }
  assert.equal((await check('0.10,0.20,0.30,,0.30')).error,undefined)
  assert.match((await check('0.10,0.20,0.29,,0.29')).error,/差额 0.01/)
  assert.match((await check(',,500,,500')).error,/差额 500.00/)
  assert.match((await check('100,无,100,,100')).error,/交通补贴.*金额无效/)
  assert.equal((await check('100,,100,,100')).error,undefined)
  assert.equal(payroll([{key:'应发合计',value:'500'},{key:'实发总计',value:'500'}]).error,undefined)
})

test('mail header shows the localized subject once without an automatic sheet subtitle', async () => {
  const {renderSubject,renderHtml}=await import('../shared/render.ts')
  const e={sheet:'2026年10月',name:'甲',items:[]}
  const subject=renderSubject('{month} 工资明细',e.sheet,e.name,'2026-10','月度工资')
  assert.equal(subject,'2026年10月 工资明细')
  const body=renderHtml(e,subject).split('<body')[1]
  assert.equal(body.split('2026年10月').length,2)
  assert.equal(renderSubject('{month} {type} {sheet} {name}','研发','甲','2026-03','补发工资'),'2026年3月 补发工资 研发 甲')
})

test('manual directory validates department, identity, stale edits and payroll impact', async()=>{
  let dir=await call('contacts')
  const member=dir.contacts[0]
  const save=(patch,status=200)=>call('contacts',{...member,revision:dir.revision,...patch},status)
  await save({department:'未创建的部门'},400)
  await save({phone:'abc'},400)
  await save({id:'',email:'other@example.org'},400)
  await save({id:'',empNo:'NEW'},400)
  await call('departments',{revision:dir.revision,previous:member.department,remove:true},400)
  dir=await call('departments',{revision:dir.revision,previous:member.department,name:'研发部'})
  assert.equal(dir.contacts[0].department,'研发部')
  await call('departments',{revision:dir.revision,name:'研发部'},400)
  const stale=dir.revision
  dir=await call('departments',{revision:dir.revision,name:'行政部'})
  await save({revision:stale,department:'行政部'},400)
  await upload(pay,'import','2028-04.csv')
  const batch=await approve()
  dir=await save({department:'行政部',position:'工程师',phone:'10000000002'})
  assert.equal((await current()).revision,batch.revision)
  assert.equal(dir.contacts[0].phone,'10000000002')
  const change={department:'行政部',email:'changed@example.org'}
  const prompt=await save(change)
  assert.equal(prompt.confirmRevision,batch.revision)
  assert.equal(store.contacts[0].email,'a@example.org')
  dir=await save({...change,confirmRevision:batch.revision})
  assert.equal(store.employees[0].email,change.email)
  assert.equal(store.batch.approved,false)
  const result=await call('departments',{revision:dir.revision,previous:'研发部',remove:true})
  assert.deepEqual(result.departments,['行政部'])
})

test('employee removal requires confirmation, protects history and invalidates affected recipients',async()=>{
  await upload('姓名,工号,邮箱,实发工资\n甲,001,changed@example.org,1000','import','2028-05.csv')
  const batch=await approve()
  const dir=await call('contacts')
  const id=dir.contacts[0].id
  const info=await call('contacts/'+id+'/deletion?revision='+dir.revision)
  assert.equal(info.count,1)
  assert.equal(info.approved,true)
  const payload={id,revision:dir.revision,confirmed:true,batchRevision:info.batchRevision}
  for(const patch of [{confirmed:false},{revision:'stale'},{batchRevision:'old'}])
    await call('contacts',{...payload,...patch},400,'DELETE')
  assert.equal(store.contacts.length,1)
  assert.equal(store.batch.revision,batch.revision)
  const oldId=store.batch.id
  const history=store.logs.length
  const removed=await call('contacts',payload,200,'DELETE')
  assert.equal(removed.contacts.length,0)
  assert.deepEqual(removed.departments,['行政部'])
  assert.equal(store.employees[0].email,'')
  assert.equal(store.employees[0].valid,false)
  assert.equal(store.batch.approved,false)
  assert.notEqual(store.batch.id,oldId)
  assert.equal(store.logs.length,history)
  await call('send',batch,400)
})

test('attendance round trip: imported punches, anomalies and monthly lock',async()=>{
  const {default:ExcelJS}=await import('exceljs')
  const dir=await call('contacts')
  const added=await call('contacts',{revision:dir.revision,department:'行政部',name:'考勤甲',empNo:'001',active:true,email:'check@example.org',initialPassword:'a'.repeat(16)})
  const person=added.contacts[0].id
  await setContactDates(person, { hireDate: '2020-01-01' })
  const path='attendance/2024-04'
  const before=await current()
  const getBook=async(suffix)=>{
    const r=await fetch(base+path+'/export'+suffix,{headers:{cookie}})
    assert.equal(r.status,200)
    const wb=new ExcelJS.Workbook()
    await wb.xlsx.load(Buffer.from(await r.arrayBuffer()))
    return wb
  }
  const template=await getBook('?template=1')
  const sheet=template.worksheets[0]
  assert.equal(sheet.name,'打卡流水')
  for(const time of ['08:55','18:05','18:05'])sheet.addRow(['001','考勤甲','2024-04-01 '+time])
  const bytes=await template.xlsx.writeBuffer()
  async function file(version,token){
    const fd=new FormData()
    fd.append('file',new Blob([bytes]),'attendance.xlsx')
    fd.append('version',String(version))
    if(token)fd.append('token',token)
    return call(path+'/import',fd)
  }
  const preview=await file(0)
  assert.equal(preview.added,2)
  assert.deepEqual(preview.errors,[])
  assert.equal(preview.duplicates,1)
  assert.equal((await call(path)).period.punches.length,0)
  let v=await file(0,preview.token)
  assert.equal(v.period.importedPeople,1)
  assert.equal(v.period.version,0)
  assert.equal((await file(0)).added,2)
  const act=async(action,body={},status=200)=>{
    const res=await call(path,{version:v.period.version,action,...body},status)
    if(status===200)v=res
  }
  await act('lock',{confirmed:true},400)
  await setContactDates(person, { leaveDate: '2024-04-03' })
  await act('settings',{rules:v.period.rules,calendar:{'2024-04-03':false}})
  assert.equal(v.analysis.summary[0].expected,2)
  const leave={person,start:'2024-04-02T09:00',end:'2024-04-02T18:00',kind:'请假',type:'年假',reason:'休假'}
  await act('request',leave,400)
  await act('decision',{id:'old',status:'已通过'},400)
  assert.equal(v.period.requests,undefined)
  assert.equal(v.analysis.daily[1].status,'无打卡')
  assert.equal(v.analysis.pending,1)
  await act('request',{...leave,kind:'加班'},400)
  await act('resolve',{date:'2024-04-02',person,kind:'确认缺勤'})
  await act('lock',{confirmed:true})
  await act('punch',{person,date:'2024-04-01',time:'17:00'},400)
  await act('range',{person,from:'2024-04-01',to:'2024-04-03'},400)
  await act('sync',{},400)
  const pay=await call(path+'/payroll')
  assert.equal(pay.employees[0].worked,480)
  assert.equal(pay.employees[0].absent,480)
  assert.equal(pay.employees[0].leave,undefined)
  assert.equal(pay.employees[0].ot,undefined)
  assert.equal((await getBook('')).getWorksheet('审批记录'),undefined)
  assert.equal((await getBook('')).worksheets[0].getCell('A2').value,'001')
  await act('unlock',{})
  await call(path+'/payroll',undefined,400)
  await act('undo',{person,date:'2024-04-02'})
  assert.equal(v.analysis.pending,1)
  await act('resolve',{date:'2024-04-02',person,kind:'确认缺勤'})
  assert.equal(v.analysis.summary[0].absent,480)
  await act('punch',{person,date:'2024-04-02',time:'09:00'})
  assert.equal(v.analysis.daily[1].status,'缺卡')
  await act('void',{person,date:'2024-04-02',time:'09:00'})
  assert.equal(v.analysis.daily[1].status,'无打卡')
  await act('resolve',{person,date:'2024-04-02',kind:'确认缺勤'})
  await act('punch',{person,date:'2024-04-01',time:'12:30'})
  const version=v.period.version
  const again=await file(version)
  assert.equal(again.added,2)
  assert.equal(again.duplicates,1)
  assert.deepEqual((await call(path)).period,v.period)
  const replace=(csv,token,status=200)=>{
    const fd=new FormData()
    fd.append('file',new Blob([csv]),'new.csv')
    fd.append('version',String(version))
    if(token)fd.append('token',token)
    return call(path+'/import',fd,status)
  }
  const invalid='工号,打卡时间\n001,2024-04-01 08:55\n999,2024-04-01 18:00'
  const bad=await replace(invalid)
  assert.ok(bad.errors.length)
  await replace(invalid,bad.token,400)
  assert.deepEqual((await call(path)).period,v.period)
  const csv='工号,打卡时间\n001,2024-04-01 08:55'
  const next=await replace(csv)
  const replaced=await replace(csv,next.token)
  assert.deepEqual(replaced.period.punches.map(p=>p.time),['08:55:00'])
  assert.ok(replaced.period.punches.every(p=>!p.makeupType&&!p.voidReason))
  assert.deepEqual(replaced.period.resolutions,[])
  assert.equal(replaced.period.importedPeople,1)
  assert.deepEqual(replaced.period.calendar,v.period.calendar)
  assert.equal(replaced.analysis.daily[0].makeupCount,0)
  assert.equal(replaced.analysis.daily[1].status,'无打卡')
  assert.equal(replaced.analysis.pending,2)
  const corrected=await call(path,{version:replaced.period.version,action:'punch',person,date:'2024-04-01',time:'09:00'})
  assert.deepEqual(corrected.period.punches.filter(p=>p.makeupType&&!p.voidReason).map(p=>p.time),['09:00:00'])
  const sameTime = '工号,打卡时间\n001,2024-04-01 09:00'
  const samePreview = await replace(sameTime)
  const sameImported = await replace(sameTime,samePreview.token)
  assert.equal(sameImported.period.punches[0].makeupType, undefined)
  assert.match(sameImported.period.punches[0].source,/文件导入/)
  assert.deepEqual(await current(),before)
  await setContactDates(person, { leaveDate: '' })
})
test('attendance formats: daily pair, monthly matrix, mapping, invalid dates and unknown employee',async()=>{
  const path='attendance/2024-05/import'
  const preview=(csv,options={})=>{
    const fd=new FormData()
    fd.append('version','0')
    for(const [k,v] of Object.entries(options))fd.append(k,v)
    fd.append('file',new Blob([csv]),'punch.csv')
    return call(path,fd)
  }
  const pair=await preview('工号,日期,上班时间,下班时间\n001,2024-05-02,08:55,18:00')
  assert.equal(pair.format,'pair')
  assert.equal(pair.added,2)
  const wide=await preview('工号,1日,2日\n001,08:55 18:01,休息')
  assert.equal(wide.added,2)
  const flow=await preview('说明\nID,时刻\n001,2024-05-02 09:00:15',{line:'2',mapping:'{"empNo":0,"stamp":1}'})
  assert.equal(flow.added,1)
  const invalid=await preview('工号,打卡时间\n001,2024-04-30 09:00\n002,2024-05-01 09:00')
  assert.equal(invalid.errors.length,2)
  assert.equal(invalid.suggestedMonth,undefined)
  const other=await preview('工号,打卡时间\n001,2024-04-30 09:00')
  assert.equal(other.suggestedMonth,'2024-04')
  assert.equal(other.added,0)
  const mixed=await preview('工号,日期,上班,下班\n'+'001,2024-04-01,09:00,18:00\n'.repeat(31)+'001,2024-05-02,09:00,18:00')
  assert.equal(mixed.suggestedMonth,undefined)
})
test('grace and four-punch checks retain actual minutes',async()=>{
  const {analyze}=await import('../shared/attendance.ts')
  const p=(await call('attendance/2024-04')).period
  p.rules.grace=5
  p.rules.punches=4
  p.punches=['09:05:00','12:00:00','13:00:00','17:50:00'].map(time=>({date:'2024-04-01',time,person:p.people[0].id}))
  const row=analyze(p,'2024-05-01').daily[0]
  assert.equal(row.worked,465)
  assert.equal(row.late,0)
  assert.equal(row.early,10)
  p.punches.pop()
  const missing=analyze(p,'2024-05-01').daily[0]
  assert.match(missing.status,/缺卡/)
  assert.equal(missing.missedCount,1)
})

test('制度判定：9:30 后签到按旷工，补签和请假进入汇总', async () => {
  const { analyze, defaults } = await import('../shared/attendance.ts')
  const person = { id: 'E1', empNo: 'E001', name: '甲', department: '技术部' }
  const make = (extra = {}) => ({
    month: '2026-11',
    people: [person],
    rules: structuredClone(defaults),
    calendar: {},
    punches: [],
    leaves: [],
    resolutions: [],
    events: [],
    version: 0,
    ...extra,
  })
  const punch = (date, time, makeupType) => ({ person: 'E1', date, time, source: '测试', makeupType })
  const half = analyze(make({
    punches: [punch('2026-11-02', '09:31:00'), punch('2026-11-02', '18:00:00')],
  }), '2026-11-30')
  const halfRow = half.daily.find((d) => d.date === '2026-11-02')
  assert.match(halfRow.status, /旷工半天/)
  assert.equal(halfRow.absent, 240)
  assert.equal(halfRow.policyAbsent, 240)
  assert.equal(halfRow.worked, 240)

  const confirmed = analyze(make({
    punches: [punch('2026-11-02', '09:31:00'), punch('2026-11-02', '18:00:00')],
    resolutions: [{ person: 'E1', date: '2026-11-02', kind: '确认出勤' }],
  }), '2026-11-30')
  const confirmedRow = confirmed.daily.find((d) => d.date === '2026-11-02')
  assert.equal(confirmedRow.worked, 480)
  assert.equal(confirmedRow.absent, 0)
  assert.equal(confirmedRow.policyAbsent, 0)
  assert.equal(confirmedRow.pending, false)

  const full = analyze(make({ punches: [punch('2026-11-02', '09:31:00')] }), '2026-11-30')
  const fullRow = full.daily.find((d) => d.date === '2026-11-02')
  assert.match(fullRow.status, /旷工全天/)
  assert.doesNotMatch(fullRow.status, /未覆盖班次/)
  assert.equal(fullRow.absent, 480)
  assert.equal(fullRow.policyAbsent, 480)
  assert.equal(fullRow.worked, 0)

  const facts = analyze(make({
    punches: [
      punch('2026-11-02', '09:10:00', 'onDuty'),
      punch('2026-11-02', '18:00:00'),
      punch('2026-11-03', '09:00:00'),
      punch('2026-11-03', '18:10:00', 'offDuty'),
      punch('2026-11-04', '09:00:00'),
      punch('2026-11-04', '18:00:00'),
    ],
    leaves: [{ id: 'L1', person: 'E1', date: '2026-11-04', hours: 8, type: '年假', reason: '休假' }],
  }), '2026-11-30')
  assert.equal(facts.summary[0].makeupCount, 2)
  assert.equal(facts.summary[0].leaveCount, 1)
})

test('补签次数限制可通过考勤接口维护，旧人工请假写入接口已移除', async () => {
  const path = 'attendance/2024-07'
  let v = await call(path)
  const active = (await call('contacts')).contacts.find((c) => c.active)
  assert.ok(active, '测试需要至少一名在职员工')
  const person = active.id
  const act = async (action, body = {}, status = 200) => {
    const res = await call(path, { version: v.period.version, action, ...body }, status)
    if (status === 200) v = res
  }
  const wrongMorning = await call(path, { version: v.period.version, action: 'punch', person, date: '2024-07-01', time: '09:10', makeupType: 'offDuty' }, 400)
  assert.match(wrongMorning.error, /补签类型与打卡时间不符/)
  const wrongAfternoon = await call(path, { version: v.period.version, action: 'punch', person, date: '2024-07-01', time: '18:10', makeupType: 'onDuty' }, 400)
  assert.match(wrongAfternoon.error, /补签类型与打卡时间不符/)
  await act('punch', { person, date: '2024-07-01', time: '09:10', makeupType: 'onDuty' })
  await act('punch', { person, date: '2024-07-02', time: '09:10', makeupType: 'onDuty' }, 400)
  for (const date of ['2024-07-03', '2024-07-04', '2024-07-05'])
    await act('punch', { person, date, time: '18:10', makeupType: 'offDuty' })
  await act('punch', { person, date: '2024-07-06', time: '18:10', makeupType: 'offDuty' }, 400)
  assert.equal(v.analysis.summary[0].makeupCount, 4)
  await act('leave', { person, date: '2024-07-07', hours: 8, type: '年假' }, 400)
  await act('leave', { id: 'legacy', remove: true }, 400)
  const csv = `工号,日期,上班时间,下班时间\n${active.empNo},2024-07-01,09:00,18:00`
  async function importFile(token) {
    const fd = new FormData()
    fd.append('file', new Blob([csv]), 'attendance.csv')
    fd.append('version', String(v.period.version))
    if (token) fd.append('token', token)
    return call(path + '/import', fd)
  }
  const preview = await importFile()
  assert.equal(preview.errors.length, 0)
  v = await importFile(preview.token)
  assert.equal(v.period.punches.length, 2)
  assert.equal(v.analysis.summary[0].makeupCount, 0)
})

test('锁定月份仍可保存扣款规则，其他考勤规则仍被拦截',async()=>{
  const path='attendance/2024-06'
  const bytes=new Blob(['工号,日期,上班时间,下班时间\n001,2024-06-03,09:00,18:00'])
  async function file(version,token,content=bytes){
    const fd=new FormData()
    fd.append('file',content,'attendance.csv')
    fd.append('version',String(version))
    if(token)fd.append('token',token)
    return call(path+'/import',fd)
  }
  const preview=await file(0)
  assert.equal(preview.errors.length,0)
  let v=await file(0,preview.token)
  const person=v.period.people[0].id
  await setContactDates(person, { leaveDate: '2024-06-03' })
  v=await call(path,{version:v.period.version,action:'lock',confirmed:true})
  assert.ok(v.period.locked)
  const first=v.period
  const {sameAttendance}=await import('../server/src/payrollSource.ts')
  const run={month:first.month,source:{month:first.month,version:first.version,locked:first.locked,contentHash:first.contentHash}}
  assert.match(first.contentHash,/^[0-9a-f]{64}$/)
  const act=async(action,body={})=>{
    v=await call(path,{action,version:v.period.version,revision:v.period.revision,...body})
  }
  await act('unlock',{})
  assert.equal(sameAttendance(run,v.period),false)
  const again=await file(v.period.version)
  v=await file(v.period.version,again.token)
  await act('lock',{confirmed:true})
  assert.equal(v.period.version,first.version)
  assert.equal(v.period.contentHash,first.contentHash)
  assert.notEqual(v.period.revision,first.revision)
  assert.equal(sameAttendance(run,{...v.period,snapshot:v.analysis}),true)
  await call(path,{action:'unlock',version:first.version,revision:first.revision},400)
  await act('unlock',{})
  await act('settings',{rules:{...first.rules,grace:first.rules.grace+1},calendar:{}})
  await act('lock',{confirmed:true})
  assert.equal(v.period.version,first.version+1)
  assert.equal(sameAttendance(run,{...v.period,snapshot:v.analysis}),false)
  await act('unlock',{})
  await act('settings',{rules:first.rules,calendar:{}})
  await act('lock',{confirmed:true})
  assert.equal(v.period.version,first.version)
  await act('unlock',{})
  const changed=new Blob(['工号,日期,上班时间,下班时间\n001,2024-06-03,08:50,18:00'])
  const replacement=await file(v.period.version,undefined,changed)
  v=await file(v.period.version,replacement.token,changed)
  await act('lock',{confirmed:true})
  assert.equal(v.period.version,first.version+2)
  assert.notEqual(v.period.contentHash,first.contentHash)
  const rules={items:[{key:'迟到扣款',enabled:true,basis:'lateCount',free:1,step:1,amountCents:2000,capCents:3000}]}
  const saved=await call(path,{version:v.period.version,action:'penaltyRules',rules})
  assert.equal(saved.period.version,v.period.version)
  assert.equal(saved.period.penaltyRules.items.length,5)
  assert.equal(saved.period.penaltyRules.items[0].enabled,true)
  assert.equal(saved.period.penaltyRules.items[0].amountCents,2000)
  assert.ok(saved.period.penaltyRules.revision)
  await call(path,{version:saved.period.version,action:'settings',rules:saved.period.rules,calendar:{}},400)
  await call(path,{version:saved.period.version,action:'penaltyRules',rules:{items:[{key:'迟到扣款',mode:'无效方式'}]}},400)
  await setContactDates(person, { leaveDate: '' })
})

test('attendance scope follows the latest file while the full roster remains available for matching',async()=>{
  const path='attendance/2024-11'
  let dir=await call('contacts')
  for(const empNo of ['002','003']){
    dir=await call('contacts',{revision:dir.revision,department:'行政部',name:'考勤'+empNo,empNo,active:true,email:empNo+'@example.org',initialPassword:'onboarding-1234'})
  }
  for(const empNo of ['002','003'])
    await setContactDates(dir.contacts.find(c=>c.empNo===empNo).id, { hireDate: '2020-01-01' })
  dir=await call('contacts')
  const second=dir.contacts.find(c=>c.empNo==='002').id
  let v=await call(path)
  async function replace(rows){
    const send=token=>{
      const fd=new FormData()
      fd.append('version',String(v.period.version))
      if(token)fd.append('token',token)
      fd.append('file',new Blob(['工号,日期,上班时间,下班时间\n'+rows]),'考勤-'+rows.slice(0,3)+'.csv')
      return call(path+'/import',fd)
    }
    const preview=await send()
    assert.deepEqual(preview.errors,[])
    assert.ok(preview.sample[0].name)
    assert.deepEqual((await call(path)).period.importFile,v.period.importFile)
    v=await send(preview.token)
    assert.equal((await call(path)).period.importFile.name,'考勤-'+rows.slice(0,3)+'.csv')
  }
  await replace('001,2024-11-01,08:55,18:03')
  assert.deepEqual(v.period.people.map(c=>c.empNo),['001'])
  assert.equal(v.analysis.daily.length,30)
  assert.equal(v.analysis.summary.length,1)
  assert.equal(v.analysis.pending,v.analysis.summary[0].expected-1)
  await call(path,{action:'punch',person:second,date:'2024-11-01',time:'09:00',version:v.period.version},400)
  await replace('002,2024-11-01,09:10,18:03\n003,2024-11-01,,')
  assert.deepEqual(v.analysis.summary.map(c=>c.empNo),['002','003'])
  assert.equal(v.analysis.summary[1].pending,v.analysis.summary[1].expected)
  assert.equal(v.period.importedPeople,2)
  assert.ok(v.period.punches.every(r=>r.person===second))
  const third=v.period.people.find(p=>p.empNo==='003').id
  const wrongShift=await call(path,{action:'punch',person:second,date:'2024-11-01',time:'18:00',version:v.period.version},400)
  assert.match(wrongShift.error,/请使用上班补签额度/)
  v=await call(path,{action:'punch',person:second,date:'2024-11-01',time:'09:00',version:v.period.version})
  v=await call(path,{action:'punch',person:third,date:'2024-11-04',time:'09:00',version:v.period.version})
  v=await call(path,{action:'punch',person:second,date:'2024-11-04',time:'18:00',version:v.period.version})
  assert.equal(v.analysis.summary.find(s=>s.id===second).makeupCount,2)
  assert.equal(v.analysis.summary.find(s=>s.id===third).makeupCount,1)
})

test('员工独立登录、部门审批、半天请假及锁定后撤销', async () => {
  const directory = await call('contacts')
  const employee = directory.contacts.find(p => p.empNo === '002')
  const reviewer = directory.contacts.find(p => p.empNo === '003')
  const dept = await call('departments',{revision:directory.revision,name:'独立测试部'})
  await setContactDates(employee.id, { hireDate: '2025-01-02', leaveDate: '2025-01-03' })
  const updated = await call('contacts',{revision:(await call('contacts')).revision,department:'独立测试部',
    name:'跨部门测试',empNo:'L004',active:true,email:'l004@example.org',initialPassword:'onboarding-1234'})
  const outsider = updated.contacts.find(p => p.empNo === 'L004')
  for (const person of [employee, reviewer, outsider])
    await call('contacts/' + person.id + '/login', {
      username: person.id === employee.id ? 'self.002' : person.empNo,
      password: 'employee-ex1234',
    })
  await call('departments/reviewers', { department: employee.department, primary: reviewer.id, backup: employee.id })
  const adminCookie = cookie
  const { defaults } = await import('../shared/attendance.ts')
  const month = '2025-01'
  store.saveAttendance(month, {
    month, people: [{ ...employee, from: '2025-01-02', to: '2025-01-03' }],
    rules: defaults, calendar: {}, leaves: [], resolutions: [], events: [], version: 0,
    punches: ['13:00:00','18:00:00'].map(time => ({ person: employee.id, source: '文件导入', date: '2025-01-03', time })),
  })
  const signIn = async person => {
    assert.equal((await call('auth/login', { username: person.id === employee.id ? 'self.002' : person.empNo, password: 'employee-ex1234' })).ok, true)
    assert.equal((await call('auth/state')).role, 'employee')
  }
  await signIn(employee)
  assert.equal((await call('leave/requests')).hasApprovalAccess,true)
  assert.equal((await call('leave/requests')).isBackupApprover,true)
  await call('contacts', undefined, 403)
  await call('payroll/runs', undefined, 403)
  await call('contacts/' + employee.id + '/login', undefined, 403)
  const application = { from:'2025-01-02', to:'2025-01-03', startTime:'09:00', endTime:'12:00', type:'事假' }
  const weekend = { ...application, from:'2025-01-04', to:'2025-01-04' }
  assert.equal((await call('leave/duration?' + new URLSearchParams(weekend))).minutes, 0)
  assert.match((await call('leave/requests', weekend, 400)).error, /没有可计入考勤的工作时间/)
  const lunch = { ...application, to:application.from, startTime:'12:00', endTime:'13:00' }
  assert.match((await call('leave/requests', lunch, 400)).error, /没有可计入考勤的工作时间/)
  assert.equal((await call('leave/duration?' + new URLSearchParams(application))).minutes, 660)
  await call('leave/requests',{ ...application, to:application.from, endTime:'08:59' },400)
  await call('leave/requests', application, 201)
  await call('leave/requests', application, 400)
  const { requests: [request] } = await call('leave/requests')
  assert.equal(request.reason, '')
  const change = 'leave/requests/' + request.id
  await call(change, { action:'approve' }, 409)
  await signIn(outsider)
  const outsiderList = await call('leave/requests')
  assert.equal(outsiderList.requests.length, 0)
  assert.equal(outsiderList.hasApprovalAccess, false)
  await call(change, { action:'approve' }, 403)
  await signIn(reviewer)
  const reviewerList = await call('leave/requests')
  assert.equal(reviewerList.hasApprovalAccess, true)
  assert.equal(reviewerList.isBackupApprover, false)
  assert.equal(reviewerList.requests[0].canReview, true)
  assert.equal(reviewerList.requests[0].effectiveMinutes, 660)
  const originalPeriod = store.attendance(month)
  store.saveAttendance(month, { ...originalPeriod, calendar:{ '2025-01-02':false, '2025-01-03':false } })
  assert.equal((await call('leave/requests')).requests[0].effectiveMinutes, 0)
  assert.match((await call(change, { action:'approve' },400)).error, /没有可计入考勤的工作时间/)
  store.saveAttendance(month, originalPeriod)
  await call(change, { action:'approve' })
  cookie = adminCookie
  const attendance = 'attendance/' + month
  let view = await call(attendance)
  assert.equal(view.analysis.daily[1].status, '已请假')
  assert.equal(view.analysis.summary[0].pending, 0)
  assert.deepEqual(view.analysis.daily[2].approvedLeave,['事假 09:00–12:00'])
  assert.equal(view.analysis.daily[2].worked,300)
  const reimport = token => {
    const fd = new FormData()
    fd.append('file', new Blob(['工号,日期,上班时间,下班时间\n002,2025-01-03,13:00,18:00']), 'attendance.csv')
    fd.append('version', String(view.period.version))
    if (token) fd.append('token', token)
    return call(attendance + '/import', fd)
  }
  const reimportPreview = await reimport()
  view = await reimport(reimportPreview.token)
  assert.equal(view.analysis.daily[1].status, '已请假')
  assert.equal(view.analysis.daily[2].worked,300)
  view = await call(attendance, { action:'lock', version:view.period.version, confirmed:true })
  assert.ok(view.period.locked)
  await signIn(employee)
  await call(change, { action:'requestCancel' })
  assert.equal((await call('leave/requests')).requests[0].history.at(-1).note, '')
  await signIn(reviewer)
  await call(change, { action:'approve' })
  assert.deepEqual((await call('leave/requests')).requests[0].lockedMonths, [month])
  cookie = adminCookie
  assert.equal((await call(attendance)).analysis.daily[1].status, '已请假')
  view = await call(attendance)
  assert.equal(view.pendingLeaveSync, 1)
  view = await call(attendance, { action:'unlock', version:view.period.version })
  assert.equal(view.pendingLeaveSync, 0)
  assert.equal(view.analysis.daily[1].status, '无打卡')
  await call('contacts/' + reviewer.id + '/login', { username: 'SELF.002' }, 400)
  const directoryAfter = await call('contacts')
  await call('departments', { revision:directoryAfter.revision, previous:employee.department, name:'流程测试部' })
  const savedReviewers = await call('departments/reviewers')
  assert.equal(savedReviewers.reviewers['流程测试部'].primary, reviewer.id)
  assert.equal(savedReviewers.reviewers[employee.department], undefined)
  const settings = await call('contacts/' + employee.id + '/login')
  assert.equal(settings.username, 'self.002')
  assert.equal(settings.defaultUsername, employee.empNo)
  assert.equal(settings.enabled, true)
  const latest = await call('contacts')
  const savedEmployee = latest.contacts.find(c => c.id === employee.id)
  const updatedProfile = await call('contacts', { ...savedEmployee, revision: latest.revision, useEmployeeNumber: true, position: '测试岗位' })
  assert.equal(updatedProfile.contacts.find(c => c.id === employee.id).position, '测试岗位')
  assert.equal((await call('contacts/' + employee.id + '/login')).username, employee.empNo)
  assert.equal((await call('auth/login', { username: employee.empNo, password:'employee-ex1234' })).ok, true)
  const profile = await call('auth/state')
  assert.equal(profile.employeeId, employee.id)
  assert.equal(profile.employeeName, employee.name)
  const oldSession = cookie
  await call('auth/password', { currentPassword:'incorrect-password', newPassword:'Pass1234' }, 400)
  await call('auth/password', { currentPassword:'employee-ex1234', newPassword:'Pass123' }, 400)
  await call('auth/password', { currentPassword:'employee-ex1234', newPassword:'a'.repeat(17) }, 400)
  await call('auth/password', {
    employeeId: reviewer.id, currentPassword:'employee-ex1234', newPassword:'Pass1234',
  })
  assert.notEqual(cookie, oldSession)
  assert.equal((await call('auth/state')).employeeId, employee.id)
  cookie = oldSession
  await call('auth/password', { currentPassword:'Pass1234', newPassword:'another-new1234' }, 401)
  assert.equal((await call('auth/login', { username:employee.empNo, password:'employee-ex1234' })).ok,false)
  assert.equal((await call('auth/login', { username:employee.empNo, password:'Pass1234' })).ok,true)
  await signIn(reviewer)
  cookie = adminCookie
  await call('auth/password', { currentPassword:'test-secret', newPassword:'another-new1234' },403)
  await setContactDates(employee.id, { hireDate: '2020-01-01', leaveDate: '' })
})

test('精确请假时间按工作时段计算，保留其余工时，并兼容历史半天记录', async () => {
  const { approvedLeaveRows } = await import('../shared/leave.ts')
  const { analyze, defaults } = await import('../shared/attendance.ts')
  const month = '2025-01'
  const date = month + '-03'
  const period = {
    month, people: [{ id:'test', empNo:'T1', name:'测试', department:'测试', from:date, to:date }],
    rules: defaults, calendar: {}, punches: [], leaves: [], resolutions: [], events: [], version: 0,
  }
  const request = { id:'test', employeeId:'test', type:'事假', from:date, to:date, status:'approved' }
  const precise = approvedLeaveRows(period,[{ ...request, startTime:'10:30', endTime:'14:00' }])
  assert.equal(Math.round(precise[0].hours * 60),150)
  period.approvedLeaves = precise
  period.punches = ['09:00:00','18:00:00'].map(time => ({person:'test',date,time,source:'文件导入'}))
  const row = analyze(period,'2025-02-01').daily[2]
  assert.equal(row.worked,330)
  assert.equal(row.pending,false)
  assert.equal(row.status,'已请假')
  assert.equal(row.requiredMinutes,330)
  const overLimit = { ...period, resolutions:[{ person:'test', date, kind:'自定义核对', worked:0, absent:480 }] }
  const flagged = analyze(overLimit,'2025-02-01').daily[2]
  assert.equal(flagged.pending,true)
  assert.match(flagged.status,/需重新核对/)
  assert.equal(flagged.absent,0)
  const legacy = approvedLeaveRows(period,[{ ...request, startHalf:'am', endHalf:'am' }])
  assert.deepEqual(legacy[0].halves,{am:true,pm:false})
  assert.equal(Math.round(legacy[0].hours * 60),180)
})

test('部分时段请假按迟到累计，早退不重复计入已批准请假', async () => {
  const { approvedLeaveRows } = await import('../shared/leave.ts')
  const { analyze, defaults } = await import('../shared/attendance.ts')
  const month = '2025-01', date = month + '-03'
  const base = {
    month, people: [{ id:'test', empNo:'T1', name:'测试', department:'测试', from:date, to:date }],
    rules: defaults, calendar: {}, punches: [], leaves: [], resolutions: [], events: [], version: 0,
  }
  const check = (startTime, endTime, times, type='事假') => {
    const period = { ...base }
    period.approvedLeaves = approvedLeaveRows(period, [
      { id:'r', employeeId:'test', type, from:date, to:date, startTime, endTime, status:'approved' },
    ])
    period.punches = times.map(time => ({ person:'test', date, time, source:'文件导入' }))
    return analyze(period, '2025-02-01').daily.find(row => row.date === date)
  }
  // 下午请假后离岗未返回：早退只算未覆盖的 17:00–18:00，不重复计入已批病假
  const early = check('15:00','17:00',['09:00','12:00','13:00','15:00'],'病假')
  assert.equal(early.worked,300)
  assert.equal(early.early,60)
  assert.equal(early.late,0)
  assert.equal(early.pending,true)
  const returned = check('15:00','17:00',['09:00','12:00','13:00','15:00','17:00','18:00'],'病假')
  assert.equal(returned.worked,360)
  assert.equal(returned.early,0)
  assert.equal(returned.pending,false)
  // 部分请假后到岗晚于旷工阈值：按迟到累计，不升级为旷工半天
  const late = check('09:00','10:00',['10:40','12:00','13:00','18:00'])
  assert.equal(late.late,40)
  assert.equal(late.worked,380)
  assert.equal(late.absent,0)
  assert.equal(late.policyAbsent,0)
  assert.equal(late.status,'迟到')
  assert.equal(late.pending,true)
  // 无请假时 9:30 后签到仍按公司制度判旷工半天
  const noLeave = { ...base, rules: { ...defaults, punches:4 }, punches: ['09:40','12:00','13:00','18:00'].map(time => ({ person:'test', date, time, source:'文件导入' })) }
  const absent = analyze(noLeave, '2025-02-01').daily.find(row => row.date === date)
  assert.equal(absent.policyAbsent,240)
  assert.equal(absent.worked,300)
  assert.equal(absent.absent,180)
  assert.equal(absent.worked + absent.absent,480)
  assert.match(absent.status,/旷工半天/)
  const afternoonShort = { ...noLeave, punches: noLeave.punches.map(p =>
    p.time === '18:00' ? { ...p, time:'17:00' } : p) }
  const short = analyze(afternoonShort, '2025-02-01').daily.find(row => row.date === date)
  assert.equal(short.worked,240)
  assert.equal(short.early,60)
  const acrossLunch = check('09:00','11:00',['13:00','18:00'])
  assert.equal(acrossLunch.late,60)
  assert.equal(acrossLunch.worked,300)
  // 上午请 2 小时正常出勤不受影响
  const morning = check('09:00','11:00',['11:00','18:00'])
  assert.equal(morning.worked,360)
  assert.equal(morning.late,0)
  assert.equal(morning.early,0)
  assert.equal(morning.pending,false)
})

test('自定义核对覆盖异常日工时与扣项，并纳入锁定内容指纹', async () => {
  const { dates } = await import('../shared/attendance.ts')
  const directory = await call('contacts')
  const person = directory.contacts.find(c => c.active).id
  const path = 'attendance/2024-05', day = '2024-05-01'
  let v = await call(path)
  const calendar = Object.fromEntries(dates('2024-05').map(d => [d, d === day]))
  v = await call(path, { version: v.period.version, action: 'settings', rules: v.period.rules, calendar })
  assert.ok(v.analysis.daily.some(d => d.person === person && d.date === day && d.pending))
  const act = async (body, status = 200) => {
    const res = await call(path, { version: v.period.version, action: 'resolve', ...body }, status)
    if (status === 200) v = res
    return res
  }
  await act({ person, date: day, kind: '自定义核对', worked: -1, late: 0, early: 0, absent: 0 }, 400)
  await act({ person, date: day, kind: '自定义核对', worked: 100.5, late: 0, early: 0, absent: 0 }, 400)
  await act({ person, date: day, kind: '自定义核对', worked: 400, late: 0, early: 0, absent: 100 }, 400)
  await act({ person, date: day, kind: '自定义核对', worked: 300 }, 400)
  for (const row of v.analysis.daily.filter(d => d.pending))
    await act(row.person === person
      ? { person, date: day, kind: '自定义核对', worked: 200, late: 30, early: 20, absent: 200 }
      : { person: row.person, date: row.date, kind: '自定义核对', worked: 0, late: 0, early: 0, absent: 0 })
  const summary = v.analysis.summary.find(s => s.id === person)
  assert.equal(v.analysis.pending, 0)
  assert.equal(summary.worked, 200)
  assert.equal(summary.late, 30)
  assert.equal(summary.early, 20)
  assert.equal(summary.absent, 200)
  assert.equal(summary.policyAbsent, 0)
  assert.equal(v.analysis.daily.find(d => d.person === person && d.date === day).status, '自定义核对')
  v = await call(path, { version: v.period.version, action: 'lock', confirmed: true })
  const firstHash = v.period.contentHash
  v = await call(path, { version: v.period.version, action: 'unlock' })
  v = await call(path, { version: v.period.version, action: 'undo', person, date: day })
  await act({ person, date: day, kind: '自定义核对', worked: 250, late: 10, early: 0, absent: 150 })
  const locked = await call(path, { version: v.period.version, action: 'lock', confirmed: true })
  assert.notEqual(locked.period.contentHash, firstHash)
})

test('员工本人可查看已锁定月份的出勤月历，且无法看到他人数据', async () => {
  const { analyze, dates, defaults } = await import('../shared/attendance.ts')
  const { employeeVerifier } = await import('../server/src/auth.ts')
  const adminCookie = cookie
  const directory = await call('contacts')
  const [a, b] = directory.contacts.filter(c => c.active).slice(0, 2)
  assert.ok(a && b)
  for (const c of [a, b]) store.saveLeaveAccount(c.id, employeeVerifier('calendar-te1234'))
  const month = '2025-04', day = '2025-04-01'
  const period = {
    month, people: [a, b], rules: structuredClone(defaults),
    calendar: Object.fromEntries(dates(month).map(d => [d, d === day])),
    punches: [
      { person: a.id, date: day, time: '08:55:00', source: '文件导入' },
      { person: a.id, date: day, time: '18:00:00', source: '文件导入' },
      { person: b.id, date: day, time: '09:20:00', source: '文件导入' },
      { person: b.id, date: day, time: '18:00:00', source: '文件导入' },
    ],
    leaves: [], resolutions: [], events: [], version: 3, locked: new Date().toISOString(),
  }
  period.snapshot = analyze(period, '2025-04-02', 600)
  store.saveAttendance(month, period)
  const signIn = async person => {
    const r = await fetch(base + 'auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: person.empNo, password: 'calendar-te1234' }),
    })
    const setCookie = r.headers.get('set-cookie')
    assert.ok(setCookie)
    cookie = setCookie.split(';')[0]
    assert.equal((await call('auth/state')).role, 'employee')
  }
  try {
    await signIn(a)
    const personal = await call('leave/my-attendance')
    assert.ok(personal.months.includes(month))
    assert.equal(personal.today.date, new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10))
    assert.equal(typeof personal.today.workday, 'boolean')
    assert.ok(personal.today.rules.start && Array.isArray(personal.today.leave))
    const mine = await call('leave/my-attendance/' + month)
    assert.equal(mine.daily.length, dates(month).length)
    assert.equal(mine.daily.find(d => d.date === day).late, 0)
    assert.equal(mine.summary.worked, 480)
    assert.ok(!JSON.stringify(mine).includes(b.empNo))
    await call('leave/my-attendance/2025-05', undefined, 400)
    await signIn(b)
    const other = await call('leave/my-attendance/' + month)
    assert.equal(other.daily.find(d => d.date === day).late, 20)
    assert.ok(!JSON.stringify(other).includes(a.empNo))
  } finally {
    cookie = adminCookie
  }
  await call('leave/my-attendance', undefined, 400)
})

test('年假额度：司龄分档、当年折算、次年重置与配置校验', async () => {
  const { defaultLeaveQuotaConfig, fullYearsAsOf, quotaDaysFor, validateLeaveQuotaConfig }
    = await import('../shared/leaveQuota.ts')
  const config = defaultLeaveQuotaConfig('rev')
  assert.equal(config.hoursPerDay, 8)
  assert.deepEqual(config.tiers.map(t => t.days), [5, 10, 15])
  assert.equal(fullYearsAsOf('2020-05-10', '2025-01-01'), 4)
  assert.equal(fullYearsAsOf('2020-01-01', '2025-01-01'), 5)
  assert.equal(quotaDaysFor('2025', 'e', '2020-01-01', config), 10)
  assert.equal(quotaDaysFor('2025', 'e', '2015-01-01', config), 15)
  assert.equal(quotaDaysFor('2025', 'e', '2024-01-01', config), 5)
  assert.equal(quotaDaysFor('2025', 'e', '2025-01-01', config), 0)
  assert.equal(quotaDaysFor('2025', 'e', '2025-06-01', config), 0)
  assert.equal(quotaDaysFor('2025', 'e', '2024-03-01', config), 4.17)
  assert.equal(quotaDaysFor('2026', 'e', '2024-03-01', config), 5)
  assert.equal(quotaDaysFor('2026', 'e', '2025-06-01', config), 2.92)
  assert.equal(quotaDaysFor('2027', 'e', '2025-06-01', config), 5)
  assert.equal(quotaDaysFor('2027', 'e', undefined, config), 0)
  const adjusted = validateLeaveQuotaConfig({
    ...config, adjustments: [{ employeeId: 'e', year: '2025', days: 2 }],
  }, 'rev')
  assert.equal(quotaDaysFor('2025', 'e', '2020-01-01', adjusted), 12)
  assert.equal(quotaDaysFor('2026', 'e', '2020-01-01', adjusted), 10)
  assert.throws(() => validateLeaveQuotaConfig({
    ...config, tiers: [{ minYears: 1, maxYears: 4, days: 5 }, { minYears: 6, maxYears: null, days: 10 }],
  }, 'rev'), /司龄区间须连续/)
  assert.throws(() => validateLeaveQuotaConfig({ ...config, hoursPerDay: 0 }, 'rev'), /每天折算小时数/)
})

test('年假额度配置、入职日期、超额拦截与角色权限', async () => {
  const adminCookie = cookie
  try {
    const year = String(new Date(Date.now() + 8 * 3600000).getUTCFullYear())
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
    const config = await call('leave/quota-config')
    assert.deepEqual(config.tiers.map(t => t.days), [5, 10, 15])
    assert.equal(config.hoursPerDay, 8)
    const directory = await call('contacts')
    const baseDept = directory.contacts.find(c => c.active).department
    const created = await call('contacts', {
      revision: directory.revision, name: '年假测试', empNo: 'Q001',
      active: true, email: 'q001@example.org', department: baseDept,
      initialPassword: 'annual-leav1234',
    })
    const person = created.contacts.find(c => c.empNo === 'Q001')
    assert.equal(person.hireDate, today)
    await call('leave/quota/hire-date', { employeeId: person.id, hireDate: '2015-03-01' })
    assert.ok((await call('audit')).entries.some(a => a.action.includes('修改入职日期') && a.action.includes('Q001') && a.action.includes('2015-03-01')))
    const overview = await call('leave/quota/overview?year=' + year)
    const row = overview.employees.find(e => e.id === person.id)
    assert.equal(row.hireDate, '2015-03-01')
    assert.equal(row.days, 15)
    assert.equal(row.minutes, 15 * 8 * 60)
    await call('leave/quota-config', { ...config, revision: 'stale' }, 400)
    let saved = await call('leave/quota-config', {
      ...config, adjustments: [{ employeeId: person.id, year, days: -14 }],
    })
    assert.notEqual(saved.revision, config.revision)
    assert.ok((await call('audit')).entries.some(a => a.action.includes('年假额度调整') && a.action.includes('Q001') && a.action.includes('设置 -14 天')))
    await call('auth/login', { username: 'Q001', password: 'annual-leav1234' })
    assert.equal((await call('auth/state')).role, 'employee')
    assert.equal((await call('leave/quota')).mine.days, 1)
    assert.equal((await call('leave/requests')).annualQuota.days, 1)
    const { defaults } = await import('../shared/attendance.ts')
    const limitedMonth = year + '-12'
    const from = limitedMonth + '-01'
    const to = limitedMonth + '-02'
    store.saveAttendance(limitedMonth, {
      month: limitedMonth, people: [{ ...person, from: to, to }],
      rules: defaults, calendar: { [from]: true, [to]: true },
      punches: [], leaves: [], resolutions: [], events: [], version: 0,
    })
    const limitedLeave = { from, to, startTime: '09:00', endTime: '18:00', type: '年假' }
    assert.equal((await call('leave/duration?' + new URLSearchParams(limitedLeave))).minutes, 480)
    await call('leave/requests', limitedLeave, 201)
    assert.equal((await call('leave/quota')).mine.usedMinutes, 480)
    const limitedRequest = (await call('leave/requests')).requests.find(r => r.employeeId === person.id)
    await call('leave/requests/' + limitedRequest.id, { action: 'withdraw' })
    const apply = date => call('leave/requests', {
      from: date, to: date, startHalf: 'am', endHalf: 'pm', type: '年假',
    }, 201)
    await apply(year + '-01-05')
    const denied = await fetch(base + 'leave/requests', {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: year + '-01-06', to: year + '-01-06', startHalf: 'am', endHalf: 'pm', type: '年假' }),
    })
    const deniedBody = await denied.json()
    assert.equal(denied.status, 400)
    assert.match(deniedBody.error, /年假额度不足/)
    cookie = adminCookie
    const [first] = (await call('leave/requests')).requests.filter(r => r.employeeId === person.id)
    await call('leave/requests/' + first.id, { action: 'reject' })
    const rejected = (await call('leave/requests')).requests.find(r => r.id === first.id)
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.history.at(-1).note, '')
    await call('auth/login', { username: 'Q001', password: 'annual-leav1234' })
    const afterReject = await call('leave/quota')
    assert.equal(afterReject.mine.usedMinutes, 0)
    assert.equal(afterReject.mine.remainingDays, 1)
    await apply(year + '-01-06')
    cookie = adminCookie
    const [approved] = (await call('leave/requests')).requests.filter(r => r.employeeId === person.id)
    assert.equal(approved.status, 'pending')
    const lowered = await call('leave/quota-config', {
      ...saved, adjustments: [{employeeId: person.id, year, days:-15}],
    })
    await call('leave/requests/' + approved.id, {action:'approve'}, 400)
    assert.equal((await call('leave/requests')).requests.find(r => r.id === approved.id).status, 'pending')
    saved = await call('leave/quota-config', { ...saved, revision: lowered.revision })
    await call('leave/requests/' + approved.id, {action:'approve'})
    assert.equal((await call('leave/requests')).requests.find(r => r.id === approved.id).status, 'approved')
    assert.equal((await call('leave/quota/overview?year=' + year))
      .employees.find(e => e.id === person.id).usedDays, 1)
    await call('departments', { revision: (await call('contacts')).revision, name: '年假财务测试部' })
    const dir2 = await call('contacts')
    await call('contacts', {
      ...dir2.contacts.find(c => c.id === person.id), revision: dir2.revision, department: '年假财务测试部',
    })
    await setContactDates((await call('contacts')).contacts.find(c=>c.empNo==='Q001').id,{accessOverride:'finance'})
    await call('auth/login', { username: 'Q001', password: 'annual-leav1234' })
    assert.equal((await call('auth/state')).role, 'finance')
    await call('leave/quota-config', undefined, 403)
    await call('attendance/overtime-config', undefined, 403)
    await call('attendance/penalty-rules', undefined, 403)
    await call('leave/quota/overview')
    await call('leave/quota-config', saved, 403)
    await call('leave/quota/hire-date', { employeeId: person.id, hireDate: '2016-01-01' }, 403)
    cookie = adminCookie
    await setContactDates((await call('contacts')).contacts.find(c=>c.empNo==='Q001').id,{accessOverride:'hr'})
    await call('auth/login', { username: 'Q001', password: 'annual-leav1234' })
    assert.equal((await call('auth/state')).role, 'hr')
    assert.equal((await call('leave/quota-config')).revision, saved.revision)
    await call('leave/quota/hire-date', { employeeId: person.id, hireDate: '2015-03-01' })
  } finally {
    cookie = adminCookie
  }
})

test('加班申请、审批、1:1 折算调休与调休超额拦截', async () => {
  const adminCookie = cookie
  try {
    const year = String(new Date(Date.now() + 8 * 3600000).getUTCFullYear())
    const month = year + '-11'
    const workdayDate = month + '-10'
    const restdayDate = month + '-11'
    const { defaults } = await import('../shared/attendance.ts')
    const directory = await call('contacts')
    const dept = directory.contacts.find(c => c.active).department
    const created = await call('contacts', {
      revision: directory.revision, name: '加班测试', empNo: 'OT001',
      active: true, email: 'ot001@example.org', department: dept,
      initialPassword: 'overtime-te1234',
    })
    const person = created.contacts.find(c => c.empNo === 'OT001')
    store.saveAttendance(month, {
      month, people: [{ ...person, from: '2000-01-01' }], rules: defaults,
      calendar: { [workdayDate]: true, [restdayDate]: false },
      punches: [], leaves: [], resolutions: [], events: [], version: 0,
    })
    await call('auth/login', { username: 'OT001', password: 'overtime-te1234' })
    assert.equal((await call('auth/state')).role, 'employee')
    const duration = (date, startTime, endTime) =>
      call('overtime/duration?' + new URLSearchParams({ date, startTime, endTime }))
    const rangeDuration = (from, to, startTime, endTime) =>
      call('overtime/duration?' + new URLSearchParams({ from, to, startTime, endTime }))
    assert.equal((await duration(workdayDate, '18:30', '20:30')).minutes, 120)
    assert.equal((await duration(restdayDate, '10:00', '12:00')).minutes, 120)
    assert.equal((await duration(workdayDate, '22:00', '01:00')).minutes, 180)
    assert.equal((await duration(workdayDate, '14:00', '16:00')).minutes, 0)
    assert.equal((await rangeDuration(workdayDate, workdayDate, '18:30', '20:30')).minutes, 120)
    assert.equal((await rangeDuration(workdayDate, month + '-11', '22:00', '01:00')).minutes, 180)
    await assert.rejects(rangeDuration(workdayDate, workdayDate, '22:00', '01:00'), /结束日期和时间必须晚于开始日期和时间/)
    assert.deepEqual((await call('leave/quota')).comp, {
      earnedMinutes: 0, usedMinutes: 0, remainingMinutes: 0,
      earnedHours: 0, usedHours: 0, remainingHours: 0,
    })
    const compLeave = (date, startTime, endTime) => call('leave/requests', {
      from: date, to: date, startTime, endTime, type: '调休',
    }, 201)
    await assert.rejects(compLeave(month + '-12', '09:00', '11:00'), /调休额度不足/)
    const overtime = { date: workdayDate, startTime: '18:30', endTime: '20:30', reason: '发版' }
    await call('overtime/requests', overtime, 201)
    await call('overtime/requests', overtime, 400)
    await call('overtime/requests', { ...overtime, date: restdayDate, startTime: '08:00', endTime: '22:00' }, 400)
    await call('overtime/requests/' + (await call('overtime/requests')).requests[0].id, { action: 'approve' }, 409)
    assert.equal((await call('leave/quota')).comp.earnedMinutes, 0)
    cookie = adminCookie
    const [pending] = (await call('overtime/requests')).requests.filter(r => r.employeeId === person.id)
    assert.equal(pending.minutes, 120)
    await call('overtime/requests/' + pending.id, { action: 'approve' })
    cookie = ''
    await call('auth/login', { username: 'OT001', password: 'overtime-te1234' })
    assert.equal((await call('leave/quota')).comp.earnedHours, 2)
    assert.equal((await call('overtime/requests')).compQuota.remainingHours, 2)
    await compLeave(month + '-12', '09:00', '11:00')
    assert.deepEqual((await call('leave/quota')).comp, {
      earnedMinutes: 120, usedMinutes: 120, remainingMinutes: 0,
      earnedHours: 2, usedHours: 2, remainingHours: 0,
    })
    await assert.rejects(compLeave(month + '-16', '09:00', '10:00'), /调休额度不足/)
    cookie = adminCookie
    const [pendingLeave] = (await call('leave/requests')).requests.filter(r => r.employeeId === person.id)
    await call('leave/requests/' + pendingLeave.id, { action: 'reject' })
    await call('overtime/requests/' + pending.id, { action: 'withdraw' }, 409)
    assert.equal((await call('overtime/requests')).requests.find(r => r.id === pending.id).status, 'approved')
    cookie = ''
    await call('auth/login', { username: 'OT001', password: 'overtime-te1234' })
    await call('overtime/requests', { from: restdayDate, to: restdayDate, startTime: '10:00', endTime: '11:30' }, 201)
    const [restOvertime] = (await call('overtime/requests')).requests.filter(r => r.date === restdayDate)
    assert.equal(restOvertime.minutes, 90)
    assert.equal(restOvertime.toDate, undefined)
    await call('overtime/requests/' + restOvertime.id, { action: 'withdraw' })
    assert.equal((await call('overtime/requests')).requests.find(r => r.id === restOvertime.id).status, 'withdrawn')
    await call('overtime/requests', {
      from: month + '-12', to: month + '-13', startTime: '22:00', endTime: '01:00', reason: '夜间发版',
    }, 201)
    const [crossOvertime] = (await call('overtime/requests')).requests.filter(r => r.date === month + '-12')
    assert.equal(crossOvertime.minutes, 180)
    assert.equal(crossOvertime.toDate, month + '-13')
    await call('overtime/requests/' + crossOvertime.id, { action: 'withdraw' })
    cookie = adminCookie
    const overview = await call('leave/quota/overview?year=' + year)
    assert.equal(overview.employees.find(e => e.id === person.id)?.comp.earnedHours, 2)
    const cfg = await call('attendance/overtime-config')
    assert.equal(cfg.workdayStart, '')
    assert.deepEqual(cfg.excludedRanges, [])
    await call('attendance/overtime-config', {
      revision: cfg.revision,
      workdayStart: '19:00',
      excludedRanges: [{ start: '12:00', end: '14:00' }, { start: '13:00', end: '15:00' }],
    }, 400)
    const savedCfg = await call('attendance/overtime-config', {
      revision: cfg.revision,
      workdayStart: '19:00',
      excludedRanges: [{ start: '18:00', end: '19:00' }, { start: '12:00', end: '13:00' }],
    })
    assert.equal(savedCfg.workdayStart, '19:00')
    assert.deepEqual(savedCfg.excludedRanges, [
      { start: '12:00', end: '13:00' }, { start: '18:00', end: '19:00' },
    ])
    cookie = ''
    await call('auth/login', { username: 'OT001', password: 'overtime-te1234' })
    const configuredDuration = (from, to, startTime, endTime) =>
      call('overtime/duration?' + new URLSearchParams({ from, to, startTime, endTime }))
    assert.equal((await configuredDuration(workdayDate, workdayDate, '18:30', '20:30')).minutes, 90)
    assert.equal((await configuredDuration(restdayDate, restdayDate, '10:00', '15:00')).minutes, 240)
    assert.equal((await configuredDuration(restdayDate, restdayDate, '10:00', '20:00')).minutes, 480)
    cookie = adminCookie
    await call('attendance/overtime-config', {
      revision: savedCfg.revision, workdayStart: '', excludedRanges: [],
    })
  } finally {
    cookie = adminCookie
  }
})

test('人事可维护薪资档案但不能进入算薪与工资条发送', async () => {
  const adminCookie = cookie
  try {
    const dir = await call('contacts')
    const dept = '薪资档案人事测试部'
    await call('departments', { revision: dir.revision, name: dept })
    const dir2 = await call('contacts')
    const created = await call('contacts', {
      revision: dir2.revision, name: '人事薪资测试', empNo: 'HRP001',
      active: true, email: 'hrp001@example.org', department: dept,
      initialPassword: 'hr-payroll-1234',
    })
    await setContactDates((await call('contacts')).contacts.find(c=>c.empNo==='HRP001').id,{accessOverride:'hr'})
    cookie = ''
    await call('auth/login', { username: 'HRP001', password: 'hr-payroll-1234' })
    assert.equal((await call('auth/state')).role, 'hr')
    const person = created.contacts.find(c => c.empNo === 'HRP001')
    await call('payroll/insurance')
    await call('payroll/profiles', { employeeId: person.id, effectiveFrom: '2026-01', method: 'fixed', base: 8000 })
    const saved = (await call('payroll/profiles')).profiles.find(p => p.employeeId === person.id)
    assert.equal(saved.baseCents, 800000)
    await call('payroll/profiles/' + person.id + '/history')
    await call('payroll/runs', undefined, 403)
    await call('payroll/generate', { month: '2026-01' }, 403)
    await call('employees', undefined, 403)
    await call('payroll/profiles/' + person.id + '/2026-01', undefined, 200, 'DELETE')
    assert.equal((await call('payroll/profiles')).profiles.some(p => p.employeeId === person.id), false)
  } finally {
    cookie = adminCookie
  }
})

test('设置接口仅管理员与人事可读可写，财务与员工禁止', async () => {
  const adminCookie = cookie
  try {
    const dir = await call('contacts')
    const dept = '设置权限测试部'
    await call('departments', { revision: dir.revision, name: dept })
    const dir2 = await call('contacts')
    await call('contacts', {
      revision: dir2.revision, name: '设置权限测试', empNo: 'SET001',
      active: true, email: 'set001@example.org', department: dept,
      initialPassword: 'settings-pe1234',
    })
    const original = await call('attendance/penalty-rules')
    assert.ok(Array.isArray(original.items) && original.items.length)
    cookie = ''
    await call('auth/login', { username: 'SET001', password: 'settings-pe1234' })
    assert.equal((await call('auth/state')).role, 'employee')
    await call('attendance/penalty-rules', undefined, 403)
    await call('attendance/overtime-config', undefined, 403)
    await call('leave/quota-config', undefined, 403)
    await call('payroll/leave-pay', undefined, 403)
    cookie = adminCookie
    const { leaveTypes } = await import('../shared/leave.ts')
    const leavePayPolicy = await call('payroll/leave-pay', {
      rules: leaveTypes.map(type => ({ type, mode: 'paid', percent: 100, affectsFullAttendance: false })),
    })
    await setContactDates((await call('contacts')).contacts.find(c=>c.empNo==='SET001').id,{accessOverride:'finance'})
    cookie = ''
    await call('auth/login', { username: 'SET001', password: 'settings-pe1234' })
    assert.equal((await call('auth/state')).role, 'finance')
    await call('attendance/penalty-rules', undefined, 403)
    await call('attendance/penalty-rules', { rules: original }, 403, 'POST')
    await call('attendance/overtime-config', undefined, 403)
    await call('leave/quota-config', undefined, 403)
    await call('payroll/leave-pay/', leavePayPolicy, 403, 'POST')
    await call('payroll/leave-pay', { ...leavePayPolicy, revision: 'stale' }, 403, 'POST')
    assert.equal((await call('payroll/leave-pay')).revision, leavePayPolicy.revision)
    cookie = adminCookie
    await setContactDates((await call('contacts')).contacts.find(c=>c.empNo==='SET001').id,{accessOverride:'hr'})
    cookie = ''
    await call('auth/login', { username: 'SET001', password: 'settings-pe1234' })
    assert.equal((await call('auth/state')).role, 'hr')
    assert.equal((await call('attendance/penalty-rules')).revision, original.revision)
    const changed = {
      ...original,
      items: original.items.map(i => i.key === '迟到扣款' ? { ...i, enabled: !i.enabled } : i),
    }
    const saved = await call('attendance/penalty-rules', { rules: changed }, 200, 'POST')
    assert.notEqual(saved.revision, original.revision)
    await call('attendance/overtime-config')
    await call('leave/quota-config')
    assert.equal((await call('payroll/leave-pay', leavePayPolicy, 200, 'POST')).revision, leavePayPolicy.revision)
    cookie = adminCookie
    await call('attendance/penalty-rules', { rules: original }, 200, 'POST')
  } finally {
    cookie = adminCookie
  }
})

test('离职日期校验与按档案自动同步本月在岗名单，移除手动同步和在岗区间操作', async () => {
  const adminCookie = cookie
  try {
    const dir = await call('contacts')
    const dept = dir.contacts.find(c => c.active).department
    const created = await call('contacts', {
      revision: dir.revision, name: '离职日期测试', empNo: 'LD001',
      active: true, email: 'ld001@example.org', department: dept,
      initialPassword: 'leave-date-1234',
    })
    const person = created.contacts.find(c => c.empNo === 'LD001')
    await setContactDates(person.id, { leaveDate: '2026-02-30' }, 400)
    await setContactDates(person.id, { leaveDate: '2020-01-01' }, 400)
    await setContactDates(person.id, { hireDate: '2026-09-10', leaveDate: '2026-09-20' })

    const september = await call('attendance/2026-09')
    assert.equal(september.rosterChanged, undefined)
    const row = september.period.people.find(c => c.id === person.id)
    assert.equal(row?.from, '2026-09-10')
    assert.equal(row?.to, '2026-09-20')
    assert.ok(!(await call('attendance/2026-08')).period.people.some(c => c.id === person.id))
    assert.ok(!(await call('attendance/2026-10')).period.people.some(c => c.id === person.id))

    await call('attendance/2026-09', { version: september.period.version, action: 'sync' }, 400)
    await call('attendance/2026-09', {
      version: september.period.version, action: 'range', person: person.id,
      from: '2026-09-10', to: '2026-09-20',
    }, 400)

    const csv = (date) => '工号,日期,上班时间,下班时间\nLD001,' + date + ',09:00,18:00'
    const importCsv = async (content, version, token) => {
      const fd = new FormData()
      fd.append('file', new Blob([content]), 'attendance.csv')
      fd.append('version', String(version))
      if (token) fd.append('token', token)
      return call('attendance/2026-09/import', fd)
    }
    const outside = await importCsv(csv('2026-09-21'), september.period.version)
    assert.match(outside.errors.join(' '), /超出所选月份、在岗区间/)
    const inside = await importCsv(csv('2026-09-15'), september.period.version)
    assert.deepEqual(inside.errors, [])
    assert.equal(inside.added, 2)
    const imported = await importCsv(csv('2026-09-15'), september.period.version, inside.token)
    assert.deepEqual(imported.period.people.find(c => c.id === person.id)?.from, '2026-09-10')
    assert.equal(imported.analysis.summary.find(s => s.id === person.id)?.expected, 7)
    await setContactDates(person.id, { hireDate: '2020-01-01', leaveDate: '' })
  } finally {
    cookie = adminCookie
  }
})

test('login throttling and invalid certificate setting protection',async()=>{
  for(let i=0;i<5;i++) assert.equal((await call('auth/login',{username:'admin',password:'wrong'})).ok,false)
  await call('auth/login',{username:'admin',password:'wrong'},400)
  await call('settings',{allowInsecureTLS:true,password:'wrong'},400,'PUT')
})
