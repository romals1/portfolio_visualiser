import type { Bars, PriceEvent } from './types'

const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '')

/** The API sleeps when idle on Render's free plan; poke it as early as possible. */
export function wakeApi(): void {
  fetch(`${BASE}/api/health`).catch(() => {})
}

export interface RefreshResult {
  currency?: string | null
  timezone?: string | null
  bars?: Bars
  events?: PriceEvent[]
  quote?: { price: number | null; time: number | null }
  error?: string
}

export interface RefreshResponse {
  fetched_at: string
  results: Record<string, RefreshResult>
}

/** Fetch bars from Yahoo (via the API) for {symbol: fromDate}. The API also stores them. */
export async function fetchPrices(plan: Record<string, string>): Promise<RefreshResponse> {
  const res = await fetch(`${BASE}/api/prices/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbols: Object.entries(plan).map(([symbol, from]) => ({ symbol, from })) }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error(`Price server error (HTTP ${res.status})`)
  return res.json()
}
