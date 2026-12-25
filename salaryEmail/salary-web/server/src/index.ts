import { passwordHint, validEmployeePassword } from '../../shared/employeePassword'
import { APP_ENV, loadedEnvFiles } from './env' // 必须第一个导入：先加载 .env / .env.{环境} / .env.local

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import cookieParser from 'cookie-parser'
import multer from 'multer'
import { loadSettings, saveSettings, toView, MASK } from './config'
import { EMAIL_RE, resolveEmails, review, fingerprint, subjectOf, requireApproved } from './review'
import { store, period, statusKey, empNoKey, type LastStatus } from './store'
import { formatBeijingTime } from '../../shared/beijingTime'
import { registerLeave } from './leave'
import { registerOvertime } from './overtime'
import { registerAttendance } from './attendance'
import { registerDirectory } from './directory'
import { sensitiveAction, roleNames } from './audit'
import { batchIssue } from './payrollSource'
import { registerPayroll } from './payroll'
import { parseWorkbook, type ParseOptions } from './excel'
import { payroll } from '../../shared/payroll'
import { mainValue, renderHtml, renderText, validateStyle } from './render'

import { initScheduler, runScheduled, saveSchedule, scheduleState } from './scheduler'
import { createTransport, normalizeError, sendMail, splitAddresses, verifyConnection } from './mailer'
import { changeEmployeePassword, verifyPassword, authEnabled, isLoggedIn, login, logout, requireAuth } from './auth'
import type {
  Employee,
  EmployeeSummary,
  ImportResult,
  JobStatus,
  LogEntry,
  Settings,
} from '../../shared/types'

const PORT = Number(process.env.PORT || 3001)
const app = express()
app.use(express.json({ limit: '5mb' }))
app.use(cookieParser())

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const now = () => new Date().toISOString()
/** 从当前批次来源工资条补齐请假汇总，让已载入的旧快照也能在邮件备注中显示请假详情 */
function withLeaveRecords(emp: Employee): Employee {
  if (emp.leaveRecords?.length) return emp
  const run = store.batch?.payrollId ? store.payrollRun(store.batch.payrollId) : undefined
  const records = run?.rows.find(r => r.empNo && r.empNo === emp.empNo)?.attendance.leavePay?.records
  return records?.length ? { ...emp, leaveRecords: records } : emp
}
const host = process.env.HOST || '127.0.0.1'
if (
  !authEnabled() &&
  (APP_ENV === 'production' || process.env.NODE_ENV === 'production' || host !== '127.0.0.1')
)
  throw Error('请先配置 WEB_PASSWORD，再启动服务')
let active: Job | null = null
function idle() {
  if (active) throw Error('正在发送，请等待当前任务结束')
}
interface Job extends JobStatus {
  cancel: boolean
}
const jobs = new Map<string, Job>()

function lastStatusOf(map: Map<string, LastStatus>, e: Employee) {
  return (e.empNo ? map.get(empNoKey(e.empNo)) : undefined) ?? map.get(statusKey(e))
}

function summaries(): EmployeeSummary[] {
  const map = store.lastStatusMap()
  return store.employees.map((e) => {
    const st = lastStatusOf(map, e)
    return {
      id: e.id,
      empNo: e.empNo,
      sheet: e.sheet,
      name: e.name,
      email: e.email,
      valid: e.valid,
      total: mainValue(e),
      lastStatus: st?.status ?? null,
      lastError: st?.error,
      lastTime: st?.time,
      emailSource: e.emailSource ?? (e.email ? 'sheet' : 'none'),
    }
  })
}

