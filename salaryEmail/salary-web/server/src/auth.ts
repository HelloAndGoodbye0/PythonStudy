import crypto from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { store } from './store'
import type { DepartmentRole } from '../../shared/types'
import { getSessionSecret, getWebPassword } from './config'

const COOKIE = 'salary_sid'
const MAX_AGE = 8 * 3600

type Session = { role: 'admin' | DepartmentRole; employeeId?: string }
const adminPassword = getWebPassword()

export function isManagementUsername(username: string) {
  return username.toLowerCase() === 'admin'
}
function matchesAdminPassword(password: string) {
  const expected = Buffer.from(adminPassword)
  const provided = Buffer.from(password)
  return expected.length > 0 && provided.length === expected.length && crypto.timingSafeEqual(provided, expected)
}
function signAdmin(exp: string) {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(JSON.stringify(['admin', adminPassword, exp]))
    .digest('hex')
}
function employeeSignature(id: string, exp: string, verifier: string) {
  return crypto.createHmac('sha256', getSessionSecret()).update(JSON.stringify(['employee', id, exp, verifier])).digest('hex')
}
function equalHash(a: string, b: string) {
  return /^[a-f0-9]{64}$/.test(a) && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
}
export function employeeVerifier(password: string) {
  const salt = crypto.randomBytes(16).toString('hex')
  return salt + ':' + crypto.scryptSync(password, salt, 32).toString('hex')
}
function matchesEmployeePassword(password: string, verifier?: string) {
  if (password.length > 128) return false
  const [salt, hash] = (verifier || '00000000000000000000000000000000:').split(':')
  const digest = crypto.scryptSync(password, salt, 32).toString('hex')
  return !!verifier && equalHash(hash, digest)
}
function setEmployeeCookie(res: Response, id: string, verifier: string) {
  const exp = String(Date.now() + MAX_AGE * 1000)
  setCookie(res, ['employee', encodeURIComponent(id), exp, employeeSignature(id, exp, verifier)].join('.'))
}
export function changeEmployeePassword(res: Response, employeeId: string, current: string, next: string) {
  const verifier = store.leaveAccount(employeeId)
  if (!matchesEmployeePassword(current, verifier)) return false
  const newVerifier = employeeVerifier(next)
  const loginName = store.leaveLoginName(employeeId)
  store.saveLeaveAccount(employeeId, newVerifier, loginName ?? undefined)
  setEmployeeCookie(res, employeeId, newVerifier)
  return true
}
function employeeLogin(res: Response, empNo: string, password: string) {
  if (!authEnabled() || password.length > 128) return false
  const accountId = store.leaveLoginOwner(empNo)
  const person = store.contacts.find(c => c.active && (accountId
    ? c.id === accountId
    : c.empNo.toLowerCase() === empNo.toLowerCase() && !store.leaveLoginName(c.id)))
  const verifier = person && store.leaveAccount(person.id)
  const valid = matchesEmployeePassword(password, verifier)
  if (!person || !verifier || !valid) return false
  setEmployeeCookie(res, person.id, verifier)
  res.locals.employeeId = person.id
  res.locals.role = store.departmentRole(person.department)
  return true
}
function session(req: Request): Session | undefined {
  if (!authEnabled()) return { role: 'admin' }
  const token = req.cookies?.[COOKIE]
  if (typeof token !== 'string') return
  if (token.startsWith('employee.')) {
    const [, encoded, exp, mac] = token.split('.')
    if (!encoded || !(Number(exp) > Date.now()) || !mac) return
    const person = store.contacts.find(c => c.active && encodeURIComponent(c.id) === encoded)
    const verifier = person && store.leaveAccount(person.id)
    if (person && verifier && equalHash(mac, employeeSignature(person.id, exp, verifier)))
      return { role: store.departmentRole(person.department), employeeId: person.id }
    return
  }
  const [key, exp, mac] = token.split('.')
  if (key === 'admin' && Number(exp) > Date.now() && mac && equalHash(mac, signAdmin(exp))) return { role: 'admin' }
}
export function authEnabled() {
  return !!adminPassword
}
export function isLoggedIn(req: Request) {
  return !!session(req)
}
export function verifyPassword(password: string) {
  return !authEnabled() || matchesAdminPassword(password)
}
export function login(res: Response, username: string, password: string) {
  if (!username || !password || username.length > 49) return false
  if (!isManagementUsername(username)) {
    // Keep employee accounts that predate the reserved management names reachable.
    const fallback = /^employee:(admin|hr|finance)$/i.exec(username)
    return employeeLogin(res, fallback?.[1] ?? username, password)
  }
  if (!matchesAdminPassword(password)) return false
  const exp = String(Date.now() + MAX_AGE * 1000)
  setCookie(res, ['admin', exp, signAdmin(exp)].join('.'))
  res.locals.role = 'admin'
  return true
}
function setCookie(res: Response, value: string) {
  res.cookie(COOKIE, value, {
    httpOnly: true,
    sameSite: 'strict',
    maxAge: MAX_AGE * 1000,
    path: '/',
  })
}

export function logout(res: Response) {
  res.clearCookie(COOKIE, { path: '/' })
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = session(req)
  const role = user?.role
  res.locals.role = role
  res.locals.employeeId = user?.employeeId
  if (['/auth/state', '/auth/login', '/auth/logout'].includes(req.path)) return next()
  if (!role) return res.status(401).json({ error: '未登录或登录已过期' })
  if (role === 'admin') return next()
  if (user.employeeId && ((req.path.startsWith('/leave/') || req.path.startsWith('/overtime/')) ||
    (req.method === 'POST' && req.path === '/auth/password'))) return next()
  const attendance = req.path.startsWith('/attendance/')
  const historyRead = req.method === 'GET' && /^\/history(?:\/[^/]+)?$/.test(req.path)
  if (role === 'hr' && (
    attendance ||
    /^\/(?:contacts|departments)(?:\/|$)/.test(req.path) ||
    /^\/payroll\/profiles(?:\/|$)/.test(req.path) ||
    /^\/payroll\/leave-pay(?:\/|$)/.test(req.path) ||
    (req.method === 'GET' && req.path === '/payroll/insurance')
  )) return next()
  if (role === 'finance' && req.path === '/payroll/leave-pay' && req.method !== 'GET')
    return res.status(403).json({ error: '仅管理员或人事可维护请假计薪规则' })
  if (
    role === 'finance' &&
    ((req.method === 'GET' && (attendance && !/^\/attendance\/(?:penalty-rules|overtime-config)$/.test(req.path) || req.path === '/contacts')) ||
      historyRead ||
      /^\/(?:payroll|employees|reports|template-fields|check|simulate|send|test-slip|batch|reconcile|schedule|job|logs)(?:\/|$)/.test(
        req.path,
      ))
  )
    return next()
  res.status(403).json({ error: '当前角色没有操作权限' })
}
