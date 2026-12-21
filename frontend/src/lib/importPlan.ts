/** Which incoming trades are already saved: shared by the CSV import and the IBKR sync. */
import type { NewTrade, Trade } from './types'

export interface TradeFile {
  name: string
  trades: NewTrade[]
}

export interface Candidate {
  trade: NewTrade
  file: string
  duplicate: boolean
}

/** Same trade, compared loosely enough to survive rounding in different exports. */
function tradeKey(t: Pick<Trade, 'date' | 'ticker' | 'exchange' | 'side' | 'quantity' | 'price'>): string {
  return [t.date, t.ticker.toUpperCase(), t.exchange, t.side, t.quantity.toFixed(4), t.price.toFixed(3)].join('|')
}

/**
 * Marks rows that are already saved. Files are treated as overlapping views of one history: a trade
 * that appears n times in the busiest file is imported n times, minus the copies already saved.
 * Identical rows inside one file (e.g. partial fills) are kept.
 */
export function planImport(files: TradeFile[], existing: Trade[]): Candidate[] {
  const saved = new Map<string, number>()
  const ids = new Set(existing.map((t) => t.external_id).filter(Boolean))
  for (const t of existing) saved.set(tradeKey(t), (saved.get(tradeKey(t)) ?? 0) + 1)

  const busiest = new Map<string, number>()
  for (const f of files) {
    const counts = new Map<string, number>()
    for (const t of f.trades) counts.set(tradeKey(t), (counts.get(tradeKey(t)) ?? 0) + 1)
    for (const [k, n] of counts) busiest.set(k, Math.max(busiest.get(k) ?? 0, n))
  }
  const quota = new Map([...busiest].map(([k, n]) => [k, Math.max(0, n - (saved.get(k) ?? 0))]))

  const out: Candidate[] = []
  for (const f of files) {
    for (const trade of f.trades) {
      const k = tradeKey(trade)
      let duplicate = Boolean(trade.external_id && ids.has(trade.external_id))
      if (!duplicate) {
        const left = quota.get(k) ?? 0
        if (left > 0) quota.set(k, left - 1)
        else duplicate = true
      }
      if (trade.external_id) ids.add(trade.external_id)
      out.push({ trade, file: f.name, duplicate })
    }
  }
  return out
}
