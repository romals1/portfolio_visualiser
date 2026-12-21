/** Where trades live (Supabase, or this browser in local mode) plus the localStorage cache. */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { IbkrSettings } from './ibkr'
import type { LoadResponse } from './sync'
import { cleanRule, type NewTag, type Tag, type TagLinks } from './tags'
import type { MarketData, NewTrade, Trade } from './types'

export interface TradeStore {
  kind: 'cloud' | 'local'
  /** Trades plus whatever market data the store holds (see load_portfolio in supabase/migrations). */
  load(symbols: string[], since: Record<string, string>): Promise<LoadResponse>
  /** Inserts trades; rows whose external_id already exists are skipped. Returns the saved rows. */
  insert(rows: NewTrade[]): Promise<Trade[]>
  update(id: string, patch: Partial<NewTrade>): Promise<Trade>
  remove(ids: string[]): Promise<void>
  createTag(tag: NewTag): Promise<Tag>
  updateTag(id: string, patch: Partial<NewTag>): Promise<Tag>
  deleteTag(id: string): Promise<void>
  /** Adds (on) or removes the manual link between each trade and the tag. */
  linkTag(tagId: string, tradeIds: string[], on: boolean): Promise<void>
  /** Interactive Brokers Flex settings (see ibkr.ts); null when not connected. */
  loadIbkr(): Promise<IbkrSettings | null>
  /** Saves the settings, or disconnects with null. */
  saveIbkr(settings: IbkrSettings | null): Promise<void>
}

export function normaliseTag(row: Record<string, unknown>): Tag {
  return {
    id: String(row.id),
    name: String(row.name),
    color: (row.color as string | null) ?? null,
    rule: cleanRule(row.rule),
  }
}

const TAG_COLUMNS = 'id,name,color,rule'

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
      return {
        ...res,
        trades: res.trades.map((t) => normaliseTrade(t as unknown as Record<string, unknown>)),
        tags: res.tags?.map((g) => normaliseTag(g as unknown as Record<string, unknown>)),
      }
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
    async createTag(tag) {
      const { data, error } = await client.from('tags').insert(tag).select(TAG_COLUMNS).single()
      if (error) throw new Error(error.message)
      return normaliseTag(data as Record<string, unknown>)
    },
    async updateTag(id, patch) {
      const { data, error } = await client.from('tags').update(patch).eq('id', id).select(TAG_COLUMNS).single()
      if (error) throw new Error(error.message)
      return normaliseTag(data as Record<string, unknown>)
    },
    async deleteTag(id) {
      const { error } = await client.from('tags').delete().eq('id', id)
      if (error) throw new Error(error.message)
    },
    async linkTag(tagId, tradeIds, on) {
      for (const part of chunks(tradeIds, 200)) {
        const { error } = on
          ? await client
              .from('trade_tags')
              .upsert(part.map((trade_id) => ({ trade_id, tag_id: tagId })), { onConflict: 'trade_id,tag_id', ignoreDuplicates: true })
          : await client.from('trade_tags').delete().eq('tag_id', tagId).in('trade_id', part)
        if (error) throw new Error(error.message)
      }
    },
    async loadIbkr() {
      const { data, error } = await client.from('ibkr_settings').select('token,query_ids,last_synced_at').maybeSingle()
      if (error) throw new Error(error.message)
      return (data as IbkrSettings | null) ?? null
    },
    async saveIbkr(settings) {
      const { error } = settings
        ? await client.from('ibkr_settings').upsert(settings, { onConflict: 'user_id' })
        : await client.from('ibkr_settings').delete().not('user_id', 'is', null)
      if (error) throw new Error(error.message)
    },
  }
}

const LOCAL_TRADES = 'pv:local-trades'
const LOCAL_TAGS = 'pv:local-tags'

interface LocalTags {
  tags: Tag[]
  links: TagLinks
}

const LOCAL_IBKR = 'pv:local-ibkr'

export function localStore(): TradeStore {
  const read = (): Trade[] => {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_TRADES) ?? '[]') as Trade[]
    } catch {
      return []
    }
  }
  const write = (trades: Trade[]) => localStorage.setItem(LOCAL_TRADES, JSON.stringify(trades))
  const readTags = (): LocalTags => {
    try {
      const v = JSON.parse(localStorage.getItem(LOCAL_TAGS) ?? 'null') as LocalTags | null
      return v ?? { tags: [], links: {} }
    } catch {
      return { tags: [], links: {} }
    }
  }
  const writeTags = (v: LocalTags) => localStorage.setItem(LOCAL_TAGS, JSON.stringify(v))
  return {
    kind: 'local',
    async load() {
      const { tags, links } = readTags()
      const trade_tags = Object.entries(links).flatMap(([trade_id, ids]) => ids.map((tag_id) => ({ trade_id, tag_id })))
      return { trades: sortTrades(read()), tags, trade_tags, symbols: [], bars: {}, events: [] }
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
      const v = readTags()
      for (const id of ids) delete v.links[id]
      writeTags(v)
    },
    async createTag(tag) {
      const v = readTags()
      if (v.tags.some((g) => g.name === tag.name)) throw new Error(`A tag called ${tag.name} already exists`)
      const saved = { ...tag, id: crypto.randomUUID() }
      writeTags({ ...v, tags: [...v.tags, saved] })
      return saved
    },
    async updateTag(id, patch) {
      const v = readTags()
      const i = v.tags.findIndex((g) => g.id === id)
      if (i < 0) throw new Error('Tag not found')
      v.tags[i] = { ...v.tags[i], ...patch }
      writeTags(v)
      return v.tags[i]
    },
    async deleteTag(id) {
      const v = readTags()
      const links: TagLinks = {}
      for (const [t, ids] of Object.entries(v.links)) {
        const rest = ids.filter((x) => x !== id)
        if (rest.length) links[t] = rest
      }
      writeTags({ tags: v.tags.filter((g) => g.id !== id), links })
    },
    async linkTag(tagId, tradeIds, on) {
      const v = readTags()
      for (const t of tradeIds) {
        const rest = (v.links[t] ?? []).filter((x) => x !== tagId)
        if (on) rest.push(tagId)
        if (rest.length) v.links[t] = rest
        else delete v.links[t]
      }
      writeTags(v)
    },
    async loadIbkr() {
      try {
        return JSON.parse(localStorage.getItem(LOCAL_IBKR) ?? 'null') as IbkrSettings | null
      } catch {
        return null
      }
    },
    async saveIbkr(settings) {
      if (settings) localStorage.setItem(LOCAL_IBKR, JSON.stringify(settings))
      else localStorage.removeItem(LOCAL_IBKR)
    },
  }
}

interface CacheEntry {
  trades: Trade[]
  market: MarketData
  tags?: Tag[]
  links?: TagLinks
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
