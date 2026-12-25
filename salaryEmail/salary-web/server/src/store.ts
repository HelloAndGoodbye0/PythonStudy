import type { LeaveRequest, LeaveReviewer } from '../../shared/leave'
import type { OvertimeRequest } from '../../shared/overtime'
import { DatabaseSync } from 'node:sqlite'
import { monthOf } from './check'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DATA_DIR } from './config'
import { roleNames } from './audit'
import type {
  DepartmentRole,
  Contact,
  ContactInput,
  Employee,
  LogEntry,
  MonthSnapshot,
  Schedule,
  SendStatus,
  SentMail,
} from '../../shared/types'
import { normalizeProfile } from '../../shared/salary'
import type { PayrollRun, SalaryProfile } from '../../shared/salary'
import type { PenaltyRules } from '../../shared/attendancePenalty'

const DB_FILE = path.join(DATA_DIR, 'db.json')

export interface LastStatus {
  status: SendStatus
  error?: string
  time: string
  sheet: string
}

export interface Batch {
  confirmedEmails?: Record<string,string>
  payrollId?: string
  id: string
  month: string
  type: string
  version: number
  approved: boolean
  revision: string
  due?: string
  fingerprint?: string
}
export const period = (b: Batch) => [b.month, b.type, b.version].join('/')
interface DB {
  batch: Batch | null
  employees: Employee[]
  logs: LogEntry[]
  departments?: string[]
  directoryRevision?: string
  contacts: Contact[]
  /** 通讯录导入时的表头顺序，展示与导出都沿用 */
  contactColumns: string[]

  /** 最近一次导入的通讯录文件名 */
  contactsSource: string | null
  contactsImportedAt: string | null
  source: string | null
  importedAt: string | null
  /** 定时发送配置 */
  schedule: Schedule | null
  scheduleLastRun: string | null
  scheduleLastResult: string | null
  /** 已执行过的定时时间点（ISO），防止重启后重复发 */
  scheduleRunKey: string | null
  /** 每月快照：{ '2026-10': {...} }，用于体检时和上一期对比 */
  snapshots: Record<string, MonthSnapshot>
}

export const DEFAULT_SCHEDULE: Schedule = {
  enabled: false,
  day: 10,
  hour: 9,
  minute: 0,
  skipSent: true,
  onError: 'abort',
}

const empty = (): DB => ({
  batch: null,
  employees: [],
  logs: [],
  contacts: [],
  contactColumns: [],
  contactsSource: null,
  contactsImportedAt: null,
  source: null,
  importedAt: null,
  schedule: null,
  scheduleLastRun: null,
  scheduleLastResult: null,
  scheduleRunKey: null,
  snapshots: {},
})

let db: DB = empty()

/**
 * 还原被 latin1 误解码的中文文件名。
 * 旧版本 multer 拿到的是「UTF-8 字节按 latin1 解码」的字符串（「年」会变成 å¹´ 三个字符），
 * 这些字符码点都 <= 0xFF；已经是正确的中文（码点 > 0xFF）则原样返回。
 */
function fixMojibake(s: string) {
  for (const ch of s) if (ch.codePointAt(0)! > 0xff) return s
  return Buffer.from(s, 'latin1').toString('utf8')
}

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
const sql = new DatabaseSync(path.join(DATA_DIR, 'salary.sqlite'))
// One application instance owns the mutable workspace and SMTP queue.
sql.exec(`PRAGMA locking_mode=EXCLUSIVE;
  PRAGMA synchronous=FULL;
  BEGIN EXCLUSIVE;
  CREATE TABLE IF NOT EXISTS leave_accounts(employee_id TEXT PRIMARY KEY, verifier TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS department_access(department TEXT PRIMARY KEY, role TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS leave_reviewers(department TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS leave_requests(id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS overtime_requests(id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS attendance(period TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS attendance_config(key TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY, month TEXT, kind TEXT, data TEXT);
  CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY, batch TEXT, period TEXT, data TEXT);
  CREATE INDEX IF NOT EXISTS delivery_period ON deliveries(period);
  CREATE INDEX IF NOT EXISTS delivery_batch ON deliveries(batch);
  CREATE TABLE IF NOT EXISTS audit(
    time TEXT, actor TEXT, action TEXT, batch TEXT,
    role TEXT, emp_no TEXT, emp_name TEXT
  );
  CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS runs(due TEXT NOT NULL, batch TEXT NOT NULL, result TEXT, PRIMARY KEY(batch, due));
  CREATE TABLE IF NOT EXISTS leave_pay_policies(month TEXT PRIMARY KEY,data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS insurance_policies(month TEXT PRIMARY KEY,data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS salary_profiles(
    employee_id TEXT NOT NULL, effective_from TEXT NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY(employee_id, effective_from)
  );
  CREATE TABLE IF NOT EXISTS employee_access(employee_id TEXT PRIMARY KEY, role TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS payroll_controls(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS salary_versions(
    month TEXT PRIMARY KEY, highest INTEGER NOT NULL
  );
  -- 旧系统只有删除日志保留了被删草稿的版本号。
  INSERT OR IGNORE INTO salary_versions(month,highest)
    SELECT substr(action,9,7), MAX(CAST(substr(action,18) AS INTEGER))
    FROM audit WHERE action GLOB '删除工资条草稿 ????-?? V[0-9]* · *'
    GROUP BY substr(action,9,7);
  CREATE TABLE IF NOT EXISTS salary_runs(
    id TEXT PRIMARY KEY, month TEXT NOT NULL, version INTEGER NOT NULL,
    status TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS salary_profile_history(
    id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, saved_at TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS salary_profile_history_employee ON salary_profile_history(employee_id);
  COMMIT;`)
