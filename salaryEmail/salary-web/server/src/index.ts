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
import { parseContacts, parseWorkbook, type ParseOptions } from './excel'
import { payroll } from '../../shared/payroll'
import { mainValue, renderHtml, renderText, validateStyle } from './render'

import { initScheduler, runScheduled, saveSchedule, scheduleState } from './scheduler'
import { createTransport, normalizeError, sendMail, splitAddresses, verifyConnection } from './mailer'
import { verifyPassword, authEnabled, isLoggedIn, login, logout, requireAuth } from './auth'
import type {
  Contact,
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
        const mail = {
          from: { name: s.senderName, address: s.smtpUser },
          to: email,
          bcc: splitAddresses(s.bcc),
          subject,
          html: renderHtml(emp, subject, s.footer, s.style),
          text: renderText(emp, subject, s.footer, s.style),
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
function checkPassword(req: Request, password: string) {
  const ip = req.ip || 'local'
  const old = attempts.get(ip)
  const entry = old && old.until > Date.now() ? old : { count: 0, until: Date.now() + 15 * 60000 }
  if (entry.count >= 5) throw Error('验证失败次数过多，请 15 分钟后再试')
  if (verifyPassword(password)) {
    attempts.delete(ip)
    return true
  }
  entry.count++
  attempts.set(ip, entry)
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
      res.on('finish', () =>
        store.audit(req.ip || 'local', req.method + ' ' + req.path + ' ' + res.statusCode),
      )
    }
    next()
  },
)

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next)

app.get('/api/auth/state', (req, res) =>
  res.json({ needPassword: authEnabled(), loggedIn: authEnabled() ? isLoggedIn(req) : true }),
)

app.post('/api/auth/login', (req, res) => {
  const pwd = String(req.body?.password ?? '')
  const ok = checkPassword(req, pwd) && login(res, pwd)
  if (!ok) store.audit(req.ip || 'local', '登录失败')
  res.json(ok ? { ok: true } : { ok: false, error: '密码不正确' })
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
    !checkPassword(req, String(body.password || ''))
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
  res.json({
    subject,
    name: emp.name,
    revision: store.batch?.revision,
    testTo: s.smtpPass ? s.smtpUser : '',
    html: renderHtml(emp, subject, s.footer, s.style),
    text: renderText(emp, subject, s.footer, s.style),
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
  if (force === true) store.audit(req.ip || 'local', '强制重发 ' + ids.length + ' 人')
  const { job } = startJob(ids, revision, force === true)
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
    const balance = payroll(emp.items, emp.hasIncomeColumns)
    if (balance.error) throw Error(balance.error)
    const subject = subjectOf(emp, s)
    const transport = createTransport(s)
    try {
      await sendMail(transport, {
        from: { name: s.senderName, address: s.smtpUser },
        to: s.smtpUser,
        subject: '【测试工资条】' + subject,
        html: renderHtml(emp, subject, s.footer, s.style),
        text: renderText(emp, subject, s.footer, s.style),
      })
      store.audit(req.ip || 'local', '测试工资条 ' + emp.id + ' 至 ' + s.smtpUser)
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
    store.audit(req.ip || 'local', '确认 ' + period(b))
  } else {
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
      !['月度工资', '年终奖金', '绩效奖金', '补发工资'].includes(type) ||
      !Number.isSafeInteger(version) ||
      version < 1
    )
      throw Error('请核对月份、类型和版本')
    store.revise({ month, type, version })
  }
  res.json({ ok: true, revision: store.batch!.revision })
})
app.post('/api/reconcile', (req, res) => {
  const b = requireApproved(req.body.revision)
  const emp = store.find(req.body.id)
  if (!emp) throw Error('人员不存在')
  const l = store
    .periodLogs(b)
    .find(
      (l) =>
        l.status === 'unknown' && ((emp.empNo && emp.empNo === l.empNo) || statusKey(l) === statusKey(emp)),
    )
  if (l?.status !== 'unknown' || !['success', 'failed'].includes(req.body.status))
    throw Error('请在原批次核对未知记录')
  store.record({ ...l, status: req.body.status, error: '人工核对 ' + now() + ' ' + (l.error || '') })
  store.audit(req.ip || 'local', '人工核对 ' + l.id + ' ' + req.body.status)
  res.json({ ok: true })
})
app.get('/api/history', (_req, res) =>
  res.json({ batches: store.history(), audit: store.audits(), backup: store.backup() }),
)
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
    if (req.body.enabled !== false) requireApproved(req.body.revision)
    res.json(saveSchedule(req.body ?? {}))
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) })
  }
})