function startJob(ids: string[], revision: string, force = false, simulation = false) {
  idle()
  const batch = simulation ? store.batch : requireApproved(revision)
  if (!batch || batch.revision !== revision) throw Error('工资批次已变化，请刷新')
  if (simulation) {
    const report = review()
    if (!report.ok) throw Error(report.issues.find((i) => i.level === 'error')!.text)
  }
  const s = loadSettings()
  if (!simulation && (!s.smtpUser || !s.smtpPass)) throw Error('请先配置 SMTP')
  if (!ids.length || new Set(ids).size !== ids.length) throw Error('请选择人员且不可重复')
  const statuses = store.lastStatusMap()
  const employees = new Map(store.employees.map((e) => [e.id, e]))
  const rows = ids.map((id) => {
    const emp = employees.get(id)
    if (!emp) throw Error('人员已变动，请刷新')
    const last = lastStatusOf(statuses, emp)?.status
    if (last === 'unknown' || last === 'sending') throw Error(emp.name + ' 的发送结果待核对，请先核对发件箱')
    return { emp: structuredClone(emp), skip: !force && last === 'success' }
  })
  const job = makeJob(ids)
  Object.assign(job, { simulation, batchId: batch.id, period: period(batch) })
  active = job
  const completion = (async () => {
    const transport = simulation ? null : createTransport(s)
    try {
      for (const { emp, skip } of rows) {
        if (job.cancel) break
        const { id, name, email, sheet, empNo } = emp
        const result = { id, name, email }
        if (skip) {
          job.skipped++
          job.done++
          job.results.push({ ...result, ok: false, skipped: true })
          continue
        }
        const subject = subjectOf(emp, s)
        const slip = withLeaveRecords(emp)
        const mail = {
          from: { name: s.senderName, address: s.smtpUser },
          to: email,
          bcc: splitAddresses(s.bcc),
          subject,
          html: renderHtml(slip, subject, s.footer, s.style),
          text: renderText(slip, subject, s.footer, s.style),
        }
        if (!transport) {
          job.done++
          job.success++
          job.results.push({ ...result, ok: true })
          if (job.done % 50 === 0) await sleep(1)
          continue
        }
        const log: LogEntry = {
          id: crypto.randomUUID(),
          batchId: batch.id,
          period: period(batch),
          name,
          email,
          sheet,
          empNo,
          time: now(),
          status: 'sending',
        }
        store.record(log)
        for (let attempt = 0; ; attempt++) {
          try {
            log.messageId = await sendMail(transport, mail)
            log.status = 'success'
            log.sent = {
              subject,
              from: s.senderName ? `${s.senderName} <${s.smtpUser}>` : s.smtpUser,
              to: email,
              bcc: mail.bcc,
              month: batch.month,
              type: batch.type,
              version: batch.version,
              sheet,
              html: mail.html,
              text: mail.text,
              items: structuredClone(emp.items),
            }
            break
          } catch (e: any) {
            const code = Number(e.responseCode)
            if (code >= 400 && code < 500 && attempt < s.retry && !job.cancel) {
              await sleep(1500)
              if (!job.cancel) continue
            }
            log.status =
              code >= 400 || e.rejectedMain || ['EAUTH', 'EENVELOPE', 'EDNS', 'ECONNECTION'].includes(e.code)
                ? 'failed'
                : 'unknown'
            log.error = (log.status === 'unknown' ? '状态未知，请核对发件箱。' : '') + normalizeError(e)
            break
          }
        }
        log.time = now()
        if (log.sent) log.sent.sentAt = log.time
        store.record(log)
        const ok = log.status === 'success'
        if (log.status === 'unknown') job.unknown++
        else if (ok) job.success++
        else job.failed++
        job.done++
        job.results.push({ ...result, ok, unknown: log.status === 'unknown', error: log.error })
        if (job.done < rows.length && !job.cancel) await sleep(s.delayMs)
      }
    } finally {
      transport?.close()
    }
  })()
    .catch((e) => {
      job.error = normalizeError(e)
      job.cancel = true
      console.error('任务中断', job.error)
    })
    .finally(() => {
      active = null
      job.state = job.cancel ? 'cancelled' : 'done'
      job.endedAt = Date.now()
      if (!simulation)
        try {
          store.saveReport(job)
        } catch (e) {
          job.error = '报告保存失败，请核对发送日志'
          console.error(e)
        }
      setTimeout(() => jobs.delete(job.id), 3600000).unref()
    })
  return { job, completion }
}

// ------------------------------------------------------------------ 路由

