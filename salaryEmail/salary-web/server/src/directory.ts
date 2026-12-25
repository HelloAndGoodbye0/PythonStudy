import { passwordHint, validEmployeePassword } from '../../shared/employeePassword'
import type { Express, Response } from 'express'
import type { ContactInput, Directory } from '../../shared/types'
import { store } from './store'
import { authEnabled, employeeVerifier, isManagementUsername } from './auth'
import { loadSettings } from './config'
import { resolveEmails, EMAIL_RE } from './review'

function snapshot(): Directory {
  return { contacts: store.contacts, departments: store.departments, revision: store.directoryRevision }
}
function field(value: unknown, label: string, max = 60, optional = false) {
  const text = typeof value === 'string' ? value.trim() : ''
  if ((!optional && !text) || text.length > max) throw Error('请检查' + label + '，最多 ' + max + ' 个字符')
  return text
}
function checkRevision(revision: unknown) {
  if (revision !== store.directoryRevision) throw Error('员工或部门已变动，请刷新列表后再操作')
}

function canManagePrivilegedDepartment(res: Response, ...departments: string[]) {
  return res.locals.role === 'admin' || departments.every(department => store.departmentRole(department) === 'employee')
}

function deletionImpact(id: string) {
  const contact = store.contacts.find(c => c.id === id)
  if (!contact) throw Error('员工不存在，请刷新列表')
  const rows = store.employees.filter(e =>
    (e.empNo ? e.empNo === contact.empNo : e.name === contact.name) ||
    (contact.email && e.email.toLowerCase() === contact.email.toLowerCase()))
  return {
    rows,
    info: {
      count: rows.length,
      batchRevision: rows.length ? store.batch?.revision ?? null : null,
      approved: !!rows.length && !!store.batch?.approved,
    },
  }
}

