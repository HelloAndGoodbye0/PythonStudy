export type PenaltyBasis =
  | 'lateCount'
  | 'lateMinutes'
  | 'earlyCount'
  | 'earlyMinutes'
  | 'missedCount'
  | 'absentMinutes'

export type PenaltyMode =
  | 'perCount'
  | 'perDuration'
  | 'tiered'
  | 'progressiveRate'
  | 'eventCount'
  | 'hourly'

export const PENALTY_KEYS = [
  '迟到扣款',
  '迟到次数附加扣款',
  '早退扣款',
  '缺卡扣款',
  '旷工扣款',
] as const
export type PenaltyKey = (typeof PENALTY_KEYS)[number]

export const PENALTY_MODE_LABEL: Record<PenaltyMode, string> = {
  perCount: '按次数',
  perDuration: '按分钟',
  tiered: '阶梯区间',
  progressiveRate: '分段累计费率',
  eventCount: '迟到次数附加',
  hourly: '按旷工工时',
}

export const PENALTY_BASIS_LABEL: Record<PenaltyBasis, string> = {
  lateCount: '迟到次数',
  lateMinutes: '迟到分钟',
  earlyCount: '早退次数',
  earlyMinutes: '早退分钟',
  missedCount: '缺卡次数',
  absentMinutes: '旷工分钟',
}

const UNIT: Record<PenaltyBasis, string> = {
  lateCount: '次',
  lateMinutes: '分钟',
  earlyCount: '次',
  earlyMinutes: '分钟',
  missedCount: '次',
  absentMinutes: '分钟',
}

export interface PenaltyTier {
  from: number
  amountCents: number
  /** 分段累计费率模式下，每单位扣款（分） */
  rateCents?: number
}

export interface PenaltyRule {
  key: PenaltyKey
  enabled: boolean
  mode: PenaltyMode
  basis: PenaltyBasis
  free: number
  step: number
  amountCents: number
  /** 0 表示不封顶 */
  capCents: number
  tiers: PenaltyTier[]
}

export interface PenaltyRules {
  revision: string
  updatedAt: string
  items: PenaltyRule[]
}

export interface AttendancePenaltyInput {
  late?: number
  lateCount?: number
  lateEvents?: number[]
  early?: number
  earlyCount?: number
  missedCount?: number
  absent?: number
  /** 旷工计价的原始工资和对应分钟数，保留完整精度到整月扣款结算。 */
  absenceRate?: { cents: number; minutes: number }
}

export interface AttendancePenaltyItem {
  key: string
  cents: number
  note: string
}

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

function yuan(cents: number) {
  return (Math.max(0, cents) / 100).toFixed(2)
}

export function modesFor(key: PenaltyKey): PenaltyMode[] {
  if (key === '迟到扣款') return ['perCount', 'perDuration', 'tiered', 'progressiveRate']
  if (key === '迟到次数附加扣款') return ['eventCount']
  if (key === '早退扣款') return ['perCount', 'perDuration', 'tiered']
  if (key === '旷工扣款') return ['hourly']
  return ['perCount']
}

export function basisFor(key: PenaltyKey, mode: PenaltyMode): PenaltyBasis {
  if (key === '缺卡扣款') return 'missedCount'
  if (key === '旷工扣款') return 'absentMinutes'
  if (key === '迟到次数附加扣款') return 'lateCount'
  if (mode === 'perCount') return key === '迟到扣款' ? 'lateCount' : 'earlyCount'
  return key === '迟到扣款' ? 'lateMinutes' : 'earlyMinutes'
}

export function defaultTiers(key: PenaltyKey): PenaltyTier[] {
  if (key === '迟到扣款') {
    return [
      { from: 0, amountCents: 0, rateCents: 0 },
      { from: 10, amountCents: 0, rateCents: 250 },
      { from: 30, amountCents: 0, rateCents: 500 },
      { from: 60, amountCents: 0, rateCents: 750 },
    ]
  }
  if (key === '迟到次数附加扣款') {
    return [
      { from: 1, amountCents: 1000 },
      { from: 2, amountCents: 2000 },
      { from: 3, amountCents: 3000 },
      { from: 4, amountCents: 4000 },
      { from: 5, amountCents: 5000 },
    ]
  }
  if (key === '早退扣款') {
    return [
      { from: 0, amountCents: 1000 },
      { from: 30, amountCents: 2000 },
      { from: 60, amountCents: 5000 },
    ]
  }
  return []
}

