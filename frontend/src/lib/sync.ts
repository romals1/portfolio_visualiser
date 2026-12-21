/** Pure helpers for keeping the local market data cache in step with Supabase and Yahoo. */
import type { RefreshResponse } from './api'
import { isMarketOpen, isStale, localDate, priceSymbol, usdRateSymbol } from './markets'
import type { Tag } from './tags'
import type { Bars, MarketData, PriceEvent, SymbolMeta, Trade } from './types'

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Merge bars by date; fresh values win (a partial intraday bar is replaced by the close). */
export function upsertBars(old: Bars | undefined, fresh: Bars): Bars {
  if (!old || old.d.length === 0) return { d: fresh.d.slice(), c: fresh.c.slice() }
  if (fresh.d.length === 0) return old
  const map = new Map<string, number>()
  old.d.forEach((d, i) => map.set(d, old.c[i]))
  fresh.d.forEach((d, i) => map.set(d, fresh.c[i]))
  const d = [...map.keys()].sort()
  return { d, c: d.map((x) => map.get(x)!) }
}

function upsertEvents(old: PriceEvent[] | undefined, fresh: PriceEvent[]): PriceEvent[] {
  const map = new Map<string, PriceEvent>()
  for (const e of old ?? []) map.set(`${e.date}|${e.kind}`, e)
  for (const e of fresh) map.set(`${e.date}|${e.kind}`, e)
  return [...map.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

/** Shape returned by the load_portfolio RPC. */
export interface LoadResponse {
  trades: Trade[]
  /** Absent from stores or RPC versions without tags. */
  tags?: Tag[]
  trade_tags?: { trade_id: string; tag_id: string }[]
  symbols: SymbolMeta[]
  bars: Record<string, Bars>
  events: (PriceEvent & { symbol: string })[]
}

/** Apply an RPC load. Bars upsert; events and meta are complete for every symbol listed. */
export function applyLoad(market: MarketData, res: LoadResponse): MarketData {
  const bars = { ...market.bars }
  for (const [sym, b] of Object.entries(res.bars)) bars[sym] = upsertBars(bars[sym], b)
  const meta = { ...market.meta }
  for (const m of res.symbols) meta[m.symbol] = m
  const grouped: Record<string, PriceEvent[]> = {}
  for (const e of res.events) (grouped[e.symbol] ??= []).push({ date: e.date, kind: e.kind, value: e.value })
  const events = { ...market.events }
  for (const sym of new Set([...res.symbols.map((m) => m.symbol), ...Object.keys(grouped)])) {
    events[sym] = grouped[sym] ?? []
  }
  return { bars, events, meta }
}

/**
 * While a symbol's market is open, today's bar from its latest quote (null otherwise). Yahoo's
 * daily bars usually include the live price already; this covers the cases where they don't.
 * The close replaces it on a later refresh because bars upsert by date.
 */
export function liveBar(
  symbol: string,
  timezone: string | null,
  quote: { price: number | null; time: number | null } | undefined,
  now: Date,
): Bars | null {
  const price = quote?.price
  if (!quote || !price || !Number.isFinite(price) || price <= 0 || !quote.time) return null
  if (!isMarketOpen(symbol, timezone, now)) return null
  const at = new Date(quote.time * 1000)
  // Ignore a stale quote (e.g. a holiday or halted symbol).
  if (now.getTime() - at.getTime() > 30 * 60_000) return null
  const tz = timezone ?? (symbol.endsWith('.AX') ? 'Australia/Sydney' : 'America/New_York')
  return { d: [localDate(at, tz)], c: [price] }
}

/** Apply a Yahoo refresh for plan {symbol: from}. */
export function applyRefresh(market: MarketData, plan: Record<string, string>, res: RefreshResponse): MarketData {
  const bars = { ...market.bars }
  const events = { ...market.events }
  const meta = { ...market.meta }
  for (const [sym, r] of Object.entries(res.results)) {
    const prev = meta[sym]
    if (r.error) {
      meta[sym] = {
        symbol: sym,
        currency: prev?.currency ?? null,
        timezone: prev?.timezone ?? null,
        history_from: prev?.history_from ?? null,
        fetched_at: res.fetched_at,
        error: r.error,
      }
      continue
    }
    if (r.bars) bars[sym] = upsertBars(bars[sym], r.bars)
    const live = liveBar(sym, r.timezone ?? prev?.timezone ?? null, r.quote, new Date(res.fetched_at))
    if (live) bars[sym] = upsertBars(bars[sym], live)
    if (r.events) events[sym] = upsertEvents(events[sym], r.events)
    const from = plan[sym]
    meta[sym] = {
      symbol: sym,
      currency: r.currency ?? prev?.currency ?? null,
      timezone: r.timezone ?? prev?.timezone ?? null,
      history_from: prev?.history_from && prev.history_from < from ? prev.history_from : from,
      fetched_at: res.fetched_at,
      error: null,
    }
  }
  return { bars, events, meta }
}

/** Symbols the app needs besides traded ones: benchmarks and USD rates for every currency in play. */
export function extraSymbols(trades: Trade[], benchmarks: string[], display: string): string[] {
  const set = new Set<string>(benchmarks)
  for (const ccy of new Set([display, 'AUD', ...trades.map((t) => t.currency)])) {
    const sym = usdRateSymbol(ccy)
    if (sym) set.add(sym)
  }
  return [...set]
}

/**
 * What to ask Yahoo for: {symbol: from}. A symbol is backfilled from 10 days before it is
 * first needed when its stored history starts later, and otherwise refreshed from its last
 * bar when isStale() says a newer bar may exist.
 */
export function planRefresh(trades: Trade[], extras: string[], market: MarketData, now: Date): Record<string, string> {
  if (trades.length === 0) return {}
  const needed = new Map<string, string>()
  let first = trades[0].date
  for (const t of trades) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !t.ticker.trim()) continue
    if (t.date < first) first = t.date
    const sym = priceSymbol(t.ticker, t.exchange)
    const prev = needed.get(sym)
    if (!prev || t.date < prev) needed.set(sym, t.date)
  }
  for (const sym of extras) {
    const prev = needed.get(sym)
    if (!prev || first < prev) needed.set(sym, first)
  }

  const plan: Record<string, string> = {}
  for (const [sym, date] of needed) {
    const from = addDays(date, -10)
    const meta = market.meta[sym]
    if (meta?.error && !isStale(sym, meta, now)) continue
    if (!meta?.history_from || meta.history_from > from) {
      plan[sym] = from
    } else if (isStale(sym, meta, now)) {
      plan[sym] = market.bars[sym]?.d.at(-1) ?? from
    }
  }
  return plan
}

