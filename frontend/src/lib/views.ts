/** Chart and table shapes derived from a computed Portfolio. Pure functions, no React. */
import type { Holding, Line, Portfolio } from './compute'
import { localToday } from './format'
import { bucketChange, periodBuckets, type PeriodKey, twrIndex } from './metrics'

export type Metric = 'net' | 'return' | 'value' | 'breakdown'
export const METRICS: { key: Metric; label: string }[] = [
  { key: 'net', label: 'Net return' },
  { key: 'return', label: 'Return %' },
  { key: 'value', label: 'Value' },
  { key: 'breakdown', label: 'Breakdown' },
]

export type View = 'total' | 'symbol'

export interface Series {
  name: string
  role: 'portfolio' | 'benchmark' | 'symbol' | 'other'
  /** Categorical colour slot (0-based). Fixed per entity so filters never repaint a line; "other" is grey. */
  slot: number
  y: number[]
}

export interface MainChart {
  x: string[]
  series: Series[]
  unit: 'money' | 'percent'
}

/** How many symbols get their own line in the by-symbol view; the rest fold into "Other". */
export const MAX_SYMBOL_LINES = 7

export function combineLines(lines: Line[], n: number): Line {
  const out: Line = { value: zeros(n), pnl: zeros(n), flowIn: zeros(n), flowOut: zeros(n), dividends: zeros(n) }
  for (const l of lines) {
    for (let t = 0; t < n; t++) {
      out.value[t] += l.value[t]
      out.pnl[t] += l.pnl[t]
      out.flowIn[t] += l.flowIn[t]
      out.flowOut[t] += l.flowOut[t]
      out.dividends[t] += l.dividends[t]
    }
  }
  return out
}

const zeros = (n: number) => new Array<number>(n).fill(0)

/** Window shown for baseline b: the baseline bar itself (so lines start at 0) through e. */
const windowStart = (b: number) => Math.max(b, 0)

function since(xs: number[], b: number, e: number): number[] {
  const base = b >= 0 ? xs[b] : 0
  return xs.slice(windowStart(b), e + 1).map((x) => x - base)
}

function growth(index: number[], b: number, e: number): number[] {
  const base = b >= 0 ? index[b] : 1
  return index.slice(windowStart(b), e + 1).map((x) => x / base - 1)
}

function lineSeries(line: Line, metric: Exclude<Metric, 'breakdown'>, b: number, e: number, index?: number[]): number[] {
  if (metric === 'net') return since(line.pnl, b, e)
  if (metric === 'value') return line.value.slice(windowStart(b), e + 1)
  return growth(index ?? twrIndex(line), b, e)
}

/** Holdings by all-time significance (value now + |P&L|): a stable order, so colours follow the symbol. */
export function rankHoldings(holdings: Holding[], e: number): Holding[] {
  const score = (h: Holding) => h.value[e] + Math.abs(h.pnl[e])
  return holdings.slice().sort((a, c) => score(c) - score(a))
}

function activeIn(h: Line & { qty: number[] }, b: number, e: number): boolean {
  for (let t = windowStart(b); t <= e; t++) if (h.qty[t] > 0) return true
  return Math.abs(h.pnl[e] - (b >= 0 ? h.pnl[b] : 0)) > 0.005
}

export function mainChart(
  p: Portfolio,
  metric: Metric,
  view: View,
  b: number,
  e: number,
  benchmarks: string[],
  index: number[],
): MainChart {
  const x = p.dates.slice(windowStart(b), e + 1)
  const unit = metric === 'return' ? 'percent' : 'money'
  const series: Series[] = []

  if (metric === 'breakdown') {
    const { price, dividends, fx } = p.total.breakdown
    series.push({ name: 'Net return', role: 'portfolio', slot: 0, y: since(p.total.pnl, b, e) })
    series.push({ name: 'Price', role: 'symbol', slot: 1, y: since(price, b, e) })
    series.push({ name: 'Dividends', role: 'symbol', slot: 2, y: since(dividends, b, e) })
    series.push({ name: 'Currency', role: 'symbol', slot: 3, y: since(fx, b, e) })
    return { x, series, unit }
  }

  if (view === 'symbol') {
    const ranked = rankHoldings(p.holdings, p.dates.length - 1)
    const own = ranked.length > MAX_SYMBOL_LINES + 1 ? MAX_SYMBOL_LINES : ranked.length
    ranked.slice(0, own).forEach((h, slot) => {
      if (activeIn(h, b, e)) series.push({ name: h.ticker, role: 'symbol', slot, y: lineSeries(h, metric, b, e) })
    })
    const rest = ranked.slice(own).filter((h) => activeIn(h, b, e))
    if (rest.length > 0) {
      const other = combineLines(rest, p.dates.length)
      series.push({ name: `Other (${rest.length})`, role: 'other', slot: -1, y: lineSeries(other, metric, b, e) })
    }
    return { x, series, unit }
  }

  series.push({ name: 'Portfolio', role: 'portfolio', slot: 0, y: lineSeries(p.total, metric, b, e, index) })
  benchmarks.forEach((sym, i) => {
    const line = p.benchmarks[sym]
    if (line) series.push({ name: sym, role: 'benchmark', slot: i + 1, y: lineSeries(line, metric, b, e) })
  })
  return { x, series, unit }
}

export interface PeriodRow {
  start: string
  label: string
  /** Last bar of the period (the period may still be running). */
  end: string
  pnl: number
  ret: number
  bench: { pnl: number; ret: number } | null
}

export function periodRows(
  p: Portfolio,
  index: number[],
  period: PeriodKey,
  b: number,
  e: number,
  bench?: { line: Line; index: number[] },
): PeriodRow[] {
  return periodBuckets(p.dates, period, b, e).map((bucket) => ({
    start: bucket.start,
    label: bucket.label,
    end: p.dates[bucket.to],
    ...bucketChange(p.total.pnl, index, bucket),
    bench: bench ? bucketChange(bench.line.pnl, bench.index, bucket) : null,
  }))
}

/** Last bar before the most recent Sunday (local time): the "since Sunday" baseline, as in v1. */
export function sundayBaseline(dates: string[], today = localToday()): number {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - d.getUTCDay())
  const sunday = d.toISOString().slice(0, 10)
  let i = dates.length - 1
  while (i >= 0 && dates[i] >= sunday) i--
  return i
}

export interface HoldingRow {
  key: string
  ticker: string
  exchange: string
  currency: string
  qty: number
  price: number
  value: number
  weight: number
  day: number
  week: number
  pnl: number
  ret: number
  open: boolean
  hasPrices: boolean
}

export function holdingRows(p: Portfolio): HoldingRow[] {
  const e = p.dates.length - 1
  const total = p.total.value[e]
  const sunday = sundayBaseline(p.dates)
  return p.holdings.map((h) => {
    const idx = twrIndex(h)
    return {
      key: h.key,
      ticker: h.ticker,
      exchange: h.exchange,
      currency: h.currency,
      qty: h.qty[e],
      price: h.price[e],
      value: h.value[e],
      weight: total > 0 ? h.value[e] / total : 0,
      day: e > 0 ? h.pnl[e] - h.pnl[e - 1] : h.pnl[e],
      week: h.pnl[e] - (sunday >= 0 ? h.pnl[sunday] : 0),
      pnl: h.pnl[e],
      ret: idx[e] - 1,
      open: h.qty[e] > 1e-9,
      hasPrices: h.hasPrices,
    }
  })
}
