/** Where trades live (Supabase, or this browser in local mode) plus the localStorage cache. */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { LoadResponse } from './sync'
import type { MarketData, NewTrade, Trade } from './types'

export interface TradeStore {
  kind: 'cloud' | 'local'
  /** Trades plus whatever market data the store holds (see load_portfolio in supabase/migrations). */
  load(symbols: string[], since: Record<string, string>): Promise<LoadResponse>
  /** Inserts trades; rows whose external_id already exists are skipped. Returns the saved rows. */
  insert(rows: NewTrade[]): Promise<Trade[]>
  update(id: string, patch: Partial<NewTrade>): Promise<Trade>
  remove(ids: string[]): Promise<void>
}

const COLUMNS = 'id,date,ticker,exchange,currency,side,quantity,price,fees,account,source,external_id,created_at'

export function normaliseTrade(row: Record<string, unknown>): Trade {
  return {
    id: String(row.id),
    date: String(row.date),
    ticker: String(row.ticker),
    exchange: String(row.exchange),
    currency: String(row.currency),
    side: row.side === 'SELL' ? 'SELL' : 'BUY',
    quantity: Number(row.quantity),
    price: Number(row.price),
    fees: Number(row.fees ?? 0),
    account: (row.account as string | null) ?? null,
    source: String(row.source ?? 'manual'),
    external_id: (row.external_id as string | null) ?? null,
    created_at: row.created_at as string | undefined,
  }
}

export function sortTrades(trades: Trade[]): Trade[] {
  return trades.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

function chunks<T>(xs: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size))
  return out
}

export function cloudStore(client: SupabaseClient): TradeStore {
  return {
    kind: 'cloud',
    async load(symbols, since) {
      const { data, error } = await client.rpc('load_portfolio', { p_symbols: symbols, p_since: since })
      if (error) throw new Error(error.message)
      const res = data as LoadResponse
      return { ...res, trades: res.trades.map((t) => normaliseTrade(t as unknown as Record<string, unknown>)) }
    },
    async insert(rows) {
      const saved: Trade[] = []
      for (const part of chunks(rows, 500)) {
        const { data, error } = await client
          .from('trades')
          .upsert(part, { onConflict: 'user_id,external_id', ignoreDuplicates: true })
          .select(COLUMNS)
        if (error) throw new Error(error.message)
        saved.push(...(data ?? []).map((r) => normaliseTrade(r as Record<string, unknown>)))
      }
      return saved
    },
    async update(id, patch) {
      const { data, error } = await client.from('trades').update(patch).eq('id', id).select(COLUMNS).single()
      if (error) throw new Error(error.message)
      return normaliseTrade(data as Record<string, unknown>)
    },
    async remove(ids) {
      for (const part of chunks(ids, 100)) {
        const { error } = await client.from('trades').delete().in('id', part)
        if (error) throw new Error(error.message)
      }
    },
  }
}

const LOCAL_TRADES = 'pv:local-trades'

export function localStore(): TradeStore {
  const read = (): Trade[] => {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_TRADES) ?? '[]') as Trade[]
    } catch {
      return []
    }
  }
  const write = (trades: Trade[]) => localStorage.setItem(LOCAL_TRADES, JSON.stringify(trades))
  return {
    kind: 'local',
    async load() {
      return { trades: sortTrades(read()), symbols: [], bars: {}, events: [] }
    },
    async insert(rows) {
      const trades = read()
      const ids = new Set(trades.map((t) => t.external_id).filter(Boolean))
      const saved = rows
        .filter((r) => !r.external_id || !ids.has(r.external_id))
        .map((r) => ({ ...r, id: crypto.randomUUID(), created_at: new Date().toISOString() }))
      write([...trades, ...saved])
      return saved
    },
    async update(id, patch) {
      const trades = read()
      const i = trades.findIndex((t) => t.id === id)
      if (i < 0) throw new Error('Trade not found')
      trades[i] = { ...trades[i], ...patch }
      write(trades)
      return trades[i]
    },
    async remove(ids) {
      const drop = new Set(ids)
      write(read().filter((t) => !drop.has(t.id)))
    },
  }
}

interface CacheEntry {
  trades: Trade[]
  market: MarketData
}

const cacheKey = (user: string) => `pv:cache:v1:${user}`

export function readCache(user: string): CacheEntry | null {
  try {
    const raw = localStorage.getItem(cacheKey(user))
    return raw ? (JSON.parse(raw) as CacheEntry) : null
  } catch {
    return null
  }
}

export function writeCache(user: string, entry: CacheEntry): void {
  try {
    localStorage.setItem(cacheKey(user), JSON.stringify(entry))
  } catch {
    // Quota exceeded or storage disabled: the app still works, just without the instant start.
  }
}

export function clearCache(user: string): void {
  localStorage.removeItem(cacheKey(user))
}