/**
 * A split found by a partial refresh re-bases all of Yahoo's history for that symbol,
 * so fetch the whole history again.
 */
export function splitRefetchPlan(
  before: MarketData,
  plan: Record<string, string>,
  res: RefreshResponse,
): Record<string, string> {
  const again: Record<string, string> = {}
  for (const [sym, r] of Object.entries(res.results)) {
    const historyFrom = before.meta[sym]?.history_from
    if (!historyFrom || historyFrom >= plan[sym]) continue
    const known = new Set((before.events[sym] ?? []).filter((e) => e.kind === 'split').map((e) => e.date))
    if ((r.events ?? []).some((e) => e.kind === 'split' && !known.has(e.date))) again[sym] = historyFrom
  }
  return again
}

/** For each cached symbol, only ask Supabase for bars from a week before the last one we hold. */
export function sinceMap(market: MarketData): Record<string, string> {
  const since: Record<string, string> = {}
  for (const [sym, b] of Object.entries(market.bars)) {
    const last = b.d.at(-1)
    if (last) since[sym] = addDays(last, -7)
  }
  return since
}

/** Symbols whose stored history now starts earlier than what this cache was built from. */
export function widenedHistory(before: MarketData, res: LoadResponse): string[] {
  return res.symbols
    .filter((m) => {
      const old = before.meta[m.symbol]?.history_from
      return old && m.history_from && m.history_from < old && before.bars[m.symbol]
    })
    .map((m) => m.symbol)
}