export function defaultPenaltyRules(revision: string, updatedAt: string): PenaltyRules {
  return {
    revision,
    updatedAt,
    items: [
      {
        key: '迟到扣款',
        enabled: true,
        mode: 'progressiveRate',
        basis: 'lateMinutes',
        free: 0,
        step: 1,
        amountCents: 0,
        capCents: 0,
        tiers: defaultTiers('迟到扣款'),
      },
      {
        key: '迟到次数附加扣款',
        enabled: true,
        mode: 'eventCount',
        basis: 'lateCount',
        free: 10,
        step: 1,
        amountCents: 0,
        capCents: 0,
        tiers: defaultTiers('迟到次数附加扣款'),
      },
      {
        key: '早退扣款',
        enabled: false,
        mode: 'perDuration',
        basis: 'earlyMinutes',
        free: 10,
        step: 30,
        amountCents: 2000,
        capCents: 20000,
        tiers: defaultTiers('早退扣款'),
      },
      {
        key: '缺卡扣款',
        enabled: false,
        mode: 'perCount',
        basis: 'missedCount',
        free: 0,
        step: 1,
        amountCents: 1000,
        capCents: 10000,
        tiers: [],
      },
      {
        key: '旷工扣款',
        enabled: true,
        mode: 'hourly',
        basis: 'absentMinutes',
        free: 0,
        step: 1,
        amountCents: 0,
        capCents: 0,
        tiers: [],
      },
    ],
  }
}

function inferMode(raw: Record<string, unknown>, key: PenaltyKey): PenaltyMode {
  if (raw.mode) return raw.mode as PenaltyMode
  const tiers = Array.isArray(raw.tiers) ? raw.tiers : []
  if (tiers.some((t) => (t as { rateCents?: unknown })?.rateCents !== undefined)) return 'progressiveRate'
  if (tiers.length) return 'tiered'
  if (!raw.key && !raw.basis) return modesFor(key)[0]
  if (String(raw.basis ?? '') === 'absentMinutes') return 'hourly'
  return String(raw.basis ?? '').endsWith('Minutes') ? 'perDuration' : 'perCount'
}

function normalizeTiers(raw: unknown, key: PenaltyKey): PenaltyTier[] {
  const source = Array.isArray(raw) && raw.length ? raw : defaultTiers(key)
  ensure(source.length > 0 && source.length <= 10, key + ' 阶梯档位需为 1～10 项')
  const tiers = source.map((item) => {
    const row = (item ?? {}) as Record<string, unknown>
    const from = Number(row.from ?? 0)
    const amountCents = Number(row.amountCents ?? 0)
    const rateCents = row.rateCents === undefined ? undefined : Number(row.rateCents)
    ensure(Number.isInteger(from) && from >= 0 && from <= 100000, key + ' 阶梯起点无效')
    ensure(Number.isInteger(amountCents) && amountCents >= 0 && amountCents <= 100000000, key + ' 阶梯金额无效')
    if (rateCents !== undefined)
      ensure(Number.isInteger(rateCents) && rateCents >= 0 && rateCents <= 1000000, key + ' 每分钟扣款无效')
    return rateCents === undefined ? { from, amountCents } : { from, amountCents, rateCents }
  })
  ensure(new Set(tiers.map((t) => t.from)).size === tiers.length, key + ' 阶梯起点重复')
  return tiers.sort((a, b) => a.from - b.from)
}

export function normalizePenaltyRules(value: unknown, revision: string, updatedAt: string): PenaltyRules {
  const rawItems = Array.isArray((value as { items?: unknown })?.items)
    ? ((value as { items: unknown[] }).items)
    : []
  const items = PENALTY_KEYS.map((key) => {
    const raw = (rawItems.find((v) => (v as { key?: unknown })?.key === key) ?? {}) as Record<string, unknown>
    const mode = inferMode(raw, key)
    ensure(modesFor(key).includes(mode), key + ' 不支持该扣款方式')
    const basis = basisFor(key, mode)
    const free = Number(raw.free ?? 0)
    const step = Number(raw.step ?? 1)
    const amountCents = Number(raw.amountCents ?? 0)
    const capCents = Number(raw.capCents ?? 0)
    ensure(Number.isInteger(free) && free >= 0 && free <= 100000, key + ' 免扣数量无效')
    ensure(Number.isInteger(step) && step >= 1 && step <= 100000, key + ' 扣款单位无效')
    ensure(Number.isInteger(amountCents) && amountCents >= 0 && amountCents <= 100000000, key + ' 扣款金额无效')
    ensure(Number.isInteger(capCents) && capCents >= 0 && capCents <= 100000000, key + ' 月上限无效')
    return {
      key,
      enabled: raw.enabled === true || raw.enabled === 'true',
      mode,
      basis,
      free,
      step,
      amountCents,
      capCents,
      tiers: mode === 'tiered' || mode === 'progressiveRate' || mode === 'eventCount'
        ? normalizeTiers(raw.tiers, key)
        : [],
    }
  })
  return { revision, updatedAt, items }
}

function progressiveRate(rule: PenaltyRule, quantity: number) {
  const tiers = [...rule.tiers].sort((a, b) => a.from - b.from)
  const parts: string[] = []
  let cents = 0
  for (let i = 0; i < tiers.length; i++) {
    const lower = tiers[i].from
    const upper = tiers[i + 1]?.from ?? Infinity
    const minutes = Math.max(0, Math.min(quantity, upper) - lower)
    if (!minutes) continue
    const rate = tiers[i].rateCents ?? 0
    cents += Math.round(minutes * rate)
    if (rate) parts.push(`${minutes}×${yuan(rate)}`)
  }
  return { cents, note: parts.join(' + ') }
}