const attempts = new Map<string, { count: number; until: number }>()
function checkPassword(req: Request, authenticate: () => boolean, employeeId?: string) {
  const key = employeeId ? 'password:' + employeeId : req.ip || 'local'
  const old = attempts.get(key)
  const entry = old && old.until > Date.now() ? old : { count: 0, until: Date.now() + 15 * 60000 }
  if (entry.count >= 5) throw Error('验证失败次数过多，请 15 分钟后再试')
  if (authenticate()) {
    attempts.delete(key)
    return true
  }
  entry.count++
  attempts.set(key, entry)
  return false
}
app.use(
  '/api',
  (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET' && req.headers['sec-fetch-site'] === 'cross-site')
      return res.status(403).json({ error: '拒绝跨站请求' })
    next()
  },
  requireAuth,
  (req, res, next) => {
    if (req.method !== 'GET') {
      if (active && !req.path.startsWith('/job/') && !req.path.startsWith('/auth/'))
        return res.status(409).json({ error: '发送中，暂不能修改或启动其他任务' })
      // 必须在请求进入时取路由：响应结束时 req.path 已恢复成带 /api 的完整路径
      const label = sensitiveAction(req.method, req.path)
      const before = store.auditSequence()
      res.on('finish', () => {
        if (!label || before !== store.auditSequence()) return
        const actor = res.locals.employeeId ? '员工 ' + res.locals.employeeId : res.locals.role || req.ip || 'local'
        const failed = res.statusCode >= 400 ? ' · 失败（' + res.statusCode + '）' : ''
        store.audit(actor, label + failed)
      })
    }
    next()
  },
)

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next)

app.get('/api/auth/state', (req, res) => {
  const employeeId = res.locals.employeeId
  const employeeName = employeeId ? store.contacts.find(c => c.id === employeeId)?.name : undefined
  res.json({ role:res.locals.role, employeeId, employeeName, needPassword: authEnabled(), loggedIn: authEnabled() ? isLoggedIn(req) : true })
})

app.post('/api/auth/login', (req, res) => {
  const pwd = String(req.body?.password ?? '')
  const username = String(req.body?.username ?? req.body?.empNo ?? '').trim()
  const ok = checkPassword(req, () => login(res, username, pwd))
  if (!ok) store.audit(req.ip || 'local', '登录失败 · 账号 ' + (username || '未填写'))
  res.json(ok ? { ok: true } : { ok: false, error: '账号或密码不正确' })
})

app.post('/api/auth/password', (req, res) => {
  const employeeId = res.locals.employeeId
  if (!employeeId) return res.status(403).json({ error: '请使用员工个人账号登录' })
  const { currentPassword, newPassword } = req.body ?? {}
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 128)
    return res.status(400).json({ error: '请输入有效的当前密码' })
  if (!validEmployeePassword(newPassword))
    return res.status(400).json({ error: '新密码须为 ' + passwordHint })
  if (newPassword === currentPassword)
    return res.status(400).json({ error: '新密码需与当前密码不同' })
  if (!checkPassword(req, () => changeEmployeePassword(res, employeeId, currentPassword, newPassword), employeeId))
    return res.status(400).json({ error: '当前密码不正确' })
  res.json({ ok: true })
})

app.post('/api/auth/logout', (_req, res) => {
  logout(res)
  res.json({ ok: true })
})

app.get('/api/settings', (_req, res) => res.json(toView(loadSettings())))

