export type Side = 'BUY' | 'SELL'
export type DisplayCurrency = 'USD' | 'AUD'

/** A trade, as stored in the Supabase `trades` table (supabase/migrations/0006_v2.sql). */
export interface Trade {
  id: string
  /** Trade date, YYYY-MM-DD, in the exchange's local time. */
  date: string
  /** Ticker as the broker shows it, e.g. 'CBA', 'AAPL'. */
  ticker: string
  /** Market code, see MARKETS in markets.ts: 'US' | 'ASX'. */
  exchange: string
  /** Trade currency: 'USD' | 'AUD'. Price and fees are in this currency. */
  currency: string
  side: Side
  /** Always positive. */
  quantity: number
  /** Per share, in `currency`. */
  price: number
  /** Total fees for the trade, in `currency`. */
  fees: number
  /** Broker / account label, e.g. 'Superhero', 'IBKR'. */
  account: string | null
  /** Where the row came from: 'manual' | 'csv' | 'ibkr' | 'legacy'. */
  source: string
  /** Broker trade id for idempotent syncs, namespaced like 'ibkr:123'. Unique per user. */
  external_id: string | null
  created_at?: string
}

export type NewTrade = Omit<Trade, 'id' | 'created_at'>

/** Daily closes for one Yahoo symbol, ascending by date. Split-adjusted, not dividend-adjusted. */
export interface Bars {
  d: string[]
  c: number[]
}

export interface PriceEvent {
  date: string
  /** div: cash per share (split-adjusted). split: new shares per old share. */
  kind: 'div' | 'split'
  value: number
}

export interface SymbolMeta {
  symbol: string
  currency: string | null
  timezone: string | null
  /** Earliest date requested from Yahoo. Earlier history is unknown. */
  history_from: string | null
  /** Last fetch attempt (ISO timestamp). */
  fetched_at: string | null
  error: string | null
}

/** Cached market data keyed by Yahoo symbol ('VOO', 'CBA.AX', 'AUDUSD=X'). */
export interface MarketData {
  bars: Record<string, Bars>
  events: Record<string, PriceEvent[]>
  meta: Record<string, SymbolMeta>
}

export const emptyMarket = (): MarketData => ({ bars: {}, events: {}, meta: {} })