export function registerDirectory(app: Express) {
  app.get('/api/contacts', (_, res) => res.json(snapshot()))
  app.get('/api/contacts/:id/login', (req, res) => {
    if (res.locals.role !== 'admin') return res.status(403).json({ error: '仅管理员可维护员工登录账号' })
    const employee = store.contacts.find(c => c.id === req.params.id)
    if (!employee) return res.status(404).json({ error: '员工不存在' })
    const username = store.leaveLoginName(employee.id) || employee.empNo
    res.json({
      enabled: !!store.leaveAccount(employee.id),
      username,
      defaultUsername: employee.empNo,
      signInAlias: isManagementUsername(username) ? 'employee:' + username : undefined,
      available: authEnabled() && employee.active,
    })
  })
  app.post('/api/contacts/:id/login', (req, res) => {
    if (res.locals.role !== 'admin') return res.status(403).json({ error: '仅管理员可维护员工登录账号' })
    const employee = store.contacts.find(c => c.id === req.params.id)
    if (!employee) return res.status(404).json({ error: '员工不存在' })
    if (req.body?.disable === true) {
      store.saveLeaveAccount(employee.id)
      return res.json({ ok: true })
    }
    if (!authEnabled() || !employee.active) throw Error('请先启用系统登录并将员工设为在职')
    const username = req.body?.username === undefined ? employee.empNo : field(req.body.username, '登录账号', 40)
    const useEmpNo = username.toLowerCase() === employee.empNo.toLowerCase()
    if (!useEmpNo && !/^[a-zA-Z0-9_.@-]+$/.test(username)) throw Error('自定义账号只支持英文字母、数字及 . _ @ -')
    const previousName = store.leaveLoginName(employee.id) || employee.empNo
    if (isManagementUsername(username) && (!store.leaveAccount(employee.id) || username.toLowerCase() !== previousName.toLowerCase()))
      throw Error('admin 是管理员账号，请为员工设置其他登录账号')
    const owner = store.leaveLoginOwner(username)
    if (owner && owner !== employee.id || store.contacts.some(c => c.id !== employee.id && c.empNo.toLowerCase() === username.toLowerCase()))
      throw Error('登录账号已被使用')
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    const current = store.leaveAccount(employee.id)
    if ((!current || password) && !validEmployeePassword(password))
      throw Error('密码须为 ' + passwordHint)
    store.saveLeaveAccount(employee.id, password ? employeeVerifier(password) : current, useEmpNo ? undefined : username)
    res.json({ ok: true })
  })
  app.get('/api/departments/reviewers', (_req, res) => {
    if (res.locals.role !== 'admin') return res.status(403).json({ error: '仅管理员可维护部门审批人' })
    const eligible = store.contacts.filter(c => c.active && store.leaveAccount(c.id)).map(c => c.id)
    res.json({ reviewers: store.leaveReviewers(), eligible, roles: store.departmentRoles() })
  })
  app.post('/api/departments/reviewers', (req, res) => {
    if (res.locals.role !== 'admin') return res.status(403).json({ error: '仅管理员可维护部门审批人' })
    const { department, primary, backup } = req.body ?? {}
    if (!store.departments.includes(department)) throw Error('请选择有效部门')
    if (typeof primary !== 'string' || typeof backup !== 'string' || (primary && primary === backup))
      throw Error('请设置不同的负责人和备用审批人')
    for (const id of [primary, backup].filter(Boolean)) {
      if (!store.contacts.some(c => c.id === id && c.active && c.department === department) || !store.leaveAccount(id))
        throw Error('审批人须为本部门已开通账号的在职员工')
    }
    store.saveLeaveReviewer(department, { primary, backup })
    res.json({ ok: true })
  })
  app.post('/api/departments/access', (req, res) => {
    if (res.locals.role !== 'admin') return res.status(403).json({ error: '仅管理员可设置部门权限' })
    const { department, role } = req.body ?? {}
    if (!store.departments.includes(department)) throw Error('请选择有效部门')
    if (role !== 'employee' && role !== 'hr' && role !== 'finance') throw Error('请选择有效的部门权限')
    store.saveDepartmentRole(department, role)
    res.json({ ok: true })
  })
  app.get('/api/contacts/:id/deletion', (req, res) => {
    checkRevision(req.query.revision)
    res.json(deletionImpact(req.params.id).info)
  })
  app.delete('/api/contacts', (req, res) => {
    const { id, revision, confirmed, batchRevision } = req.body
    checkRevision(revision)
    if (confirmed !== true) throw Error('请确认删除员工档案')
    const contact = store.contacts.find(c => c.id === id)
    if (contact && !canManagePrivilegedDepartment(res, contact.department))
      return res.status(403).json({ error: '仅管理员可删除有人事或财务权限的员工' })
    const { rows, info } = deletionImpact(id)
    if (batchRevision !== info.batchRevision) throw Error('工资表已变化，请关闭后重新核对删除影响')
    store.changeContacts(() => {
      store.removeContact(id)
      // 保留工资行，但不能在删除时自动切换到工资表内的备用邮箱。
      for (const row of rows) {
        row.email = ''
        row.emailSource = 'none'
        row.valid = false
      }
    }, rows.length > 0, () => store.saveLeaveAccount(id))
    res.json(snapshot())
  })
  app.post('/api/departments', (req, res) => {
    const { revision, previous, remove } = req.body
    checkRevision(revision)
    const names = store.departments
    if (previous !== undefined && !names.includes(previous)) throw Error('部门不存在')
    if (previous && !canManagePrivilegedDepartment(res, previous))
      return res.status(403).json({ error: '仅管理员可修改有人事或财务权限的部门' })
    const name = remove ? '' : field(req.body.name, '部门名称', 40)
    if (remove && !previous) throw Error('请选择部门')
    if (!remove && names.some(n => n !== previous && n.toLowerCase() === name.toLowerCase()))
      throw Error('部门名称已存在')
    const members = previous ? store.contacts.filter(c => c.department === previous) : []
    if (remove && members.length) throw Error('部门仍有员工，请先转移员工（含停用人员）')
    store.changeContacts(() => {
      store.setDepartments(previous ? names.flatMap(n => n !== previous ? [n] : remove ? [] : [name]) : [...names, name])
      for (const member of members) member.department = name
    }, false, previous ? () => store.renameDepartmentSettings(previous, remove ? undefined : name) : undefined)
    res.json(snapshot())
  })

  app.post('/api/contacts', (req, res) => {
    const body = req.body
    checkRevision(body.revision)
    const old = store.contacts.find(c => c.id === body.id)
    if (body.id && !old) throw Error('员工不存在')
    const hireDate = old
      ? (body.hireDate === undefined || body.hireDate === '' ? old.hireDate : String(body.hireDate))
      : new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
    if (hireDate && (!/^20\d\d-\d\d-\d\d$/.test(hireDate) ||
      new Date(hireDate + 'T00:00:00Z').toISOString().slice(0, 10) !== hireDate))
      throw Error('入职日期格式不正确')
    const leaveDate = body.leaveDate === undefined || body.leaveDate === '' ? undefined : String(body.leaveDate)
    if (leaveDate && (!/^20\d\d-\d\d-\d\d$/.test(leaveDate) ||
      new Date(leaveDate + 'T00:00:00Z').toISOString().slice(0, 10) !== leaveDate))
      throw Error('离职日期格式不正确')
    if (hireDate && leaveDate && leaveDate < hireDate) throw Error('离职日期不能早于入职日期')
    const input: ContactInput = {
      name: field(body.name, '姓名'), empNo: field(body.empNo, '工号', 40),
      email: field(body.email, '邮箱', 254, !body.active), active: body.active,
      department: field(body.department, '部门', 80),
      phone: field(body.phone, '手机号', 30, true),
      position: field(body.position, '岗位', 50, true), note: field(body.note, '备注', 300, true),
      hireDate, leaveDate,
    }
    if (typeof input.active !== 'boolean') throw Error('请选择员工状态')
    if (body.initialPassword !== undefined && typeof body.initialPassword !== 'string') throw Error('登录密码格式不正确')
    const initialPassword = body.initialPassword as string | undefined
    const useEmployeeNumber = body.useEmployeeNumber === true
    if (res.locals.role !== 'admin' && (useEmployeeNumber || (old && initialPassword)))
      return res.status(403).json({ error: '仅管理员可重设已有员工的登录密码' })
    if (!old && !initialPassword) throw Error('新增员工必须设置登录密码')
    const existingVerifier = old ? store.leaveAccount(old.id) : undefined
    const switchToEmployeeNumber = input.active && useEmployeeNumber && old && !!store.leaveLoginName(old.id)
    if (initialPassword) {
      if (old && (!authEnabled() || !input.active)) throw Error('请先启用系统登录并将员工设为在职')
      if (!validEmployeePassword(initialPassword)) throw Error('登录密码须为 ' + passwordHint)
    }
    if ((initialPassword || switchToEmployeeNumber) && isManagementUsername(input.empNo) &&
      (!existingVerifier || old?.empNo.toLowerCase() !== 'admin'))
      throw Error('admin 是管理员账号，请用其他工号开通登录')
    if (!store.departments.includes(input.department)) throw Error('请从已建部门中选择')
    if ((!old || old.department !== input.department || old.active !== input.active) &&
      !canManagePrivilegedDepartment(res, input.department, old?.department ?? ''))
      return res.status(403).json({ error: '涉及人事或财务权限的入职、调岗和启停由管理员操作' })
    if (input.email && !EMAIL_RE.test(input.email)) throw Error('邮箱格式不正确')
    if (input.active && /\.invalid$/i.test(input.email)) throw Error('启用前请将模拟邮箱改为真实邮箱')
    if (input.phone && !/^\+?\d[\d -]{5,26}\d$/.test(input.phone)) throw Error('请检查手机号格式')
    const others = store.contacts.filter(c => c.id !== old?.id)
    if (others.some(c => c.empNo.toLowerCase() === input.empNo.toLowerCase())) throw Error('工号已存在')
    const loginOwner = store.leaveLoginOwner(input.empNo)
    if (loginOwner && loginOwner !== old?.id) throw Error('该工号已被其他员工用作登录账号')
    if (input.email && others.some(c => c.email.toLowerCase() === input.email.toLowerCase())) throw Error('邮箱已被其他员工使用')

    const changed = !old || old.name !== input.name || old.empNo !== input.empNo ||
      old.active !== input.active || old.email !== input.email
    const identities = old ? [old, input] : [input]
    const affected = changed ? store.employees.filter(e => identities.some(c =>
      e.empNo === c.empNo || e.name === c.name || !!c.email && e.email.toLowerCase() === c.email.toLowerCase())) : []
    if (affected.length && store.batch?.approved && body.confirmRevision !== store.batch.revision) {
      res.json({ ...snapshot(), confirmRevision: store.batch.revision })
      return
    }
    const verifier = initialPassword ? employeeVerifier(initialPassword) : switchToEmployeeNumber ? existingVerifier : undefined
    let contactId = old?.id ?? ''
    store.changeContacts(() => {
      if (old) store.updateContact(old.id, input)
      else contactId = store.addContact(input).id
      if (affected.length) resolveEmails(affected, loadSettings())
    }, affected.length > 0, verifier ? () => store.saveLeaveAccount(contactId, verifier) : undefined)
    res.json(snapshot())
  })
}