app.put('/api/settings', (req, res) => {
  const cur = loadSettings()
  const body = req.body ?? {}
  const next: Settings = {
    ...cur,
    smtpHost: String(body.smtpHost ?? cur.smtpHost).trim(),
    smtpPort: Number(body.smtpPort ?? cur.smtpPort) || cur.smtpPort,
    secure: body.secure === undefined ? cur.secure : !!body.secure,
    allowInsecureTLS: !!body.allowInsecureTLS,
    smtpUser: String(body.smtpUser ?? cur.smtpUser).trim(),
    smtpPass: body.smtpPass && body.smtpPass !== MASK ? String(body.smtpPass) : cur.smtpPass,
    senderName: String(body.senderName ?? cur.senderName).trim(),
    subjectTemplate: String(body.subjectTemplate ?? cur.subjectTemplate).trim() || cur.subjectTemplate,
    style: body.style ?? cur.style,
    templates: body.templates ?? cur.templates,
    footer: String(body.footer ?? cur.footer).slice(0, 2000),
    bcc: String(body.bcc ?? cur.bcc).trim(),
    retry: Math.max(0, Math.min(5, Number(body.retry ?? cur.retry))),
    delayMs: Math.max(0, Math.min(10000, Number(body.delayMs ?? cur.delayMs))),
    nameColumn: String(body.nameColumn ?? cur.nameColumn).trim() || cur.nameColumn,
    // 邮箱列名允许清空：工资表不含邮箱列时完全依赖通讯录
    emailColumn: String(body.emailColumn ?? cur.emailColumn).trim(),
    useContacts: body.useContacts === undefined ? cur.useContacts : !!body.useContacts,
    empNoColumn: String(body.empNoColumn ?? cur.empNoColumn).trim(),
  }
  if (
    !Array.isArray(next.templates) ||
    next.templates.length > 50 ||
    next.templates.some(
      (t) =>
        typeof t?.name !== 'string' ||
        !t.name.trim() ||
        t.name.length > 60 ||
        typeof t.subject !== 'string' ||
        !t.subject.trim() ||
        t.subject.length > 200 ||
        typeof t.footer !== 'string' ||
        t.footer.length > 2000,
    )
  )
    throw Error('请检查邮件模板内容，最多保存 50 个模板')
  validateStyle(next.style)
  for (const t of next.templates) if (t.style) validateStyle(t.style)
  if (splitAddresses(next.bcc).some((a) => !EMAIL_RE.test(a))) throw Error('密送邮箱无效')
  if (
    (next.bcc !== cur.bcc ||
      next.smtpHost !== cur.smtpHost ||
      next.smtpPort !== cur.smtpPort ||
      next.secure !== cur.secure ||
      next.allowInsecureTLS !== cur.allowInsecureTLS) &&
    !checkPassword(req, () => verifyPassword(String(body.password || '')))
  )
    throw Error('修改密送或服务器需验证登录密码')
  if (!Number.isInteger(next.retry) || !Number.isFinite(next.delayMs)) throw Error('发送参数无效')
  store.invalidate()
  saveSettings(next)
  res.json(toView(loadSettings()))
})

app.post(
  '/api/settings/test',
  wrap(async (req, res) => {
    const s = loadSettings()
    const to = String(req.body?.to ?? '').trim()
    if (!s.smtpUser || !s.smtpPass) throw new Error('请先填写邮箱账号与授权码')
    if (!EMAIL_RE.test(to)) throw new Error('请填写接收测试邮件的邮箱')
    const v = await verifyConnection(s)
    if (!v.ok) throw new Error(`SMTP 连接失败：${v.error}`)
    const transport = createTransport(s)
    try {
      const subject = '【工资条系统】测试邮件'
      await sendMail(transport, {
        from: { name: s.senderName, address: s.smtpUser },
        to,
        bcc: splitAddresses(s.bcc),
        subject,
        html: `<div style="font-family:'Microsoft YaHei',Arial;padding:24px">
          <h3 style="margin:0 0 8px">${subject}</h3>
          <p style="color:#666">如果你收到这封邮件，说明 SMTP 配置正确。</p></div>`,
        text: '如果你收到这封邮件，说明 SMTP 配置正确。',
      })
      res.json({ ok: true })
    } finally {
      transport.close()
    }
  }),
)

/** 还原上传文件的中文名：busboy 把 UTF-8 字节按 latin1 解码了 */
function decodeUploadName(name: string) {
  return Buffer.from(name, 'latin1').toString('utf8')
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase()
    if (!['.xlsx', '.xlsm', '.csv'].includes(ext)) {
      return cb(new Error('仅支持 .xlsx / .xlsm / .csv；老版 .xls 请在 Excel 里另存为 .xlsx'))
    }
    cb(null, true)
  },
})

