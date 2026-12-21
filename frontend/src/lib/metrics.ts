import type { Line } from './compute'

/**
 * Time-weighted return index (1 = start). Daily return:
 *   r[t] = (value[t] + flowOut[t]) / (value[t-1] + flowIn[t]) - 1
 * i.e. buys are invested at the start of the day, sales and dividends leave at its end.
 * Days with nothing invested are flat.
 */
export function twrIndex(line: Line): number[] {
  const n = line.value.length
  const out = new Array<number>(n)
  let index = 1
  let prev = 0
  for (let t = 0; t < n; t++) {
    const base = prev + line.flowIn[t]
    if (base > 1e-9) {
      const growth = (line.value[t] + line.flowOut[t]) / base
      if (Number.isFinite(growth) && growth > 0) index *= growth
    }
    out[t] = index
    prev = line.value[t]
  }
  return out
}

/** Daily returns implied by a TWR index; `null` on days with nothing invested. */
export function dailyReturns(line: Line, index: number[]): (number | null)[] {
  return index.map((v, t) => {
    const invested = (t > 0 ? line.value[t - 1] : 0) + line.flowIn[t]
    if (invested <= 1e-9) return null
    return v / (t > 0 ? index[t - 1] : 1) - 1
  })
}

export type RangeKey = '1M' | '3M' | '6M' | 'YTD' | '1Y' | '3Y' | '5Y' | 'All'
export const RANGES: RangeKey[] = ['1M', '3M', '6M', 'YTD', '1Y', '3Y', '5Y', 'All']

function addMonths(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + months)
  return d.toISOString().slice(0, 10)
}

/** First date included in a range ending at `last` (null = all history). */
export function rangeStartDate(range: RangeKey, last: string): string | null {
  switch (range) {
    case 'All':
      return null
    case 'YTD':
      return `${last.slice(0, 4)}-01-01`
    case '1M':
      return addMonths(last, -1)
    case '3M':
      return addMonths(last, -3)
    case '6M':
      return addMonths(last, -6)
    case '1Y':
      return addMonths(last, -12)
    case '3Y':
      return addMonths(last, -36)
    case '5Y':
      return addMonths(last, -60)
  }
}

/** Index of the last bar strictly before `start` (the range's baseline), or -1 if none. */
export function baselineIndex(dates: string[], start: string | null): number {
  if (!start) return -1
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid] < start) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

export interface RangeStats {
  pnl: number
  /** Time-weighted return over the range. */
  ret: number
  /** Annualised TWR; null for ranges shorter than a year. */
  annualised: number | null
  /** Annualised standard deviation of daily returns. */
  volatility: number | null
  /** Largest peak-to-trough fall of the TWR index (negative). */
  maxDrawdown: number | null
}

function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000
}

function std(xs: number[]): number {
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length
  return Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1))
}

/** Stats for bars (b, e] where b is the baseline index (-1 = from inception). */
export function rangeStats(dates: string[], line: Line, index: number[], b: number, e = dates.length - 1): RangeStats {
  const base = b >= 0 ? index[b] : 1
  const pnl = line.pnl[e] - (b >= 0 ? line.pnl[b] : 0)
  const ret = index[e] / base - 1
  const startDate = b >= 0 ? dates[b] : dates[0]
  const days = daysBetween(startDate, dates[e])
  const annualised = days >= 365 && ret > -1 ? (1 + ret) ** (365.25 / days) - 1 : null

  const daily = dailyReturns(line, index)
    .slice(b + 1, e + 1)
    .filter((r): r is number => r !== null)
  const volatility = daily.length >= 10 ? std(daily) * Math.sqrt(252) : null

  let peak = base
  let worst = 0
  for (let t = b + 1; t <= e; t++) {
    peak = Math.max(peak, index[t])
    worst = Math.min(worst, index[t] / peak - 1)
  }
  return { pnl, ret, annualised, volatility, maxDrawdown: e > b ? worst : null }
}

export interface RelativeStats {
  beta: number | null
  correlation: number | null
  /** Annualised Jensen's alpha against the benchmark, risk-free rate taken as 0. */
  alpha: number | null
  /** Annualised standard deviation of daily excess returns. */
  trackingError: number | null
  /** Annualised mean daily excess return over the tracking error. */
  informationRatio: number | null
}

