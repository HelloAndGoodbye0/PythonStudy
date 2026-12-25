import { monthOf, checkEmployees } from './check'
import { store } from './store'
import { batchIssue } from './payrollSource'
import type { JobStatus, Schedule, ScheduleState } from '../../shared/types'
import { beijingOffsetMs } from '../../shared/beijingTime'

/** 由 index.ts 注入：真正执行批量发送，返回任务结果 */
type Sender = (force: boolean) => Promise<JobStatus>

let sender: Sender | null = null
let timer: NodeJS.Timeout | null = null
let running = false
let lastJobId: string | null = null

/** 每个月的第 day 天（超出当月天数时取最后一天） */
function buildAt(s: Schedule, year: number, month: number): Date {
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = s.day === 'last' ? days : Math.min(Math.max(Number(s.day) || 1, 1), days)
  return new Date(Date.UTC(year, month, day, clamp(s.hour, 0, 23), clamp(s.minute, 0, 59)) - beijingOffsetMs)
}

function clamp(n: number, min: number, max: number) {
  return Math.min(Math.max(Number(n) || 0, min), max)
}

/** 下一次执行时间 */
export function nextRunAt(s: Schedule, from = new Date()): Date | null {
  const beijing = new Date(from.getTime() + beijingOffsetMs)
  for (let i = 0; i < 15; i++) {
    const d = buildAt(s, beijing.getUTCFullYear(), beijing.getUTCMonth() + i)
    if (d.getTime() > from.getTime()) return d
  }
  return null
}

/** 按当前配置执行一次（定时任务到点 / 界面点「立即执行」） */
export async function runScheduled(reason = '定时', actor = 'scheduler'): Promise<string> {
  const s = store.schedule
  if (!sender) throw new Error('发送器未就绪')
  if (running) throw new Error('上一次任务还在运行中')

  const batch = store.batch
  if (!batch?.approved) throw Error('请先确认当前工资批次')
  const batchId = batch.id
  const due = s.enabled ? batch.due : undefined
  if (due && !store.claim(due, batchId)) {
    store.setSchedule({ enabled: false })
    store.setScheduleRun({ key: due, result: '计划已执行或中断，请到历史记录核对' })
    throw Error('计划已执行或中断，请到历史记录核对')
  }
  function finish(result: string) {
    if (due) store.finish(due, result, batchId)
    store.setScheduleRun({ key: due, result })
    store.audit(actor, result, batchId)
    return result
  }
  running = true
  try {
    if (due) store.setSchedule({ enabled: false })
    const blocked = batchIssue()
    if (blocked) return finish(reason + '执行已暂停：' + blocked)
    const emps = store.employees
    if (!emps.length) return finish(`${reason}执行跳过：尚未导入工资表`)

    // 发送前体检：有问题时按配置决定取消还是照发
    const month = monthOf(emps[0].sheet)
    const rep = checkEmployees(emps, store.prevSnapshot(month))
    const errs = rep.issues.filter((i) => i.level === 'error')
    if (errs.length && s.onError === 'abort') {
      return finish(`${reason}执行已取消（体检未通过）：${errs.map((i) => i.text).join('；')}`)
    }

    const j = await sender(false)
    lastJobId = j.id
    return finish(`${reason}执行完成：成功 ${j.success}，失败 ${j.failed} ，待核对 ${j.unknown}，跳过 ${j.skipped}`)
  } catch (e: any) {
    return finish(`${reason}执行失败：${e?.message ?? String(e)}`)
  } finally {
    running = false
  }
}

export async function tick() {
  const due = store.batch?.due
  if (!store.schedule.enabled || !due || !sender || running || Date.now() < Date.parse(due)) return
  if (Date.now() - Date.parse(due) > 3600000) {
    store.setSchedule({ enabled: false })
    store.setScheduleRun({ key: due, result: '已超过计划时间一小时，请人工核对' })
    return
  }
  await runScheduled()
}

export function initScheduler(send: Sender, intervalMs = 20_000) {
  sender = send
  if (timer) clearInterval(timer)
  timer = setInterval(() => {
    tick().catch(console.error)
  }, intervalMs)
  timer.unref()
  // 启动时先判断一次：服务在计划时间之后才开起来，1 小时内会补发
  tick().catch(console.error)
}

export function scheduleState(): ScheduleState {
  const s = store.schedule
  const next = s.enabled ? store.batch?.due : undefined
  // Keep an existing appointment's instant when upgrading from server-local time.
  if (next) {
    const date = new Date(Date.parse(next) + beijingOffsetMs)
    const expected = buildAt(s, date.getUTCFullYear(), date.getUTCMonth())
    if (Number.isFinite(date.getTime()) && expected.toISOString() !== next) {
      s.day = date.getUTCDate()
      s.hour = date.getUTCHours()
      s.minute = date.getUTCMinutes()
    }
  }
  return {
    ...s,
    nextRun: next ?? null,
    lastRun: store.scheduleLastRun,
    lastResult: store.scheduleLastResult,
    running,
    jobId: lastJobId,
  }
}

/** 校验并保存配置 */
export function saveSchedule(patch: Partial<Schedule>): ScheduleState {
  const cur = store.schedule
  const next: Partial<Schedule> = {}
  if (patch.enabled !== undefined) next.enabled = !!patch.enabled
  if (patch.day !== undefined) {
    if (patch.day === 'last') next.day = 'last'
    else {
      const d = Number(patch.day)
      if (!Number.isInteger(d) || d < 1 || d > 31) throw new Error('日期必须是 1-31 或「每月最后一天」')
      next.day = d
    }
  }
  if (patch.hour !== undefined) next.hour = clamp(patch.hour, 0, 23)
  if (patch.minute !== undefined) next.minute = clamp(patch.minute, 0, 59)

  next.skipSent = true
  next.onError = 'abort'
  if (next.enabled ?? cur.enabled) {
    if (!store.batch?.approved) throw Error('请先确认当前工资批次')
    store.batch.due = nextRunAt({ ...cur, ...next })!.toISOString()
  }
  store.setSchedule(next)
  return scheduleState()
}