async function doImport(buffer: Buffer, ext: string, file: string, opts: ParseOptions = {}) {
  // 默认自动识别列名（姓名/工号/邮箱），不用手工指定；设置里的列名作为兜底
  const s0 = loadSettings()
  const result = await parseWorkbook(buffer, ext, {
    auto: true,
    nameColumn: s0.nameColumn,
    emailColumn: s0.emailColumn,
    empNoColumn: s0.empNoColumn,
    ...opts,
  })
  idle()
  if (!result.employees.length) throw Error('没有可导入的工资数据')
  const s = loadSettings()
  const { warnings, unmatched } = resolveEmails(result.employees, s)
  store.setEmployees(result.employees, file)
  const payload: ImportResult = {
    file,
    sheetCount: result.sheetCount,
    headers: result.headers,
    nameColumn: result.usedNameColumn,
    emailColumn: result.usedEmailColumn,
    empNoColumn: result.usedEmpNoColumn,
    warnings: [...result.warnings, ...warnings],
    employees: summaries(),
    unmatched,
  }
  return payload
}

app.post(
  '/api/import',
  upload.single('file'),
  wrap(async (req, res) => {
    const file = req.file
    if (!file) throw new Error('没有收到文件')
    const ext = path.extname(file.originalname).toLowerCase().slice(1)
    const name = decodeUploadName(file.originalname)
    res.json(await doImport(file.buffer, ext, name))
  }),
)

app.get('/api/employees', (_req, res) =>
  res.json({
    employees: summaries(),
    meta: {
      ...store.meta,
      scheduled: scheduleState().nextRun,
      batch: store.batch,
      bcc: loadSettings().bcc,
      smtpReady: Boolean(loadSettings().smtpUser && loadSettings().smtpPass && loadSettings().smtpHost),
    },
  }),
)

app.get('/api/employees/:id/render', (req, res) => {
  const emp = store.find(req.params.id)
  if (!emp) return res.status(404).json({ error: '人员不存在' })
  const s = loadSettings()
  const subject = subjectOf(emp, s)
  const slip = withLeaveRecords(emp)
  res.json({
    subject,
    name: emp.name,
    revision: store.batch?.revision,
    testTo: s.smtpPass ? s.smtpUser : '',
    html: renderHtml(slip, subject, s.footer, s.style),
    text: renderText(slip, subject, s.footer, s.style),
  })
})

app.delete('/api/employees', (_req, res) => {
  store.clearEmployees()
  res.json({ ok: true })
})

function makeJob(ids: string[]): Job {
  const job: Job = {
    id: crypto.randomUUID(),
    state: 'running',
    total: ids.length,
    done: 0,
    success: 0,
    failed: 0,
    unknown: 0,
    skipped: 0,
    startedAt: Date.now(),
    results: [],
    cancel: false,
  }
  jobs.set(job.id, job)
  return job
}

/** 定时任务用：发给当前表里所有人，返回任务结果 */