/** Daily-return statistics of a line against a benchmark over bars (b, e]; null with < 10 shared days. */
export function relativeStats(line: Line, index: number[], bench: Line, benchIndex: number[], b: number, e: number): RelativeStats {
  const rp = dailyReturns(line, index)
  const rb = dailyReturns(bench, benchIndex)
  const xs: number[] = []
  const ys: number[] = []
  for (let t = b + 1; t <= e; t++) {
    const p = rp[t]
    const m = rb[t]
    if (p !== null && m !== null) {
      xs.push(m)
      ys.push(p)
    }
  }
  const none = { beta: null, correlation: null, alpha: null, trackingError: null, informationRatio: null }
  if (xs.length < 10) return none
  const n = xs.length
  const mx = xs.reduce((s, x) => s + x, 0) / n
  const my = ys.reduce((s, y) => s + y, 0) / n
  let cov = 0
  let vx = 0
  let vy = 0
  for (let i = 0; i < n; i++) {
    cov += (xs[i] - mx) * (ys[i] - my)
    vx += (xs[i] - mx) ** 2
    vy += (ys[i] - my) ** 2
  }
  const beta = vx > 0 ? cov / vx : null
  const excess = ys.map((y, i) => y - xs[i])
  const meanExcess = my - mx
  const te = Math.sqrt(excess.reduce((s, x) => s + (x - meanExcess) ** 2, 0) / (n - 1)) * Math.sqrt(252)
  return {
    beta,
    correlation: vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : null,
    alpha: beta === null ? null : (my - beta * mx) * 252,
    trackingError: te,
    informationRatio: te > 1e-12 ? (meanExcess * 252) / te : null,
  }
}

export type PeriodKey = 'week' | 'month' | 'quarter' | 'year'
export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'quarter', label: 'Quarter' },
  { key: 'year', label: 'Year' },
]

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Monday of the ISO week containing `date`. */
export function weekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

/** First calendar day of the period containing `date`. */
export function periodStart(date: string, period: PeriodKey): string {
  switch (period) {
    case 'week':
      return weekStart(date)
    case 'month':
      return `${date.slice(0, 7)}-01`
    case 'quarter': {
      const q = Math.floor((Number(date.slice(5, 7)) - 1) / 3)
      return `${date.slice(0, 4)}-${String(q * 3 + 1).padStart(2, '0')}-01`
    }
    case 'year':
      return `${date.slice(0, 4)}-01-01`
  }
}

export function periodLabel(start: string, period: PeriodKey): string {
  const y = start.slice(0, 4)
  const m = Number(start.slice(5, 7))
  switch (period) {
    case 'week':
      return `${Number(start.slice(8, 10))} ${MONTHS[m - 1]} ${y}`
    case 'month':
      return `${MONTHS[m - 1]} ${y}`
    case 'quarter':
      return `Q${Math.floor((m - 1) / 3) + 1} ${y}`
    case 'year':
      return y
  }
}

export interface PeriodBucket {
  start: string
  label: string
  /** Baseline bar (end of the previous period, or the range baseline) and last bar of this period. */
  from: number
  to: number
}

/** Split bars (b, e] into calendar periods. */
export function periodBuckets(dates: string[], period: PeriodKey, b: number, e = dates.length - 1): PeriodBucket[] {
  const out: PeriodBucket[] = []
  let from = b
  for (let t = b + 1; t <= e; t++) {
    const start = periodStart(dates[t], period)
    const last = t === e || periodStart(dates[t + 1], period) !== start
    if (last) {
      out.push({ start, label: periodLabel(start, period), from, to: t })
      from = t
    }
  }
  return out
}

/** Change of a cumulative series and of a TWR index over a bucket. */
export function bucketChange(pnl: number[], index: number[], bucket: PeriodBucket): { pnl: number; ret: number } {
  const p0 = bucket.from >= 0 ? pnl[bucket.from] : 0
  const i0 = bucket.from >= 0 ? index[bucket.from] : 1
  return { pnl: pnl[bucket.to] - p0, ret: index[bucket.to] / i0 - 1 }
}
