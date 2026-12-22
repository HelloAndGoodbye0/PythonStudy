import crypto from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { getSessionSecret, getWebPassword } from './config'

const COOKIE = 'salary_sid'
const MAX_AGE = 8 * 3600

type Role = 'admin' | 'hr' | 'finance'
const passwords = {
  admin: getWebPassword(),
  hr: process.env.HR_PASSWORD?.trim() || '',
  finance: process.env.FINANCE_PASSWORD?.trim() || '',
}
if (!passwords.admin && (passwords.hr || passwords.finance)) throw Error('启用角色前请设置 WEB_PASSWORD')
const configured = Object.values(passwords).filter(Boolean)
if (new Set(configured).size !== configured.length) throw Error('各角色密码不能相同')
export function passwordRole(password: string) {
  if (!authEnabled()) return 'admin'
  return (Object.keys(passwords) as Role[]).find((role) => {
    const a = Buffer.from(password),
      b = Buffer.from(passwords[role])
    return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b)
  })
}
function sign(role: Role, exp: string) {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(JSON.stringify([role, passwords[role], exp]))
    .digest('hex')
}
function session(req: Request) {
  if (!authEnabled()) return 'admin'
  const token = req.cookies?.[COOKIE]
  if (typeof token !== 'string') return
  const [key, exp, mac] = token.split('.'),
    role = key as Role
  if (
    !Object.hasOwn(passwords, role) ||
    !passwords[role] ||
    !(Number(exp) > Date.now()) ||
    !/^[a-f0-9]{64}$/.test(mac)
  )
    return
  if (crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(sign(role, exp)))) return role
}
export function authEnabled() {
  return !!passwords.admin
}
export function isLoggedIn(req: Request) {
  return !!session(req)
}
export function verifyPassword(password: string) {
  return passwordRole(password) === 'admin'
}
export function login(res: Response, password: string) {
  const role = passwordRole(password),
    exp = String(Date.now() + MAX_AGE * 1000)
  if (!role) return false
  res.cookie(COOKIE, [role, exp, sign(role, exp)].join('.'), {
    httpOnly: true,
    sameSite: 'strict',
    maxAge: MAX_AGE * 1000,
    path: '/',
  })
  return true
}

export function logout(res: Response) {
  res.clearCookie(COOKIE, { path: '/' })
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const role = session(req)
  res.locals.role = role
  if (['/auth/state', '/auth/login', '/auth/logout'].includes(req.path)) return next()
  if (!role) return res.status(401).json({ error: '未登录或登录已过期' })
  if (role === 'admin') return next()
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