app.post(
  '/api/schedule/run',
  wrap(async (req, res) => {
    requireApproved(req.body.revision)
    const result = await runScheduled('手动')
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
app.get('/api/contacts', (_req, res) =>
  res.json({
    contacts: store.contacts,
    columns: store.contactColumns,
    source: store.contactsMeta.source,
    importedAt: store.contactsMeta.importedAt,
  }),
)

// 通讯录是只读的：财务在 Excel 里维护好，人员变动直接重新导入。
// 所以这里只保留「列表查看」和「导入」，不提供增删改 / 导出 / 同步回写。

app.post(
  '/api/contacts/import',
  upload.single('file'),
  wrap(async (req, res) => {
    const file = req.file
    if (!file) throw new Error('没有收到文件')
    const ext = path.extname(file.originalname).toLowerCase().slice(1)
    const { rows, warnings, columns } = await parseContacts(file.buffer, ext)
    idle()
    if (!rows.length) throw Error('通讯录为空')
    if (warnings.length && req.body?.mode?.startsWith('sync-'))
      throw Error('通讯录有未识别的工作表，请修正后再同步')
    const numbers = rows.map((r) => r.empNo).filter(Boolean)
    if (new Set(numbers).size !== numbers.length) throw Error('通讯录工号重复')
    let added = 0,
      updated = 0,
      skipped = 0,
      disabled = 0,
      removed = 0
    const mode = String(req.body?.mode || 'merge')
    if (!['merge', 'sync-disable', 'sync-delete'].includes(mode)) throw Error('导入模式不正确')
    store.changeContacts(() => {
      if (columns.length) store.setContactColumns(columns) // 列顺序跟着表格走
      store.setContactsMeta(decodeUploadName(file.originalname)) // 记住这次导入的是哪个表

      // 导入方式：merge=增量（保留表格外的人）
      //           sync-disable=以表格为准，表格里没有的停用
      //           sync-delete=以表格为准，表格里没有的删除
      /** 本次表格里出现过的人，用于判断"表格外的人" */
      const touched = new Set<string>()

      for (const r of rows) {
        // 有工号：只按工号匹配（同名但工号不同 = 两个人，必须各自新增）
        // 无工号：按姓名匹配，同名且多于一人则跳过
        let exist = r.empNo ? store.contacts.find((c) => c.empNo && c.empNo === r.empNo) : undefined
        const byName = !exist && !r.empNo ? store.contacts.filter((c) => c.name === r.name) : []
        if (!exist && !r.empNo) exist = byName[0]

        // 邮箱为空/不合法：不更新，但只要人还在表格里出现，就不能当成"已删除"
        if (r.active === false && r.name && !EMAIL_RE.test(r.email) && !exist && !byName.length) {
          const c = store.addContact({ ...r, active: false, email: '' })
          touched.add(c.id)
          added++
          continue
        }
        if (!r.name || !EMAIL_RE.test(r.email)) {
          skipped++
          if (exist && r.active === false) store.updateContact(exist.id, { active: false })
          if (exist) touched.add(exist.id)
          if (byName.length > 1) byName.forEach((c) => touched.add(c.id))
          continue
        }
        if (byName.length > 1) {
          skipped++
          warnings.push(`存在多个同名「${r.name}」且无工号区分，已跳过（请补工号后重新导入）`)
          byName.forEach((c) => touched.add(c.id))
          continue
        }
        if (exist) {
          // 重新导入 = 覆盖更新（按工号/姓名定位），不会产生重复
          // 注意：姓名必须一起更新，否则改名后界面还是旧名字
          store.updateContact(exist.id, {
            name: r.name,
            email: r.email,
            empNo: r.empNo || exist.empNo,
            // 以表格为准：部门/备注也覆盖（表格里清空就清空）
            department: r.department,
            note: r.note,
            active: r.active ?? exist.active,
            // 自定义列以表格为准（表格里清空就清空），不残留上一次导入的旧值
            extra: r.extra,
          })
          touched.add(exist.id)
          updated++
        } else {
          const c = store.addContact({
            name: r.name,
            email: r.email,
            empNo: r.empNo,
            department: r.department,
            active: r.active ?? true,
            note: r.note,
            extra: r.extra,
          })
          touched.add(c.id)
          added++
        }
      }

      // 处理"表格里已经没有的人"

      if (mode !== 'merge' && touched.size) {
        for (const c of store.contacts.filter((x) => !touched.has(x.id))) {
          if (mode === 'sync-delete') {
            store.removeContact(c.id)
            removed++
          } else {
            store.updateContact(c.id, { active: false })
            disabled++
          }
        }
      }

      resolveEmails(store.employees, loadSettings())
    })
    res.json({
      added,
      updated,
      skipped,
      disabled,
      removed,
      mode,
      warnings,
      contacts: store.contacts,
      columns: store.contactColumns,
      source: store.contactsMeta.source,
      importedAt: store.contactsMeta.importedAt,
    })
  }),
)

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
  res.json({ ok: true, employee: summaries().find((e) => e.id === emp.id) })
})

/** 用当前通讯录重新匹配已导入工资表的邮箱 */
app.post('/api/employees/resolve', (_req, res) => {
  const s = loadSettings()
  const { warnings, unmatched } = resolveEmails(store.employees, s)
  store.setEmployees(store.employees, store.meta.source ?? '')
  res.json({ employees: summaries(), warnings, unmatched })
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
    `定时发送已启用：每月 ${st0.day === 'last' ? '最后一天' : st0.day + ' 号'} ${String(st0.hour).padStart(2, '0')}:${String(st0.minute).padStart(2, '0')}，下次 ${st0.nextRun ? new Date(st0.nextRun).toLocaleString('zh-CN') : '—'}`,
  )

export const server = app.listen(PORT, host, () => {
  console.log(`backend started: http://localhost:${PORT}`)
  console.log(
    `env: ${APP_ENV}（file: ${loadedEnvFiles.join(' → ') || '无，用 server/data/settings.json 里的设置'}）`,
  )
  if (!authEnabled()) console.log('warning: no WEB_PASSWORD set, no login required')
})