if (!sql.prepare("PRAGMA table_info(leave_accounts)").all().some(column => column.name === 'login_name')) {
  sql.exec('ALTER TABLE leave_accounts ADD COLUMN login_name TEXT COLLATE NOCASE')
}
sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS leave_accounts_login_name ON leave_accounts(login_name)')
// 旧库补齐审计快照列：写入时记录操作人当时的工号、姓名与角色，调岗后历史记录不再变化
for (const column of ['role TEXT', 'emp_no TEXT', 'emp_name TEXT']) {
  const name = column.split(' ')[0]
  if (!sql.prepare('PRAGMA table_info(audit)').all().some((item) => item.name === name))
    sql.exec('ALTER TABLE audit ADD COLUMN ' + column)
}
// 当前档案补录到历史记录，保证每位员工在历史中至少有一条当前版本
sql.exec(`INSERT OR IGNORE INTO salary_profile_history(id, employee_id, saved_at, data)
  SELECT employee_id || ':' || COALESCE(json_extract(data, '$.updatedAt'), ''),
    employee_id, COALESCE(json_extract(data, '$.updatedAt'), ''), data
  FROM salary_profiles`)
function transaction<T>(fn: () => T) {
  sql.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    sql.exec('COMMIT')
    return result
  } catch (e) {
    sql.exec('ROLLBACK')
    restore()
    throw e
  }
}
function restore() {
  const row = sql.prepare('SELECT data FROM workspace WHERE id=1').get()
  if (row) db = JSON.parse(String(row.data))
  return !!row
}
if (sql.prepare('PRAGMA table_info(runs)').all().some(column => column.name === 'batch' && column.pk === 0)) {
  transaction(() => sql.exec(`
    CREATE TABLE runs_by_batch(due TEXT NOT NULL, batch TEXT NOT NULL, result TEXT, PRIMARY KEY(batch, due));
    INSERT INTO runs_by_batch SELECT due, COALESCE(batch, ''), result FROM runs WHERE due IS NOT NULL;
    DROP TABLE runs;
    ALTER TABLE runs_by_batch RENAME TO runs;
  `))
}
let editing = false
/** 审计写入计数，用于判断一次请求是否已写入明细日志 */
let auditWrites = 0
function persist(afterWrite?: () => void) {
  if (editing) return
  transaction(() => {
    sql.prepare('INSERT OR REPLACE INTO workspace VALUES(1,?)').run(JSON.stringify(db))
    const b = db.batch
    if (b)
      sql
        .prepare('INSERT OR REPLACE INTO batches VALUES(?,?,?,?)')
        .run(
          b.id,
          b.month,
          b.type,
          JSON.stringify({ ...b, source: db.source, at: db.importedAt, employees: db.employees }),
        )
    afterWrite?.()
  })
}
function record(l: LogEntry) {
  sql
    .prepare('INSERT INTO deliveries VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
    .run(l.id, l.batchId, l.period || '', JSON.stringify(l))
}
function sanitizeLog(raw: string): LogEntry {
  const log = JSON.parse(raw)
  const hasMail = !!log.sent
  delete log.sent
  return hasMail ? { ...log, hasMail: true } : log
}
function logs(where = '', arg?: string): LogEntry[] {
  return sql
    .prepare('SELECT data FROM deliveries ' + where + ' ORDER BY rowid DESC')
    .all(...(arg === undefined ? [] : [arg]))
    .map((r) => sanitizeLog(String(r.data)))
}
function draft(source: string): Batch {
  return {
    id: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    approved: false,
    month: monthOf(source) || monthOf(db.employees[0]?.sheet || ''),
    type: '月度工资',
    version: 1,
  }
}
function archivedBatch(payrollId: string): (Batch & { at?: string }) | null {
  const row = sql
    .prepare(`SELECT data FROM batches WHERE json_extract(data,'$.payrollId')=? ORDER BY rowid DESC LIMIT 1`)
    .get(payrollId)
  return row ? JSON.parse(String(row.data)) : null
}
if (!restore()) {
  if (fs.existsSync(DB_FILE)) {
    const old = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
    if (!Array.isArray(old?.employees) || !Array.isArray(old.logs) || !Array.isArray(old.contacts))
      throw Error('旧数据库格式异常，已停止迁移')
    db = { ...empty(), ...old, schedule: null, batch: null }
    if (db.source) db.source = fixMojibake(db.source)
    if (db.contactsSource) db.contactsSource = fixMojibake(db.contactsSource)
    if (db.employees.length) db.batch = draft(db.source || '')
    transaction(() => {
      for (const l of db.logs.reverse()) {
        const m = monthOf(l.sheet)
        record({ ...l, id: l.id || crypto.randomUUID(), period: m ? m + '/月度工资/1' : '' })
      }
      db.logs = []
      sql.prepare('INSERT INTO workspace VALUES(1,?)').run(JSON.stringify(db))
    })
  }
  persist()
}
transaction(() => {
  for (const l of logs("WHERE json_extract(data,'$.status')='sending'"))
    record({ ...l, status: 'unknown', error: '服务中断，请核对发件箱' })
})
function invalidate() {
  // Keep the exact confirmed recipients and salary details immutable in history.
  if (db.batch?.approved) db.batch = { ...db.batch, id: crypto.randomUUID() }
  if (db.batch) Object.assign(db.batch, { approved: false, due: undefined, revision: crypto.randomUUID() })
  db.schedule = { ...DEFAULT_SCHEDULE, ...db.schedule, enabled: false }
}
function backup() {
  const dir = path.join(DATA_DIR, 'backups')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'salary-' + new Date().toISOString().slice(0, 10) + '.sqlite')
  if (!fs.existsSync(file)) {
    const tmp = file + '.' + crypto.randomUUID()
    sql.prepare('VACUUM INTO ?').run(tmp)
    fs.renameSync(tmp, file)
  }
  for (const name of fs
    .readdirSync(dir)
    .filter((n) => /^salary-\d{4}-\d\d-\d\d\.sqlite$/.test(n))
    .sort()
    .slice(0, -14))
    fs.unlinkSync(path.join(dir, name))
  return path.basename(file)
}
backup()
setInterval(() => {
  try {
    backup()
  } catch (e) {
    console.error('备份失败', e)
  }
}, 3600000).unref()