async function sendAll(): Promise<JobStatus> {
  const { job, completion } = startJob(
    store.employees.map((e) => e.id),
    store.batch?.revision || '',
  )
  await completion
  if (job.error) throw Error(job.error)
  return job
}
app.post('/api/send', (req, res) => {
  const { ids, revision, force } = req.body
  if (!Array.isArray(ids)) throw Error('请选择人员')
  const { job } = startJob(ids, revision, force === true)
  const recipients = new Map(store.employees.map(e=>[e.id,e.empNo || e.name]))
  const names = ids.map((id:string)=>recipients.get(id))
  store.audit(res.locals.employeeId || res.locals.role,(force===true?'强制重发':'启动发送')+' · '+ids.length+' 人 · '+names.slice(0,8).join('、')+(names.length>8?' 等 '+names.length+' 人':'')+' · 任务 '+job.id)
  res.json({ jobId: job.id })
})
app.post('/api/simulate', (req, res) => {
  const { ids, revision, force } = req.body
  if (!Array.isArray(ids)) throw Error('请选择员工')
  const { job } = startJob(ids, revision, force === true, true)
  res.json({ jobId: job.id })
})
app.get('/api/reports', (_req, res) => res.json(store.reports()))
app.get('/api/template-fields', (_req, res) =>
  res.json([...new Set(store.employees.flatMap((e) => e.items.map((i) => i.key)))]),
)
app.post(
  '/api/test-slip',
  wrap(async (req, res) => {
    const { id, revision, to, confirmed } = req.body
    const s = loadSettings()
    const emp = store.find(id)
    if (!emp || !store.batch || store.batch.revision !== revision) throw Error('工资表已变化，请重新预览')
    if (!s.smtpPass || !EMAIL_RE.test(s.smtpUser) || to !== s.smtpUser || confirmed !== true)
      throw Error('测试工资条仅允许确认后发送给当前发件邮箱')
    const issue=batchIssue()
    if(issue) throw Error(issue)
    const balance = payroll(emp.items, emp.hasIncomeColumns)
    if (balance.error) throw Error(balance.error)
    const subject = subjectOf(emp, s)
    const slip = withLeaveRecords(emp)
    const transport = createTransport(s)
    try {
      await sendMail(transport, {
        from: { name: s.senderName, address: s.smtpUser },
        to: s.smtpUser,
        subject: '【测试工资条】' + subject,
        html: renderHtml(slip, subject, s.footer, s.style),
        text: renderText(slip, subject, s.footer, s.style),
      })
      store.audit(
        res.locals.employeeId ? '员工 ' + res.locals.employeeId : res.locals.role || req.ip || 'local',
        '发送测试工资条 ' + (emp.empNo ? emp.empNo + ' ' : '') + emp.name + '（仅发往发件邮箱 ' + s.smtpUser + '）',
      )
      res.json({ ok: true })
    } finally {
      transport.close()
    }
  }),
)
app.get('/api/check', (_req, res) => res.json(review()))
app.get('/api/batch', (_req, res) => res.json({ batch: store.batch, bcc: loadSettings().bcc }))
app.post('/api/batch', (req, res) => {
  const { month, type, version, revision, approve } = req.body
  const b = store.batch
  if (!b || revision !== b.revision) throw Error('工资批次已变化，请刷新')
  if (approve) {
    if (b.approved) throw Error('批次已确认，请刷新')
    const report = review()
    if (!report.ok) throw Error(report.issues.find((i) => i.level === 'error')!.text)
    store.revise({ approved: true, fingerprint: fingerprint() })
    store.audit(res.locals.employeeId || res.locals.role, '确认待发送批次 ' + period(b))
  } else {
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
      !['月度工资', '年终奖金', '绩效奖金', '补发工资'].includes(type) ||
      !Number.isSafeInteger(version) ||
      version < 1
    )
      throw Error('请核对月份、类型和版本')
    if(b.payrollId) throw Error('工资月份、类型和版本由锁定工资条确定，请在薪资核算生成更正版本')
    store.revise({ month, type, version })
    store.audit(res.locals.employeeId || res.locals.role, '修改工资批次 ' + month + ' ' + type + ' V' + version)
  }
  res.json({ ok: true, revision: store.batch!.revision })
})
app.post('/api/reconcile', (req, res) => {
  const { batchId, logId, status } = req.body ?? {}
  if (status !== 'success' && status !== 'failed') throw Error('请选择核对结果')
  const actor = res.locals.employeeId ? '员工 ' + res.locals.employeeId : req.ip || 'local'
  if (batchId !== undefined || logId !== undefined) {
    if (typeof batchId !== 'string' || typeof logId !== 'string' || !store.archive(batchId))
      throw Error('请选择原批次的发送记录')
    store.reconcileDelivery(batchId, logId, status, actor)
    return res.json({ ok: true })
  }
  const b = requireApproved(req.body.revision)
  const emp = store.find(req.body.id)
  if (!emp) throw Error('人员不存在')
  const l = store
    .periodLogs(b)
    .find(
      (l) =>
        l.status === 'unknown' && ((emp.empNo && emp.empNo === l.empNo) || statusKey(l) === statusKey(emp)),
    )
  if (!l) throw Error('请在原批次核对未知记录')
  store.reconcileDelivery(l.batchId, l.id, status, actor)
  res.json({ ok: true })
})
app.get('/api/history', (_req, res) => res.json({ batches: store.history(), backup: store.backup() }))

