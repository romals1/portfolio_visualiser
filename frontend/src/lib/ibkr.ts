/**
 * Interactive Brokers sync: the API fetches the user's Flex queries with their own Flex token
 * (backend/ibkr.py) and returns trade rows; this side decides which are new and saves them.
 */
import { type Candidate, planImport } from './importPlan'
import type { NewTrade, Trade } from './types'

const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '')

export interface IbkrSettings {
  /** Flex Web Service token (Client Portal → Settings → Flex Web Service). */
  token: string
  /** Flex Query IDs: an Activity query (history) and optionally a Trade Confirmation query (today). */
  query_ids: string[]
  /** Last successful sync (ISO), null before the first. */
  last_synced_at: string | null
}

/** How often the dashboard syncs on its own. Activity data only changes once a day. */
export const AUTO_SYNC_EVERY_MS = 4 * 60 * 60_000

export const SYNC_FILE = 'Interactive Brokers'

export function isSyncDue(s: IbkrSettings | null, now: Date): boolean {
  if (!s || !s.token || s.query_ids.length === 0 || !s.last_synced_at) return false // first sync is reviewed by hand
  return now.getTime() - Date.parse(s.last_synced_at) >= AUTO_SYNC_EVERY_MS
}

/** "123456, 654321" -> ['123456', '654321']. */
export function parseQueryIds(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).filter(Boolean))]
}

export function validateSettings(token: string, queryIds: string[]): string | null {
  if (!/^[0-9A-Za-z]{8,64}$/.test(token.trim())) return 'The Flex token is the long number from Flex Web Service settings'
  if (queryIds.length === 0) return 'Add at least one Flex Query ID'
  if (queryIds.length > 3) return 'At most 3 Flex Query IDs'
  if (!queryIds.every((q) => /^\d+$/.test(q))) return 'Flex Query IDs are numbers'
  return null
}

const FLEX_ERRORS: Record<string, string> = {
  '1012': 'Your IBKR Flex token has expired. Generate a new one in Client Portal → Settings → Flex Web Service.',
  '1013': 'Your IBKR Flex token is restricted to another IP address. Clear the IP restriction on the token.',
  '1014': 'IBKR says a Flex Query ID is invalid. Check the IDs.',
  '1015': 'IBKR says the Flex token is invalid. Check it, or generate a new one.',
}

/** Fetch trades from the user's Flex queries via the API. */
export async function fetchIbkrTrades(s: Pick<IbkrSettings, 'token' | 'query_ids'>): Promise<NewTrade[]> {
  const res = await fetch(`${BASE}/api/ibkr/trades`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: s.token.trim(), query_ids: s.query_ids }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) {
    let detail: unknown = null
    try {
      detail = ((await res.json()) as { detail?: unknown }).detail
    } catch {
      // not JSON
    }
    if (detail && typeof detail === 'object' && 'code' in detail) {
      const { code, message } = detail as { code: string; message: string }
      throw new Error(FLEX_ERRORS[code] ?? `IBKR error ${code}: ${message}`)
    }
    throw new Error(typeof detail === 'string' ? detail : `Sync server error (HTTP ${res.status})`)
  }
  const body = (await res.json()) as { trades: NewTrade[] }
  return body.trades
}

const groupKey = (t: Pick<Trade, 'date' | 'ticker' | 'exchange' | 'side'>) =>
  [t.date, t.ticker.toUpperCase(), t.exchange, t.side].join('|')

/**
 * planImport, plus one rule for rows saved before syncing existed (CSV imports, legacy rows; no
 * external_id): those may record a whole order where IBKR reports each fill separately. If saved
 * id-less rows for a day/ticker/side already cover the synced quantity, the synced fills are duplicates.
 */
export function planSync(fetched: NewTrade[], existing: Trade[]): Candidate[] {
  const candidates = planImport([{ name: SYNC_FILE, trades: fetched }], existing)

  const savedQty = new Map<string, number>()
  for (const t of existing) if (!t.external_id) savedQty.set(groupKey(t), (savedQty.get(groupKey(t)) ?? 0) + t.quantity)
  const ids = new Set(existing.map((t) => t.external_id).filter(Boolean))
  const fetchedQty = new Map<string, number>()
  for (const t of fetched) {
    if (t.external_id && ids.has(t.external_id)) continue
    fetchedQty.set(groupKey(t), (fetchedQty.get(groupKey(t)) ?? 0) + t.quantity)
  }

  return candidates.map((c) => {
    if (c.duplicate) return c
    const k = groupKey(c.trade)
    const covered = (savedQty.get(k) ?? 0) >= (fetchedQty.get(k) ?? Infinity) - 1e-6
    return covered ? { ...c, duplicate: true } : c
  })
}
