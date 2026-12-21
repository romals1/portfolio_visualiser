/** Trade tags: auto-tag rules, manual assignments, and the trade subset behind each tag. */
import { priceSymbol } from './markets'
import type { MarketData, Trade } from './types'

/**
 * Auto-tag rule. Every field that is set must match (AND); a list matches any of its values (OR).
 * Dates are inclusive. An empty rule matches nothing (a tag with no rule is manual only).
 */
export interface TagRule {
  account?: string[]
  exchange?: string[]
  currency?: string[]
  ticker?: string[]
  /** On or after, YYYY-MM-DD. */
  from?: string
  /** On or before, YYYY-MM-DD. */
  to?: string
}

export interface Tag {
  id: string
  name: string
  color: string | null
  rule: TagRule | null
}

export type NewTag = Omit<Tag, 'id'>

/** Manual assignments: trade id -> tag ids. */
export type TagLinks = Record<string, string[]>

const norm = (s: string | null | undefined) => (s ?? '').trim().toUpperCase()

export function ruleIsEmpty(rule: TagRule | null | undefined): boolean {
  if (!rule) return true
  return !rule.from && !rule.to && !['account', 'exchange', 'currency', 'ticker'].some((k) => (rule[k as keyof TagRule] as string[] | undefined)?.length)
}

export function matchesRule(t: Trade, rule: TagRule | null | undefined): boolean {
  if (!rule || ruleIsEmpty(rule)) return false
  const inList = (list: string[] | undefined, v: string | null) => !list?.length || list.some((x) => norm(x) === norm(v))
  return (
    inList(rule.account, t.account) &&
    inList(rule.exchange, t.exchange) &&
    inList(rule.currency, t.currency) &&
    inList(rule.ticker, t.ticker) &&
    (!rule.from || t.date >= rule.from) &&
    (!rule.to || t.date <= rule.to)
  )
}

/** Tag ids a trade carries on its own: rule matches plus manual links. */
export function directTags(t: Trade, tags: Tag[], links: TagLinks): Set<string> {
  const out = new Set(links[t.id] ?? [])
  for (const g of tags) if (matchesRule(t, g.rule)) out.add(g.id)
  return out
}

/** A trade, or the part of a sell that closes one lot, with the tags it counts towards. */
export interface TaggedTrade {
  trade: Trade
  tags: Set<string>
}

/**
 * Tags decide which buys belong to a tag; a sell belongs wherever the shares it sells were
 * bought. Sells are matched to open lots first in, first out (per symbol and account) and split
 * into one piece per lot, so "bought after June" includes selling those shares even in a month
 * the date rule doesn't cover, and never sells shares the subset doesn't hold. Any part of a sell
 * with no open lot left keeps the sell's own tags. Quantities are compared on today's share basis
 * through `market` splits.
 */
export function allocateTags(trades: Trade[], tags: Tag[], links: TagLinks, market: MarketData): TaggedTrade[] {
  const sorted = trades
    .slice()
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.side === b.side ? 0 : a.side === 'BUY' ? -1 : 1))
  const lots = new Map<string, { qty: number; tags: Set<string> }[]>()
  const out: TaggedTrade[] = []
  for (const t of sorted) {
    const own = directTags(t, tags, links)
    const symbol = priceSymbol(t.ticker, t.exchange)
    let factor = 1
    for (const e of market.events[symbol] ?? []) if (e.kind === 'split' && e.value > 0 && e.date > t.date) factor *= e.value
    const key = `${symbol}|${norm(t.account)}`
    const queue = lots.get(key) ?? []
    lots.set(key, queue)
    const qty = t.quantity * factor
    if (t.side === 'BUY') {
      queue.push({ qty, tags: own })
      out.push({ trade: t, tags: own })
      continue
    }
    // Sell: close lots FIFO, merging pieces whose tag sets are equal.
    let left = qty
    const pieces: { qty: number; tags: Set<string> }[] = []
    const add = (q: number, s: Set<string>) => {
      const same = pieces.find((p) => p.tags.size === s.size && [...s].every((x) => p.tags.has(x)))
      if (same) same.qty += q
      else pieces.push({ qty: q, tags: s })
    }
    while (left > 1e-9 && queue.length > 0) {
      const lot = queue[0]
      const take = Math.min(lot.qty, left)
      add(take, lot.tags)
      lot.qty -= take
      left -= take
      if (lot.qty <= 1e-9) queue.shift()
    }
    if (left > 1e-9) add(left, own)
    if (pieces.length === 1) {
      out.push({ trade: t, tags: pieces[0].tags })
      continue
    }
    for (const p of pieces) {
      const share = p.qty / qty
      out.push({ trade: { ...t, quantity: t.quantity * share, fees: t.fees * share }, tags: p.tags })
    }
  }
  return out
}

/** The trades (and partial sells) that make up one tag. */
export function tradesForTag(allocated: TaggedTrade[], tagId: string): Trade[] {
  return allocated.filter((x) => x.tags.has(tagId)).map((x) => x.trade)
}

/** Trades in any of `tagIds` (union); all trades when the list is empty. */
export function tradesForTags(allocated: TaggedTrade[], tagIds: string[]): Trade[] {
  if (tagIds.length === 0) return allocated.map((x) => x.trade)
  return allocated.filter((x) => tagIds.some((id) => x.tags.has(id))).map((x) => x.trade)
}

/** Readable summary of a rule, e.g. "account IBKR · US · from 2026-06-01". */
export function describeRule(rule: TagRule | null | undefined): string {
  if (!rule || ruleIsEmpty(rule)) return 'Manual'
  const parts: string[] = []
  if (rule.account?.length) parts.push(`account ${rule.account.join(' or ')}`)
  if (rule.exchange?.length) parts.push(`market ${rule.exchange.join(' or ')}`)
  if (rule.currency?.length) parts.push(rule.currency.join(' or '))
  if (rule.ticker?.length) parts.push(rule.ticker.join(', '))
  if (rule.from && rule.to) parts.push(`${rule.from} to ${rule.to}`)
  else if (rule.from) parts.push(`from ${rule.from}`)
  else if (rule.to) parts.push(`until ${rule.to}`)
  return parts.join(' · ')
}

export function linksFromRows(rows: { trade_id: string; tag_id: string }[]): TagLinks {
  const out: TagLinks = {}
  for (const r of rows) (out[r.trade_id] ??= []).push(r.tag_id)
  return out
}

/** Keep only known rule fields with sensible values (rules come back from jsonb or user input). */
export function cleanRule(raw: unknown): TagRule | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const list = (v: unknown) =>
    Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : undefined
  const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined)
  const rule: TagRule = {}
  for (const k of ['account', 'exchange', 'currency', 'ticker'] as const) {
    const xs = list(r[k])
    if (xs?.length) rule[k] = xs
  }
  if (date(r.from)) rule.from = date(r.from)
  if (date(r.to)) rule.to = date(r.to)
  return ruleIsEmpty(rule) ? null : rule
}