/** 操作记录：仅管理员可查看，汇总人事 / 财务 / 管理员的敏感数据操作 */
app.get('/api/audit', (_req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: '仅管理员可以查看操作记录' })
  const people = new Map(store.contacts.map((c) => [c.id, c]))
  const entries = store.audits().map((entry) => {
    const raw = String(entry.actor)
    const id = raw.startsWith('员工 ') ? raw.slice(3) : raw
    const person = people.get(id)
    const stored = entry.role == null ? '' : String(entry.role)
    // 旧记录把角色写在操作内容里，这里补出来
    const legacy = /^(admin|hr|finance|guest) [A-Z]+ \/\S+ \d{3}$/.exec(String(entry.action))?.[1]
    // 优先用写入时的快照，避免调岗后历史记录的角色被改写；旧记录确实无法判断就标注未知
    const role = stored || legacy || 'unknown'
    const name = entry.emp_name == null ? '' : String(entry.emp_name)
    const no = entry.emp_no == null ? '' : String(entry.emp_no)
    const actor = name ? (no ? no + ' ' + name : name) : person ? person.empNo + ' ' + person.name : roleNames[raw] ?? raw
    return { time: entry.time, actor, role, action: entry.action, batch: entry.batch }
  })
  res.json({ entries })
})
app.get('/api/history/:id', (req, res) => {
  const batch = store.archive(req.params.id)
  if (!batch) throw Error('批次不存在')
  res.json({
    employees: batch.employees.map((e: Employee) => ({
      name: e.name,
      email: e.email,
      empNo: e.empNo,
      total: mainValue(e),
    })),
    logs: store.batchLogs(req.params.id),
  })
})

// ------------------------------------------------------------------ 定时发送
app.get('/api/schedule', (_req, res) => res.json(scheduleState()))

app.put('/api/schedule', (req, res) => {
  try {
    if (req.body.enabled !== false) {
      requireApproved(req.body.revision)
      const { smtpUser, smtpPass, smtpHost } = loadSettings()
      if (!smtpUser || !smtpPass || !smtpHost) throw Error('请先在邮件设置中配置发件邮箱，再启用预约')
    }
    res.json(saveSchedule(req.body ?? {}))
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) })
  }
})

app.post(
  '/api/schedule/run',
  wrap(async (req, res) => {
    requireApproved(req.body.revision)
    const { smtpUser, smtpPass, smtpHost } = loadSettings()
    if (!smtpUser || !smtpPass || !smtpHost) throw Error('请先在邮件设置中配置发件邮箱，再发送工资条')
    const result = await runScheduled(
      '手动',
      res.locals.employeeId ? '员工 ' + res.locals.employeeId : res.locals.role || req.ip || 'local',
    )
    res.json({ ...scheduleState(), result })
  }),
)

app.get('/api/job/:id', (req, res) => {
  const job = jobs.get(req.params.id) ?? store.report(req.params.id)
  if (!job) return res.status(404).json({ error: '任务不存在' })
  const { cancel, ...rest } = job
  void cancel
  res.json(rest)
})

app.post('/api/job/:id/cancel', (req, res) => {
  const job = jobs.get(req.params.id)
  if (!job) return res.status(404).json({ error: '任务不存在' })
  job.cancel = true
  res.json({ ok: true })
})

app.get('/api/logs', (_req, res) => res.json({ logs: store.recent() }))

app.get('/api/logs/:id/mail', (req, res) => {
  const mail = store.sentMail(req.params.id)
  if (!mail) return res.status(404).json({ error: '该记录没有保存邮件内容（仅发送成功的记录会保存）' })
  res.json({ mail })
})

