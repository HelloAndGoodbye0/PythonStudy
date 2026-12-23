import crypto from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { store } from './store'
import { getSessionSecret, getWebPassword } from './config'

const COOKIE = 'salary_sid'
const MAX_AGE = 8 * 3600

type Role = 'admin' | 'hr' | 'finance'
type Session = { role: Role | 'employee'; employeeId?: string }
const passwords = {
  admin: getWebPassword(),
  hr: process.env.HR_PASSWORD?.trim() || '',
  finance: process.env.FINANCE_PASSWORD?.trim() || '',
}
if (!passwords.admin && (passwords.hr || passwords.finance)) throw Error('启用角色前请设置 WEB_PASSWORD')
const configured = Object.values(passwords).filter(Boolean)
if (new Set(configured).size !== configured.length) throw Error('各角色密码不能相同')
function managementRole(username: string): Role | undefined {
  const name = username.toLowerCase()
  return Object.hasOwn(passwords, name) ? name as Role : undefined
}
export function isManagementUsername(username: string) {
  return managementRole(username) !== undefined
}
function matchesPassword(role: Role, password: string) {
  const expected = Buffer.from(passwords[role])
  const provided = Buffer.from(password)
  return expected.length > 0 && provided.length === expected.length && crypto.timingSafeEqual(provided, expected)
}
function sign(role: Role, exp: string) {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(JSON.stringify([role, passwords[role], exp]))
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
function employeeLogin(res: Response, empNo: string, password: string) {
  if (!authEnabled() || password.length > 128) return false
  const accountId = store.leaveLoginOwner(empNo)
  const person = store.contacts.find(c => c.active && (accountId
    ? c.id === accountId
    : c.empNo.toLowerCase() === empNo.toLowerCase() && !store.leaveLoginName(c.id)))
  const verifier = person && store.leaveAccount(person.id)
  const [salt, hash] = (verifier || '00000000000000000000000000000000:').split(':')
  const digest = crypto.scryptSync(password, salt, 32).toString('hex')
  if (!person || !verifier || !equalHash(hash, digest)) return false
  const exp = String(Date.now() + MAX_AGE * 1000)
  setCookie(res, ['employee', encodeURIComponent(person.id), exp, employeeSignature(person.id, exp, verifier)].join('.'))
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
      return { role: 'employee', employeeId: person.id }
    return
  }
  const [key, exp, mac] = token.split('.'),
    role = key as Role
  if (
    !Object.hasOwn(passwords, role) ||
    !passwords[role] ||
    !(Number(exp) > Date.now()) ||
    !/^[a-f0-9]{64}$/.test(mac)
  )
    return
  if (crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(sign(role, exp)))) return { role }
}
export function authEnabled() {
  return !!passwords.admin
}
export function isLoggedIn(req: Request) {
  return !!session(req)
}
export function verifyPassword(password: string) {
  return !authEnabled() || matchesPassword('admin', password)
}
export function login(res: Response, username: string, password: string) {
  if (!username || !password || username.length > 49) return false
  const role = managementRole(username)
  if (!role) {
    // Keep employee accounts that predate the reserved management names reachable.
    const fallback = /^employee:(admin|hr|finance)$/i.exec(username)
    return employeeLogin(res, fallback?.[1] ?? username, password)
  }
  if (!matchesPassword(role, password)) return false
  const exp = String(Date.now() + MAX_AGE * 1000)
  setCookie(res, [role, exp, sign(role, exp)].join('.'))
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
  if (req.path.startsWith('/leave/') && (role === 'employee' || role === 'hr')) return next()
  const attendance = req.path.startsWith('/attendance/')
  const historyRead = req.method === 'GET' && /^\/history(?:\/[^/]+)?$/.test(req.path)
  if (role === 'hr' && (attendance || /^\/(?:contacts|departments)(?:\/|$)/.test(req.path))) return next()
  if (
    role === 'finance' &&
    ((req.method === 'GET' && (attendance || req.path === '/contacts')) ||
      historyRead ||
      /^\/(?:payroll|employees|reports|template-fields|check|simulate|send|test-slip|batch|reconcile|schedule|job|logs)(?:\/|$)/.test(
        req.path,
      ))
  )
    return next()
  res.status(403).json({ error: '当前角色没有操作权限' })
}