function eventCount(rule: PenaltyRule, events: number[]) {
  const tiers = [...rule.tiers].sort((a, b) => a.from - b.from)
  let total = 0
  let activated = false
  let count = 0
  for (const minutes of events) {
    total += Math.max(0, Number(minutes) || 0)
    if (activated) count++
    else if (total > rule.free) activated = true
  }
  if (!count) return { cents: 0, note: '' }
  const amounts: number[] = []
  let cents = 0
  for (let i = 1; i <= count; i++) {
    let amount = 0
    for (const tier of tiers) if (tier.from <= i) amount = tier.amountCents
    amounts.push(amount / 100)
    cents += amount
  }
  return { cents, note: `超出 ${rule.free} 分钟后 ${count} 次 · ${amounts.join('+')}` }
}

export function calculateAttendancePenalties(
  attendance: AttendancePenaltyInput,
  rules?: PenaltyRules,
): AttendancePenaltyItem[] {
  const result: AttendancePenaltyItem[] = []
  const values: Record<PenaltyBasis, number> = {
    lateCount: Number(attendance.lateCount) || 0,
    lateMinutes: Number(attendance.late) || 0,
    earlyCount: Number(attendance.earlyCount) || 0,
    earlyMinutes: Number(attendance.early) || 0,
    missedCount: Number(attendance.missedCount) || 0,
    absentMinutes: Number(attendance.absent) || 0,
  }
  for (const rule of rules?.items ?? []) {
    if (!rule?.enabled) continue
    const mode = rule.mode ?? inferMode(rule as unknown as Record<string, unknown>, rule.key)
    const unit = UNIT[rule.basis]
    const label = PENALTY_BASIS_LABEL[rule.basis]
    const value = Math.max(0, values[rule.basis])
    const quantity = Math.max(0, value - rule.free)

    let cents = 0
    let note = ''
    if (mode === 'progressiveRate') {
      if (!quantity) continue
      const result = progressiveRate(rule, quantity)
      cents = result.cents
      note = `累计迟到 ${value} 分钟 · 免 ${rule.free} 分钟 · ${result.note}`
    } else if (mode === 'eventCount') {
      const source = Array.isArray(attendance.lateEvents) ? attendance.lateEvents : []
      const estimated = !source.length && values.lateCount > 0 && values.lateMinutes > 0
      const events = estimated
        ? Array.from({ length: values.lateCount }, () => values.lateMinutes / values.lateCount)
        : source
      const result = eventCount(rule, events)
      cents = result.cents
      note = result.note ? `迟到次数附加 · ${estimated ? '按平均分钟估算 · ' : ''}${result.note}` : ''
    } else if (mode === 'hourly') {
      const rate = attendance.absenceRate
      if (!value || !rate?.cents || rate.minutes <= 0) continue
      cents = Math.round((value * rate.cents) / rate.minutes)
      const unit = rate.cents * 60 / rate.minutes
      const hourly = Number.isInteger(unit) ? yuan(unit) : '约 ' + (unit / 100).toFixed(6).replace(/0+$/, '')
      note = `旷工 ${value} 分钟 ÷ 60 × 时薪 ${hourly} 元`
    } else if (mode === 'tiered') {
      if (!quantity) continue
      const tiers = [...rule.tiers].sort((a, b) => a.from - b.from)
      let hit = -1
      for (let i = 0; i < tiers.length; i++) if (quantity >= tiers[i].from) hit = i
      if (hit < 0 || tiers[hit].amountCents <= 0) continue
      cents = tiers[hit].amountCents
      const next = tiers[hit + 1]
      const range = next ? `${tiers[hit].from}-${next.from - 1}${unit}` : `${tiers[hit].from}${unit}以上`
      note = `${label} ${value}${unit} · 免 ${rule.free}${unit} · 落入 ${range} 档 · 固定扣 ${yuan(cents)} 元`
    } else {
      if (!quantity || !rule.amountCents) continue
      const times = Math.ceil(quantity / rule.step)
      cents = times * rule.amountCents
      const rate = rule.step === 1 ? '每次' : `每 ${rule.step}${unit}`
      note = `${label} ${value}${unit} · 免 ${rule.free}${unit} · ${rate} ${yuan(rule.amountCents)} 元 · 计 ${times} 次`
    }
    if (!note) continue
    if (rule.capCents > 0) {
      if (cents > rule.capCents) note += ` · 按上限 ${yuan(rule.capCents)} 元`
      cents = Math.min(cents, rule.capCents)
    }
    if (cents <= 0) continue
    result.push({ key: rule.key, cents, note })
  }
  return result
}