export const store = {
  leaveAccount(id: string) {
    return sql.prepare('SELECT verifier FROM leave_accounts WHERE employee_id=?').get(id)?.verifier as string | undefined
  },
  leaveLoginName(id: string) {
    return sql.prepare('SELECT login_name FROM leave_accounts WHERE employee_id=?').get(id)?.login_name as string | null | undefined
  },
  leaveLoginOwner(name: string) {
    return sql.prepare('SELECT employee_id FROM leave_accounts WHERE login_name=?').get(name)?.employee_id as string | undefined
  },
  saveLeaveAccount(id: string, verifier?: string, loginName?: string) {
    if (verifier) {
      sql.prepare('INSERT INTO leave_accounts(employee_id,verifier,login_name) VALUES (?,?,?) ON CONFLICT(employee_id) DO UPDATE SET verifier=excluded.verifier, login_name=excluded.login_name')
        .run(id, verifier, loginName ?? null)
    } else sql.prepare('DELETE FROM leave_accounts WHERE employee_id=?').run(id)
  },
  departmentRole(department: string): DepartmentRole {
    const role = sql.prepare('SELECT role FROM department_access WHERE department=?').get(department)?.role
    return role === 'hr' || role === 'finance' ? role : 'employee'
  },
  accessOverride(id:string) {
    return sql.prepare('SELECT role FROM employee_access WHERE employee_id=?').get(id)?.role as DepartmentRole | undefined
  },
  employeeRole(person: {id:string;department:string}) {
    return this.accessOverride(person.id) ?? this.departmentRole(person.department)
  },
  setAccessOverride(id:string,role?:DepartmentRole) {
    if(role) sql.prepare('INSERT OR REPLACE INTO employee_access VALUES(?,?)').run(id,role)
    else sql.prepare('DELETE FROM employee_access WHERE employee_id=?').run(id)
  },
  reviewRequired() {
    return sql.prepare("SELECT value FROM payroll_controls WHERE key='review'").get()?.value === '1'
  },
  setReviewRequired(enabled:boolean) {
    sql.prepare("INSERT OR REPLACE INTO payroll_controls VALUES('review',?)").run(enabled?'1':'0')
  },
  departmentRoles(): Record<string, DepartmentRole> {
    return Object.fromEntries(this.departments.map(department => [department, this.departmentRole(department)]))
  },
  saveDepartmentRole(department: string, role: DepartmentRole) {
    if (role === 'employee') sql.prepare('DELETE FROM department_access WHERE department=?').run(department)
    else sql.prepare('INSERT OR REPLACE INTO department_access VALUES (?,?)').run(department, role)
  },
  leaveReviewers(): Record<string, LeaveReviewer> {
    return Object.fromEntries(sql.prepare('SELECT * FROM leave_reviewers').all()
      .map(row => [row.department, JSON.parse(String(row.data))]))
  },
  saveLeaveReviewer(department: string, reviewer: LeaveReviewer) {
    sql.prepare('INSERT OR REPLACE INTO leave_reviewers VALUES (?,?)').run(department, JSON.stringify(reviewer))
  },
  renameDepartmentSettings(from: string, to?: string) {
    if (from === to) return
    const reviewer = this.leaveReviewers()[from]
    const role = this.departmentRole(from)
    this.saveDepartmentRole(from, 'employee')
    sql.prepare('DELETE FROM leave_reviewers WHERE department=?').run(from)
    if (!to) return
    this.saveDepartmentRole(to, role)
    if (reviewer) this.saveLeaveReviewer(to, reviewer)
    for (const request of this.leaveRequests()) {
      if (request.department === from) this.saveLeaveRequest({ ...request, department: to })
    }
    for (const request of this.overtimeRequests()) {
      if (request.department === from) this.saveOvertimeRequest({ ...request, department: to })
    }
  },
  leaveRequests(): LeaveRequest[] {
    return sql.prepare('SELECT data FROM leave_requests ORDER BY rowid DESC').all()
      .map(row => JSON.parse(String(row.data)))
  },
  saveLeaveRequest(request: LeaveRequest) {
    sql.prepare('INSERT INTO leave_requests VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(request.id, JSON.stringify(request))
  },
  overtimeRequests(): OvertimeRequest[] {
    return sql.prepare('SELECT data FROM overtime_requests ORDER BY rowid DESC').all()
      .map(row => JSON.parse(String(row.data)))
  },
  saveOvertimeRequest(request: OvertimeRequest) {
    sql.prepare('INSERT INTO overtime_requests VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(request.id, JSON.stringify(request))
  },
  attendance(key:string):import('../../shared/attendance').Period|undefined {
    const row=sql.prepare('SELECT data FROM attendance WHERE period=?').get(key)
    return row ? JSON.parse(String(row.data)) : undefined
  },
  attendanceMapping():Record<string,string>|undefined {
    const row=sql.prepare("SELECT data FROM attendance_config WHERE key='mapping'").get()
    return row ? JSON.parse(String(row.data)) : undefined
  },
  attendancePenaltyRules():PenaltyRules|undefined {
    const row=sql.prepare("SELECT data FROM attendance_config WHERE key='penaltyRules'").get()
    return row ? JSON.parse(String(row.data)) : undefined
  },
  saveAttendancePenaltyRules(rules:PenaltyRules){
    sql.prepare("INSERT OR REPLACE INTO attendance_config(key,data) VALUES('penaltyRules',?)").run(JSON.stringify(rules))
  },
  allAttendance():import('../../shared/attendance').Period[] {
    return sql.prepare('SELECT data FROM attendance ORDER BY period DESC').all()
      .map((row) => JSON.parse(String(row.data)))
  },
  saveAttendance(key:string,period:import('../../shared/attendance').Period,mapping?:Record<string,string>){
    transaction(()=>{
      sql.prepare('INSERT OR REPLACE INTO attendance VALUES(?,?)').run(key,JSON.stringify(period))
      if(mapping)sql.prepare("INSERT OR REPLACE INTO attendance_config VALUES('mapping',?)").run(JSON.stringify(mapping))
    })
  },
  get batch() {
    return db.batch
  },
  invalidate() {
    invalidate()
    persist()
  },
  revise(fields: Partial<Batch>) {
    if (!db.batch) throw Error('请先导入工资表')
    invalidate()
    Object.assign(db.batch, fields)
    persist()
  },
  archive(id: string) {
    const row = sql.prepare('SELECT data FROM batches WHERE id=?').get(id)
    return row ? JSON.parse(String(row.data)) : null
  },
  saveReport(job:import('../../shared/types').JobStatus){
    sql.prepare('INSERT OR REPLACE INTO reports VALUES(?,?)').run(job.id,JSON.stringify(job))
  },
  reports(){
    return sql.prepare("SELECT json_remove(data,'$.results') AS data FROM reports ORDER BY rowid DESC LIMIT 100").all().map(r=>JSON.parse(String(r.data)))
  },
  report(id:string){
    const row=sql.prepare('SELECT data FROM reports WHERE id=?').get(id)
    return row?JSON.parse(String(row.data)):undefined
  },
  previous(month: string, type: string): {month:string;employees:Employee[]}|null {
    const row = sql
      .prepare(
        `SELECT data FROM batches WHERE month<? AND kind=? AND json_extract(data,'$.approved')=1 ORDER BY month DESC,rowid DESC LIMIT 1`,
      )
      .get(month, type)
    return row ? JSON.parse(String(row.data)) : null
  },
  history() {
    return sql
      .prepare(
        `WITH ranked AS (
          SELECT batch, json_extract(data,'$.status') AS result,
            ROW_NUMBER() OVER (
              PARTITION BY batch, CASE WHEN COALESCE(json_extract(data,'$.empNo'),'') <> ''
                THEN 'no:' || json_extract(data,'$.empNo')
                ELSE json_array(json_extract(data,'$.name'),json_extract(data,'$.email')) END
              ORDER BY rowid DESC
            ) AS sequence
          FROM deliveries
        ), totals AS (
          SELECT batch, SUM(result='success') AS sent, SUM(result='failed') AS failed,
            SUM(result='unknown') AS uncertain, SUM(result='sending') AS sending
          FROM ranked WHERE sequence=1 GROUP BY batch
        )
        SELECT id,month,kind,json_extract(data,'$.version') AS version,
          json_extract(data,'$.source') AS source,json_extract(data,'$.at') AS time,
          json_array_length(data,'$.employees') AS count,json_extract(data,'$.approved') AS approved,
          COALESCE(sent,0) AS sent, COALESCE(failed,0) AS failed,
          COALESCE(uncertain,0) AS uncertain, COALESCE(sending,0) AS sending
        FROM batches LEFT JOIN totals ON batch=batches.id
        ORDER BY time DESC, batches.rowid DESC`,
      )
      .all()
  },
  audit(actor: string, action: string, batch = db.batch?.id || '') {
    auditWrites++
    // 快照操作人身份：之后调岗、改名都不影响这条历史记录
    const raw = String(actor)
    const id = raw.startsWith('员工 ') ? raw.slice(3) : raw
    const person = db.contacts.find((c) => c.id === id)
    const role = person ? store.employeeRole(person) : roleNames[raw] ? raw : 'guest'
    sql
      .prepare('INSERT INTO audit(time,actor,action,batch,role,emp_no,emp_name) VALUES(?,?,?,?,?,?,?)')
      .run(new Date().toISOString(), actor, action, batch, role, person?.empNo ?? '', person?.name ?? roleNames[raw] ?? raw)
  },
  /** 审计写入次数：请求处理中已有明细日志时，兜底日志据此跳过 */
  auditSequence() {
    return auditWrites
  },
  audits(limit = 1000) {
    return sql.prepare('SELECT * FROM audit ORDER BY rowid DESC LIMIT ?').all(limit)
  },
  backup,
  claim(due: string, batchId = db.batch?.id || '') {
    return !!sql
      .prepare('INSERT OR IGNORE INTO runs VALUES(?,?,?)')
      .run(due, batchId, '执行中，异常中断请人工核对').changes
  },
  finish(due: string, result: string, batchId: string) {
    sql.prepare('UPDATE runs SET result=? WHERE batch=? AND due=?').run(result, batchId, due)
  },
  reconcileDelivery(batchId: string, logId: string, status: 'success' | 'failed', actor: string) {
    transaction(() => {
      const row = sql.prepare('SELECT data FROM deliveries WHERE id=? AND batch=?').get(logId, batchId)
      const log = row ? JSON.parse(String(row.data)) as LogEntry : undefined
      if (!log || log.status !== 'unknown') throw Error('该发送记录不存在或已处理，请刷新批次明细')
      record({
        ...log,
        status,
        error: '人工核对 ' + new Date().toISOString() + ' ' + (log.error || ''),
      })
      this.audit(
        actor,
        '人工核对发送结果 ' + (log.empNo ? log.empNo + ' ' : '') + (log.name || log.email) + ' · ' +
          (status === 'success' ? '确认已送达' : '确认未送达') + (log.period ? ' · ' + log.period : ''),
        batchId,
      )
    })
  },
  record,
  periodLogs(b: Batch) {
    return logs('WHERE period=?', period(b))
  },
  batchLogs(id: string) {
    return logs('WHERE batch=?', id)
  },
  get departments() {
    return [...new Set([...(db.departments ?? []), ...db.contacts.map(c => c.department)].filter(Boolean))]
  },
  get directoryRevision() {
    return db.directoryRevision || 'initial'
  },
  changeContacts(fn: () => void, affectsPayroll: boolean, afterWrite?: () => void) {
    editing = true
    try {
      db.departments = this.departments
      fn()
      db.directoryRevision = crypto.randomUUID()
      if (affectsPayroll) invalidate()
    } catch (e) {
      restore()
      throw e
    } finally {
      editing = false
    }
    persist(afterWrite)
  },
  get employees() {
    return db.employees
  },
  recent() {
    return sql
      .prepare('SELECT data FROM deliveries ORDER BY rowid DESC LIMIT 1000')
      .all()
      .map((r) => sanitizeLog(String(r.data)))
  },
  sentMail(id: string): SentMail | undefined {
    const row = sql.prepare('SELECT data FROM deliveries WHERE id=?').get(id)
    if (!row) return undefined
    return JSON.parse(String(row.data)).sent
  },
  get logs() {
    return logs()
  },
  setDepartments(names: string[]) {
    db.departments = names
  },
  get contacts() {
    return db.contacts
  },
  get contactColumns() {
    return db.contactColumns
  },
  setContactColumns(cols: string[]) {
    db.contactColumns = cols
    persist()
  },
  /** 最近一次导入的通讯录来源（文件名 + 时间） */
  get contactsMeta() {
    return { source: db.contactsSource, importedAt: db.contactsImportedAt }
  },
  setContactsMeta(source: string) {
    db.contactsSource = source
    db.contactsImportedAt = new Date().toISOString()
    persist()
  },
  get meta() {
    return { source: db.source, importedAt: db.importedAt }
  },

  setEmployees(list: Employee[], source: string, run?: PayrollRun) {
    const previous = run ? archivedBatch(run.id) : null
    const fresh = list !== db.employees
    db.employees = list
    if (fresh) {
      db.batch = previous
        ? {
            id: previous.id,
            revision: crypto.randomUUID(),
            approved: false,
            month: previous.month,
            type: previous.type,
            version: previous.version,
            payrollId: previous.payrollId,
          }
        : draft(source)
      if(run) Object.assign(db.batch,{confirmedEmails:Object.fromEntries(list.map(e=>[e.empNo,e.email])),payrollId:run.id, month:run.month,version:run.version})
    }
    invalidate()
    db.source = source
    if (fresh) db.importedAt = previous?.at || new Date().toISOString()
    persist()
  },

  clearEmployees() {
    invalidate()
    db.batch = null
    db.employees = []
    db.source = null
    db.importedAt = null
    persist()
  },

  // ---------------- 定时发送 ----------------
  get schedule(): Schedule {
    return { ...DEFAULT_SCHEDULE, ...(db.schedule ?? {}) }
  },
  setSchedule(patch: Partial<Schedule>) {
    db.schedule = { ...this.schedule, ...patch }
    persist()
    return db.schedule as Schedule
  },
  get scheduleLastRun() {
    return db.scheduleLastRun
  },
  get scheduleLastResult() {
    return db.scheduleLastResult
  },
  get scheduleRunKey() {
    return db.scheduleRunKey
  },
  /** 记录一次定时执行结果；key 相同的时间点不会重复执行 */
  setScheduleRun(p: { key?: string; result: string }) {
    if (p.key) db.scheduleRunKey = p.key
    db.scheduleLastRun = new Date().toISOString()
    db.scheduleLastResult = p.result
    persist()
  },

  // ---------------- 每月快照（体检对比用） ----------------
  addSnapshot(month: string, count: number, amount: number) {
    if (!month) return
    db.snapshots[month] = { month, count, amount, at: new Date().toISOString() }
    // 只保留最近 24 期
    const keys = Object.keys(db.snapshots).sort(monthKey).reverse()
    if (keys.length > 24) {
      db.snapshots = Object.fromEntries(keys.slice(0, 24).map((k) => [k, db.snapshots[k]]))
    }
    persist()
  },
  /** 上一个月的快照 */
  prevSnapshot(month: string): MonthSnapshot | null {
    if (!month) return null
    const cur = monthKey(month)
    let best: MonthSnapshot | null = null
    for (const s of Object.values(db.snapshots)) {
      const k = monthKey(s.month)
      if (k >= cur) continue
      if (!best || k > monthKey(best.month)) best = s
    }
    return best
  },

  // ---------------- 薪资管理 ----------------
  payrollProgress() {
    // Only the newest version of each imported month is actionable.
    const periods = sql.prepare(`
      SELECT a.period AS month, r.version, r.status, json_extract(r.data,'$.rows') AS staff
      FROM attendance a LEFT JOIN salary_runs r ON r.id=(
        SELECT id FROM salary_runs WHERE month=a.period ORDER BY version DESC LIMIT 1
      )
      WHERE json_array_length(a.data,'$.punches')>0 OR json_extract(a.data,'$.locked') IS NOT NULL
      ORDER BY a.period DESC`).all()
    const statuses=sql.prepare(`SELECT json_extract(data,'$.empNo') AS employee,
      json_extract(data,'$.status') AS status FROM deliveries WHERE period=? ORDER BY rowid`)
    return periods.map(row=>{
      const month=String(row.month)
      const staff: {empNo:string}[]=row.staff?JSON.parse(String(row.staff)):[]
      const latest=new Map<string,string>()
      if(row.status==='locked'){
        for(const entry of statuses.all(month+'/月度工资/'+row.version)){
          if(entry.employee)latest.set(String(entry.employee),String(entry.status))
        }
      }
      const states=staff.map(person=>latest.get(person.empNo))
      const sent=states.filter(s=>s==='success').length
      const issues=states.filter(s=>s==='failed'||s==='unknown').length
      return {month,version:Number(row.version),sent,issues,total:states.length}
    })
  },
  lockedAttendanceMonths(): string[] {
    return sql
      .prepare("SELECT period FROM attendance WHERE json_extract(data,'$.locked') IS NOT NULL ORDER BY period DESC")
      .all()
      .map((r) => String(r.period))
  },
  leavePayPolicy():import('../../shared/leavePay').LeavePayPolicy|undefined {
    const row=sql.prepare("SELECT data FROM attendance_config WHERE key='leavePayPolicy'").get()
    return row ? JSON.parse(String(row.data)) : undefined
  },
  saveLeavePayPolicy(policy:import('../../shared/leavePay').LeavePayPolicy) {
    sql.prepare("INSERT OR REPLACE INTO attendance_config(key,data) VALUES('leavePayPolicy',?)").run(JSON.stringify(policy))
  },
  /** 旧版按月配置，仅供首次迁移为全局配置 */
  legacyLeavePayPolicies():import('../../shared/leavePay').LeavePayPolicy[] {
    return sql.prepare('SELECT data FROM leave_pay_policies ORDER BY month DESC').all().map(row=>JSON.parse(String(row.data)))
  },
  /** 请假计薪规则为公司统一配置；首次使用时从最近一份旧版按月配置迁移，之后所有月份共用同一版本。 */
  globalLeavePayPolicy():import('../../shared/leavePay').LeavePayPolicy|undefined {
    const saved = this.leavePayPolicy()
    if (saved) return saved
    const legacy = this.legacyLeavePayPolicies()[0]
    if (!legacy) return undefined
    const policy:import('../../shared/leavePay').LeavePayPolicy = { revision: legacy.revision, rules: legacy.rules }
    this.saveLeavePayPolicy(policy)
    return policy
  },
  leaveQuotaConfig():import('../../shared/leaveQuota').LeaveQuotaConfig|undefined {
    const row=sql.prepare("SELECT data FROM attendance_config WHERE key='leaveQuota'").get()
    return row ? JSON.parse(String(row.data)) : undefined
  },
  saveLeaveQuotaConfig(config:import('../../shared/leaveQuota').LeaveQuotaConfig) {
    sql.prepare("INSERT OR REPLACE INTO attendance_config(key,data) VALUES('leaveQuota',?)").run(JSON.stringify(config))
  },
  overtimeConfig():import('../../shared/overtime').OvertimeConfig|undefined {
    const row=sql.prepare("SELECT data FROM attendance_config WHERE key='overtimeConfig'").get()
    return row ? JSON.parse(String(row.data)) : undefined
  },
  saveOvertimeConfig(config:import('../../shared/overtime').OvertimeConfig) {
    sql.prepare("INSERT OR REPLACE INTO attendance_config(key,data) VALUES('overtimeConfig',?)").run(JSON.stringify(config))
  },
  insurancePolicies():import('../../shared/insurance').Policy[]{
    return sql.prepare('SELECT data FROM insurance_policies ORDER BY month DESC').all().map(r=>JSON.parse(String(r.data)))
  },
  saveInsurance(policy:import('../../shared/insurance').Policy){
    sql.prepare('INSERT OR REPLACE INTO insurance_policies VALUES(?,?)').run(policy.month,JSON.stringify(policy))
  },
  payrollProfiles(): SalaryProfile[] {
    return sql
      .prepare('SELECT data FROM salary_profiles ORDER BY effective_from DESC, employee_id')
      .all()
      .map((r) => normalizeProfile(JSON.parse(String(r.data))))
  },
  savePayrollProfile(profile: SalaryProfile) {
    transaction(() => {
    const data = JSON.stringify(profile)
    sql
      .prepare('INSERT OR REPLACE INTO salary_profiles VALUES(?,?,?)')
      .run(profile.employeeId, profile.effectiveFrom, data)
    sql
      .prepare('INSERT OR REPLACE INTO salary_profile_history(id, employee_id, saved_at, data) VALUES(?,?,?,?)')
      .run(`${profile.employeeId}:${profile.updatedAt}`, profile.employeeId, profile.updatedAt, data)
    })
  },
  payrollProfileHistory(employeeId: string): SalaryProfile[] {
    return sql
      .prepare('SELECT data FROM salary_profile_history WHERE employee_id=? ORDER BY saved_at DESC')
      .all(employeeId)
      .map((r) => normalizeProfile(JSON.parse(String(r.data))))
  },
  removePayrollProfile(employeeId: string, effectiveFrom: string) {
    sql.prepare('DELETE FROM salary_profiles WHERE employee_id=? AND effective_from=?').run(employeeId, effectiveFrom)
  },
  payrollRuns(month?: string): PayrollRun[] {
    const rows = month
      ? sql.prepare('SELECT data FROM salary_runs WHERE month=? ORDER BY version DESC').all(month)
      : sql.prepare('SELECT data FROM salary_runs ORDER BY month DESC, version DESC').all()
    return rows.map((r) => JSON.parse(String(r.data)))
  },
  payrollRun(id: string): PayrollRun | undefined {
    const row = sql.prepare('SELECT data FROM salary_runs WHERE id=?').get(id)
    return row ? JSON.parse(String(row.data)) : undefined
  },
  savePayrollRun(run: PayrollRun) {
    sql
      .prepare('INSERT OR REPLACE INTO salary_runs VALUES(?,?,?,?,?)')
      .run(run.id, run.month, run.version, run.status, JSON.stringify(run))
  },
  nextPayrollVersion(month: string, existing: PayrollRun[]) {
    const row = sql.prepare("SELECT highest FROM salary_versions WHERE month=?").get(month)
    return Math.max(Number(row?.highest ?? 0), ...existing.map(r => r.version)) + 1
  },
  deletePayrollDraft(id: string, updatedAt: string) {
    return transaction(() => {
      const deleted = sql.prepare("DELETE FROM salary_runs WHERE id=? AND status='draft' AND json_extract(data,'$.updatedAt')=? RETURNING month,version")
        .get(id, updatedAt)
      if (!deleted) return false
      sql.prepare('INSERT INTO salary_versions(month,highest) VALUES(?,?) ON CONFLICT(month) DO UPDATE SET highest=MAX(highest,excluded.highest)')
        .run(deleted.month, deleted.version)
      return true
    })
  },

  find(id: string) {
    return db.employees.find((e) => e.id === id)
  },

  lastStatusMap(): Map<string, LastStatus> {
    const map = new Map<string, LastStatus>()
    const put = (key: string, v: LastStatus) => {
      if (key && !map.has(key)) map.set(key, v)
    }
    if (!db.batch) return map
    for (const l of logs('WHERE period=?', period(db.batch))) {
      const v: LastStatus = { status: l.status, error: l.error, time: l.time, sheet: l.sheet }
      put(statusKey(l), v)
      if (l.empNo) put(empNoKey(l.empNo), v)
    }
    return map
  },

  // ---------------- 通讯录 ----------------
  addContact(input: ContactInput): Contact {
    const c: Contact = { ...input, id: crypto.randomUUID() }
    db.contacts.push(c)
    persist()
    return c
  },

  updateContact(id: string, patch: Partial<ContactInput>) {
    const i = db.contacts.findIndex((c) => c.id === id)
    if (i < 0) return null
    db.contacts[i] = { ...db.contacts[i], ...patch }
    persist()
    return db.contacts[i]
  },

  removeContact(id: string) {
    db.contacts = db.contacts.filter((c) => c.id !== id)
    persist()
  },

  setContacts(list: Contact[]) {
    db.contacts = list
    persist()
  },
}

/** '2026-10' → 2026*12+10，用于比较月份先后 */
function monthKey(m: string) {
  const [y, mo] = String(m).split('-').map(Number)
  if (!y || !mo) return 0
  return y * 12 + mo
}

/** 主键：姓名 + 邮箱（与工作表名无关，重新导入/重启都能对上） */
export function statusKey(e: Pick<Employee, 'name' | 'email'>) {
  return `${e.name.trim()}||${e.email.trim().toLowerCase()}`
}

/** 备选键：工号（改名或换邮箱后仍认得出） */
export function empNoKey(empNo: string) {
  return `no:${empNo.trim()}`
}
