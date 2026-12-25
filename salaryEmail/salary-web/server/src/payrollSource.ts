import { changedLockedLeaveRequests } from '../../shared/leave'
import { hasOverlappingLeaveResolution, type Period } from '../../shared/attendance'
import { profileFor, calculateRow, type PayrollRun } from '../../shared/salary'
import { applyPolicy, policyFor } from '../../shared/insurance'
import { store } from './store'

export function sameAttendance(run: PayrollRun, p: Period | undefined) {
  const source = run.source
  if (!p?.locked || !p.snapshot || p.version !== source.version || source.month !== run.month) return false
  if (source.contentHash) return source.contentHash === p.contentHash
  // Older payroll records only contain the original lock time.
  return source.locked === p.locked ||
    (!!p.contentHash && source.locked === p.versions?.[p.contentHash]?.firstLocked)
}

export function lockedLeaveIssue(period: Period | undefined) {
  if (!period?.locked || !period.snapshot) return ''
  if (changedLockedLeaveRequests(period, store.leaveRequests()).size)
    return '存在待同步的请假变更，请解锁并重新锁定考勤后重新算薪'
  if (hasOverlappingLeaveResolution(period))
    return '请假时长与自定义考勤核对重叠，请解锁考勤并重新核对'
  if (period.approvedLeaves?.length && !store.globalLeavePayPolicy())
    return '本月有已批准的请假，请先由人事或管理员在「规则设置 → 请假计薪规则」中设置'
  return ''
}

export function leavePayPolicyChanged(run: PayrollRun, period: Period | undefined) {
  if (!period?.approvedLeaves?.length) return false
  return store.globalLeavePayPolicy()?.revision !== run.leavePayPolicy?.revision
}

// 历史快照仍可查阅。只允许发送当前考勤对应的最高锁定版本。
export function emailChanges(run: PayrollRun) {
  const people = new Map(store.contacts.map(c => [c.id,c]))
  return run.rows.flatMap(row => {
    const before = run.recipients?.[row.employeeId]
    const after = people.get(row.employeeId)?.email.trim() ?? ''
    return before === after ? [] : [{ name:row.name, empNo:row.empNo, before:before ?? '旧版无快照', after }]
  })
}

function payChanges(run: PayrollRun) {
  const profiles = store.payrollProfiles()
  const policy = policyFor(store.insurancePolicies(), run.month)
  const changedPolicy = policy?.revision !== run.insurancePolicy?.revision
  const details: string[] = []
  for (const row of run.rows) {
    const current = profileFor(profiles,row.employeeId,run.month)
    const changedProfile = current?.updatedAt !== row.profile.updatedAt
    if (!changedProfile && !changedPolicy) continue
    const reason = [changedProfile?'薪资档案':'',changedPolicy?'公司扣款':''].filter(Boolean).join('、')
    let difference = '档案缺失'
    if (current) {
      try {
        const next = calculateRow({ profile:{...current,deductions:applyPolicy(current,policy)},
          attendance:row.attendance, adjustments:row.adjustments, standardMinutes:run.standardMinutes, penaltyRules:run.penaltyRules })
        if (JSON.stringify(next.items) === JSON.stringify(row.items)) continue
        difference = '实发 ' + row.net + ' → ' + (next.netCents/100).toFixed(2) + ' 元'
      } catch { difference = '请检查扣款基数和档案' }
    }
    details.push(row.empNo + ' ' + row.name + '（' + reason + '，' + difference + '）')
  }
  return details.length ? '计薪数据已变更，涉及 ' + details.length + ' 人，请生成更正版本：' + details.join('、') : ''
}

export function sourceIssue(run: PayrollRun, runs = store.payrollRuns(run.month)) {
  const p = store.attendance(run.month)
  if (!sameAttendance(run, p))
    return '来源考勤已解锁或变更，请重新算薪'
  const leaveIssue = lockedLeaveIssue(p)
  if (leaveIssue) return leaveIssue
  if (leavePayPolicyChanged(run, p)) return '请假计薪规则已变更，请重新算薪'
  const currentRules = store.attendancePenaltyRules() ?? p?.penaltyRules
  if (run.penaltyRules && currentRules?.revision !== run.penaltyRules.revision)
    return '考勤扣款规则已变更，请重新算薪'
  if (runs.some((r) => r.month === run.month && r.status === 'locked' && r.version > run.version))
    return '已有更高锁定版本，请使用新版'
  if (run.rows.some((r) => r.attendance.expected <= 0 || r.profile.effectiveFrom > run.month))
    return '存在零应出勤或未生效档案，请重新算薪'
  if (run.status === 'locked') {
    if (store.reviewRequired() && (!run.reviewer || !run.makers?.length || run.makers.includes(run.reviewer)))
      return '此版本未经他人复核，请生成新版本后由其他人复核锁定'
    return payChanges(run)
  }
  return ''
}

export function batchIssue() {
  const b = store.batch
  if (!b?.payrollId)
    return store.meta.source?.startsWith('薪资管理系统 · ') ? '旧批次未绑定工资条，请重新载入' : ''
  const run = store.payrollRun(b.payrollId)
  if (
    !run ||
    run.status !== 'locked' ||
    run.month !== b.month ||
    run.version !== b.version ||
    b.type !== '月度工资'
  )
    return '工资条与批次不一致，请重新载入'
  const issue = sourceIssue(run)
  if (issue) return issue
  const people = new Map(store.contacts.map((c) => [c.id, c]))
  const rows = new Map(run.rows.map((r) => [r.empNo, r]))
  if (!b.confirmedEmails || store.employees.some(e => {
    const row = rows.get(e.empNo || '')
    return !row || b.confirmedEmails?.[row.empNo] !== e.email ||
      people.get(row.employeeId)?.email.trim() !== e.email
  })) return '收件邮箱已变化或未经复核，请重新载入工资条并确认邮箱'
  if (
    run.rows.length !== store.employees.length ||
    store.employees.some((e) => {
      const row = rows.get(e.empNo || '')
      const c = row && people.get(row.employeeId)
      return (
        !row ||
        !c ||
        c.empNo !== row.empNo ||
        c.name !== row.name ||
        e.name !== row.name ||
        JSON.stringify(row.items) !== JSON.stringify(e.items)
      )
    })
  )
    return '员工身份或工资明细与锁定版本不一致，请重新核对'
  return ''
}
