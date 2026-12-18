import { spawnSync } from 'node:child_process'

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import nodemailer from 'nodemailer'
const dir = mkdtempSync(join(tmpdir(), 'salary-test-'))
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
    schedule: { enabled: true },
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
const { tick } = await import('../server/src/scheduler.ts')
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
async function current() {
  const { employees, meta } = await call('employees')
  return { ids: employees.map((e) => e.id), revision: meta.batch.revision }
}
async function approve() {
  await call('batch', { ...(await current()), approve: true })
  return current()
}
const pay = '姓名,工号,邮箱,实发工资\n甲,001,a@example.org,1000'
test('production login and migration', async () => {
  await call('employees', undefined, 401)
  await call('auth/login', { password: 'test-secret' })
  assert.equal(store.schedule.enabled, false)
  assert.equal(store.logs[0].period, '2026-01/月度工资/1')
  assert.ok(existsSync(join(dir, 'db.json')))
  assert.ok(existsSync(join(dir, 'backups', store.backup())))
})
test('conflicting employee number, inactive contact and duplicate address block confirmation', async () => {
  await upload('姓名,工号,邮箱,状态\n甲,002,b@example.org,正常', 'contacts/import')
  await upload(pay)
  assert.equal(store.employees[0].empNo, '001')
  await call('batch', { ...(await current()), approve: true }, 400)
  await upload('姓名,工号,邮箱,状态\n甲,001,a@example.org,停用', 'contacts/import')
  await upload(pay)
  assert.equal(store.employees[0].valid, false)
  await upload('姓名,工号,邮箱,状态\n甲,001,a@example.org,正常', 'contacts/import')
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
})
test('new period, unknown SMTP outcome, human reconciliation, partial rejection', async () => {
  await upload(pay, 'import', '2026-11.csv')
  const req = await approve()
  mode = 'timeout'
  await call('send', req)
  assert.equal(store.logs[0].status, 'unknown')
  assert.equal((await call('history')).batches.find(b=>b.id===store.batch.id).uncertain,1)
  await call('send', { ...req, force: true }, 400)
  await call('reconcile', { ...req, id: req.ids[0], status: 'failed' })
  mode = 'bounce'
  await call('send', req)
  assert.equal(store.logs[0].status, 'failed')
  assert.equal(calls, 3)
})
test('a due schedule can run once only, and editing invalidates it', async () => {
  mode = 'ok'
  const req = await current()
  await call('schedule', { ...req, enabled: true }, 200, 'PUT')
  store.batch.due = new Date(Date.now() - 1000).toISOString()
  await tick()
  await tick()
  assert.equal(calls, 4)
  assert.equal(store.schedule.enabled, false)
  assert.equal(store.claim(store.batch.due), false)
  const id = store.batch.id
  await call('schedule', { ...req, enabled: true }, 200, 'PUT')
  await call('employees/resolve', {})
  assert.equal(store.schedule.enabled, false)
  assert.equal(store.batch.approved, false)
  assert.notEqual(store.batch.id, id)
  assert.equal((await call('history/' + id)).logs[0].status, 'success')
  const history=await call('history')
  assert.ok(history.audit.length)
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
test('login throttling and invalid certificate setting protection',async()=>{
  for(let i=0;i<5;i++) assert.equal((await call('auth/login',{password:'wrong'})).ok,false)
  await call('auth/login',{password:'wrong'},400)
  await call('settings',{allowInsecureTLS:true,password:'wrong'},400,'PUT')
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
    {key:'工号',value:'0012'}, {key:'部门',value:'隐藏部门'},
    {key:'基本工资',value:'6000'}, {key:'应发合计',value:'6000',bold:true},
    {key:'减',value:'',bold:true}, {key:'养老保险',value:'480'},
    {key:'实发总计',value:'5520',bold:true}, {key:'备注',value:'<a> & 测试'}
  ]}
  const style = {company:'',color:'#008575',logo:'',hidden:['部门']}
  for (const render of [renderHtml,renderText]) {
    const body = render(emp,'月度工资','',style)
    assert.match(body,/0012[\s\S]*工资收入[\s\S]*6,000\.00[\s\S]*扣款明细[\s\S]*480\.00[\s\S]*5,520\.00[\s\S]*备注/)
    assert.doesNotMatch(body,/隐藏部门/)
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