app.get('/api/logs/export', (_req, res) => {
  const rows = store.logs
  const head = '\uFEFF时间,批次,所属月份及类型版本,工作表,姓名,邮箱,结果,失败原因\n'
  const body = rows
    .map((l) =>
      [
        new Date(l.time).toLocaleString('zh-CN'),
        l.batchId,
        l.period || '',
        l.sheet,
        l.name,
        l.email,
        { success: '已提交', failed: '失败', unknown: '待核对', sending: '发送中' }[l.status],
        l.error ?? '',
      ]
        .map(
          (c) =>
            `"${String(c)
              .replace(/^[=+\-@\t\r]/, "'$&")
              .replace(/"/g, '""')}"`,
        )
        .join(','),
    )
    .join('\n')
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="send-log-${new Date().toISOString().slice(0, 10)}.csv"`,
  )
  res.send(head + body)
})

// ------------------------------------------------------------------ 员工通讯录
registerDirectory(app)
registerLeave(app)
registerOvertime(app)
registerAttendance(app, upload.single('file'), decodeUploadName)
registerPayroll(app)

/** 手动给某个人指定邮箱（直接填，或从通讯录选） */
app.post('/api/employees/bind', (req, res) => {
  const emp = store.find(String(req.body?.id ?? ''))
  if (!emp) return res.status(404).json({ error: '人员不存在' })
  let mail = String(req.body?.email ?? '').trim()
  let source: 'manual' | 'contact' = 'manual'
  const contactId = String(req.body?.contactId ?? '')
  if (contactId) {
    const c = store.contacts.find((x) => x.id === contactId)
    if (!c?.active) return res.status(404).json({ error: '通讯录员工不存在' })
    mail = c.email.trim()
    source = 'contact'
  }
  if (!EMAIL_RE.test(mail)) return res.status(400).json({ error: '邮箱格式不正确' })
  emp.email = mail
  emp.emailSource = source
  emp.valid = true
  store.setEmployees(store.employees, store.meta.source ?? '')
  store.audit(
    res.locals.employeeId ? '员工 ' + res.locals.employeeId : res.locals.role || req.ip || 'local',
    '修改收件邮箱 ' + (emp.empNo ? emp.empNo + ' ' : '') + emp.name + ' → ' + mail +
      (source === 'contact' ? ' · 取自通讯录' : ' · 手工填写'),
    '',
  )
  res.json({ ok: true, employee: summaries().find((e) => e.id === emp.id) })
})

/** 用当前通讯录重新匹配已导入工资表的邮箱 */
app.post('/api/employees/resolve', (req, res) => {
  const next = structuredClone(store.employees)
  const { warnings, unmatched } = resolveEmails(next, loadSettings())
  const changed = next.filter((employee, index) =>
    employee.email !== store.employees[index].email || employee.valid !== store.employees[index].valid)
  const due = scheduleState().nextRun
  const token = crypto.createHash('sha256').update(JSON.stringify([
    store.batch?.revision, due, changed.map(({ id, email, valid }) => [id, email, valid]),
  ])).digest('hex')
  if (req.body?.confirmationToken !== undefined && req.body.confirmationToken !== token)
    throw Error('收件邮箱或预约已变化，请重新匹配后确认')
  if (changed.length && due && req.body?.confirmationToken !== token)
    return res.json({ warnings, unmatched, changedCount: changed.length, confirmationToken: token })
  if (changed.length) {
    const updated = new Map(changed.map(employee => [employee.id, employee]))
    for (const employee of store.employees) {
      const replacement = updated.get(employee.id)
      if (replacement) Object.assign(employee, replacement)
    }
    store.setEmployees(store.employees, store.meta.source ?? '')
    store.audit(
      res.locals.employeeId ? '员工 ' + res.locals.employeeId : res.locals.role || req.ip || 'local',
      '重新匹配收件邮箱 · 更新 ' + changed.length + ' 人 · 未匹配 ' + unmatched + ' 人',
      '',
    )
  }
  res.json({ employees: summaries(), warnings, unmatched, changedCount: changed.length, appointmentCancelled: !!due && changed.length > 0 })
})

// ------------------------------------------------------------------ 静态资源 / 错误处理
const dist = path.resolve(process.cwd(), 'dist')
if (fs.existsSync(dist)) {
  app.use(express.static(dist))
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')))
}

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  const status = err?.status || (err instanceof multer.MulterError ? 400 : 400)
  console.error('[error]', err?.message?.includes('金额') ? '工资金额校验失败，详情请在检查页查看' : err?.message || err)
  res.status(status).json({ error: err?.message || '服务器内部错误' })
})

// 启动定时发送（到点自动发给当前工资表里的所有人）
initScheduler(sendAll)
const st0 = scheduleState()
if (st0.enabled)
  console.log(
    `预约发送已启用，下次 ${st0.nextRun ? formatBeijingTime(st0.nextRun) : '—'}（北京时间）`,
  )

export const server = app.listen(PORT, host, () => {
  console.log(`backend started: http://localhost:${PORT}`)
  console.log(
    `env: ${APP_ENV}（file: ${loadedEnvFiles.join(' → ') || '无，用 server/data/settings.json 里的设置'}）`,
  )
  if (!authEnabled()) console.log('warning: no WEB_PASSWORD set, no login required')
})
