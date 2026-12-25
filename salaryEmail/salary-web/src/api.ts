import type {
  CheckReport,
  Contact,
  Directory,
  EmployeeSummary,
  ImportResult,
  JobStatus,
  LogEntry,
  Schedule,
  ScheduleState,
  SentMail,
  SettingsView,
  SyncState,
} from '../shared/types'
import type { PayrollRun, SalaryProfile } from '../shared/salary'

export async function req<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: init.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
  })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || `请求失败 (${res.status})`), { status: res.status })
  return data as T
}

export interface Batch {
  payrollId?: string
  id: string
  revision: string
  month: string
  type: string
  version: number
  approved: boolean
}
export interface AuditEntry {
  time: string
  /** 操作人展示名：工号 + 姓名，或角色 / IP */
  actor: string
  role: string
  action: string
  batch: string
}
export interface Meta {
  scheduled: string | null
  smtpReady: boolean
  batch: Batch | null
  bcc: string
  source: string | null
  importedAt: string | null
}

export const api = {
  authState: () => req<{ role?: "hr"|"admin"|"finance"|"employee"; employeeId?:string; employeeName?:string; needPassword: boolean; loggedIn: boolean }>('/api/auth/state'),
  login: (username: string, password: string) =>
    req<{ ok: boolean; error?: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password, username }),
    }),
  changePassword: (currentPassword: string, newPassword: string) =>
    req<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  settings: () => req<SettingsView>('/api/settings'),
  saveSettings: (body: Record<string, unknown>) =>
    req<SettingsView>('/api/settings', { method: 'PUT', body: JSON.stringify(body) }),
  testMail: (to: string) =>
    req<{ ok: boolean }>('/api/settings/test', { method: 'POST', body: JSON.stringify({ to }) }),

  importFile: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<ImportResult>('/api/import', { method: 'POST', body: fd })
  },

  employees: () => req<{ employees: EmployeeSummary[]; meta: Meta }>('/api/employees'),
  fields: () => req<string[]>('/api/template-fields'),
  reports: () => req<Omit<JobStatus, 'results'>[]>('/api/reports'),
  simulate: (ids: string[], force: boolean, revision: string) =>
    req<{ jobId: string }>('/api/simulate', {
      method: 'POST',
      body: JSON.stringify({ ids, force, revision }),
    }),
  testSlip: (id: string, revision: string, to: string) =>
    req('/api/test-slip', { method: 'POST', body: JSON.stringify({ id, revision, to, confirmed: true }) }),
  render: (id: string) =>
    req<{ name: string; revision: string; testTo: string; subject: string; html: string; text: string }>(
      `/api/employees/${id}/render`,
    ),
  clear: () => req<{ ok: boolean }>('/api/employees', { method: 'DELETE' }),
  bindEmail: (id: string, payload: { email?: string; contactId?: string }) =>
    req<{ ok: boolean; employee: EmployeeSummary }>('/api/employees/bind', {
      method: 'POST',
      body: JSON.stringify({ id, ...payload }),
    }),
  resolveEmails: (confirmationToken?: string) =>
    req<{ warnings: string[]; unmatched: number; changedCount: number; confirmationToken?: string; appointmentCancelled?: boolean }>('/api/employees/resolve', {
      method: 'POST',
      body: JSON.stringify({ confirmationToken }),
    }),

  contacts: () => req<Directory>('/api/contacts'),
  deletionImpact: (id:string, revision:string) =>
    req<{count:number; batchRevision:string|null; approved:boolean}>(
      '/api/contacts/' + encodeURIComponent(id) + '/deletion?revision=' + encodeURIComponent(revision)),
  deleteContact: (id:string, revision:string, batchRevision:string|null) =>
    req<Directory>('/api/contacts', {
      method:'DELETE', body:JSON.stringify({id, revision, batchRevision, confirmed:true}),
    }),
  saveContact: (person: Contact, revision: string, confirmRevision?: string, initialPassword?: string, useEmployeeNumber?: boolean) =>
    req<Directory & {confirmRevision?:string}>('/api/contacts', {
      method:'POST', body:JSON.stringify({...person, revision, confirmRevision, initialPassword, useEmployeeNumber}),
    }),
  saveDepartment: (revision:string, name:string, previous?:string, remove=false) =>
    req<Directory>('/api/departments', {
      method:'POST', body:JSON.stringify({revision, name, previous, remove}),
    }),

  batch: (body: Partial<Batch> & { approve?: boolean }) =>
    req<{ ok: boolean; revision: string }>('/api/batch', { method: 'POST', body: JSON.stringify(body) }),
  reconcile: (revision: string, id: string, status: string) =>
    req('/api/reconcile', { method: 'POST', body: JSON.stringify({ revision, id, status }) }),
  reconcileArchived: (batchId: string, logId: string, status: 'success' | 'failed') =>
    req('/api/reconcile', { method: 'POST', body: JSON.stringify({ batchId, logId, status }) }),
  history: () =>
    req<{
      batches: {
        id: string
        source: string
        time: string
        kind: string
        month: string
        count: number
        version: number
        approved: number
        sent: number
        failed: number
        uncertain: number
        sending: number
      }[]
      backup: string
    }>('/api/history'),
  audit: () => req<{ entries: AuditEntry[] }>('/api/audit'),
  detail: (id: string) =>
    req<{ employees: { name: string; email: string; empNo: string; total: string }[]; logs: LogEntry[] }>(
      '/api/history/' + id,
    ),
  send: (ids: string[], force: boolean, revision: string) =>
    req<{ jobId: string }>('/api/send', { method: 'POST', body: JSON.stringify({ ids, force, revision }) }),
  job: (id: string) => req<JobStatus>(`/api/job/${id}`),
  cancelJob: (id: string) => req<{ ok: boolean }>(`/api/job/${id}/cancel`, { method: 'POST' }),

  /** 发送前体检 */
  check: () => req<CheckReport>('/api/check'),

  schedule: () => req<ScheduleState>('/api/schedule'),
  saveSchedule: (body: Partial<Schedule> & { revision: string }) =>
    req<ScheduleState>('/api/schedule', { method: 'PUT', body: JSON.stringify(body) }),
  runSchedule: (revision: string) =>
    req<ScheduleState & { result?: string }>('/api/schedule/run', {
      method: 'POST',
      body: JSON.stringify({ revision }),
    }),

  /** 薪资管理系统 */
  payrollProgress:()=>req<{month:string;version:number;sent:number;issues:number;total:number}[]>('/api/payroll/progress'),
  payrollMonths: () => req<{ months: string[] }>('/api/payroll/months'),
  payrollProfiles: () => req<{ profiles: SalaryProfile[] }>('/api/payroll/profiles'),
  payrollProfileHistory: (employeeId: string) =>
    req<{ history: SalaryProfile[] }>(`/api/payroll/profiles/${encodeURIComponent(employeeId)}/history`),
  savePayrollProfile: (profile: Record<string, unknown>) =>
    req<{ ok: boolean; profile: SalaryProfile }>('/api/payroll/profiles', {
      method: 'POST',
      body: JSON.stringify(profile),
    }),
  removePayrollProfile: (employeeId: string, effectiveFrom: string) =>
    req<{ ok: boolean }>(`/api/payroll/profiles/${encodeURIComponent(employeeId)}/${encodeURIComponent(effectiveFrom)}`, {
      method: 'DELETE',
    }),
  payrollRuns: (month?: string) =>
    req<{ runs: PayrollRun[];reviewRequired:boolean }>('/api/payroll/runs' + (month ? '?month=' + encodeURIComponent(month) : '')),
  generatePayroll: (month: string, newVersion = false, excluded: string[] = [], draft?: PayrollRun) =>
    req<PayrollRun & { reused: boolean }>('/api/payroll/generate', {
      method: 'POST',
      body: JSON.stringify({ month, newVersion, excluded, draftId: draft?.id, updatedAt: draft?.updatedAt }),
    }),
  payrollRun: (id: string) => req<PayrollRun>('/api/payroll/runs/' + encodeURIComponent(id)),
  deletePayrollDraft: (id: string, updatedAt: string) =>
    req<{ ok: boolean }>('/api/payroll/runs/' + encodeURIComponent(id) + '?updatedAt=' + encodeURIComponent(updatedAt), { method: 'DELETE' }),
  adjustPayroll: (id: string, body: { employeeId: string; key: string; updatedAt: string; amount: string; reason: string }) =>
    req<{ ok: boolean }>('/api/payroll/runs/' + encodeURIComponent(id) + '/adjust', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  removePayrollAdjustment: (id: string, body: { employeeId: string; key: string; updatedAt: string }) =>
    req<{ ok: boolean }>('/api/payroll/runs/' + encodeURIComponent(id) + '/adjust/remove', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  lockPayroll: (id: string, updatedAt: string) =>
    req<{ ok: boolean }>('/api/payroll/runs/' + encodeURIComponent(id) + '/lock', { method: 'POST', body: JSON.stringify({ updatedAt }) }),
  sentMail: (id: string) => req<{ mail: SentMail }>('/api/logs/' + encodeURIComponent(id) + '/mail'),
  usePayroll: (id: string, confirmedChanges: PayrollRun['emailChanges']) =>
    req<{ ok: boolean; month: string; version: number; count: number; revision: string }>(
      '/api/payroll/runs/' + encodeURIComponent(id) + '/use',
      { method: 'POST', body: JSON.stringify({ confirmedChanges }) },
    ),
}
