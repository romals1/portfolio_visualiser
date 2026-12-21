import { guessCurrency, priceSymbol, usdRateSymbol } from './markets'
import type { Bars, DisplayCurrency, MarketData, Trade } from './types'

/**
 * Per-bar series in the display currency. Cash-flow conventions:
 *   flowIn   cash put in that day (purchases including fees)
 *   flowOut  cash taken out that day (sale proceeds net of fees, plus dividends received)
 *   pnl      cumulative net profit: value - sum(flowIn) + sum(flowOut)
 * Buys count at the start of the day and sales/dividends at the end (see metrics.twrIndex).
 */
export interface Line {
  value: number[]
  pnl: number[]
  flowIn: number[]
  flowOut: number[]
  dividends: number[]
}

export interface Holding extends Line {
  key: string
  ticker: string
  exchange: string
  /** Yahoo symbol. */
  symbol: string
  /** Native currency of the price. */
  currency: string
  /** Shares held at each close, on today's (split-adjusted) share basis. */
  qty: number[]
  /** Native price used at each bar (forward-filled closes). */
  price: number[]
  /** False when Yahoo has no prices: the position is valued at its last trade price. */
  hasPrices: boolean
}

export interface Portfolio {
  dates: string[]
  currency: DisplayCurrency
  total: Line & {
    /** pnl = price + dividends + fx, valuing native-currency gains at the latest FX rate. */
    breakdown: { price: number[]; dividends: number[]; fx: number[] }
  }
  holdings: Holding[]
  /** The same purchases and sales made in each benchmark instead (dividends paid out as cash). */
  benchmarks: Record<string, Line>
  /** Symbols with no prices (held positions are valued at their last trade price). */
  missing: string[]
}

const zeros = (n: number) => new Array<number>(n).fill(0)

function cumsum(xs: number[]): number[] {
  const out = new Array<number>(xs.length)
  let s = 0
  for (let i = 0; i < xs.length; i++) out[i] = s += xs[i]
  return out
}

/** Index of the first axis date >= date, or -1. */
function indexOnOrAfter(dates: string[], date: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid] < date) lo = mid + 1
    else hi = mid
  }
  return lo < dates.length ? lo : -1
}

/** Forward-fill closes onto the axis; dates before the first close take the first close. */
function fillOnAxis(bars: Bars | undefined, dates: string[]): number[] | null {
  if (!bars || bars.d.length === 0) return null
  const out = new Array<number>(dates.length)
  let j = 0
  let last = bars.c[0]
  for (let i = 0; i < dates.length; i++) {
    while (j < bars.d.length && bars.d[j] <= dates[i]) last = bars.c[j++]
    out[i] = last
  }
  return out
}

export function computePortfolio(
  allTrades: Trade[],
  market: MarketData,
  currency: DisplayCurrency,
  benchmarkSymbols: string[] = [],
): Portfolio | null {
  const trades = allTrades
    .filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.date) && t.ticker.trim() && t.quantity > 0 && Number.isFinite(t.price))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  if (trades.length === 0) return null

  const groups = new Map<string, Trade[]>()
  for (const t of trades) {
    const key = `${t.exchange.toUpperCase()}:${t.ticker.trim().toUpperCase()}`
    const list = groups.get(key)
    if (list) list.push(t)
    else groups.set(key, [t])
  }

  // Axis: every trading day any held symbol has a close, plus every trade date.
  const first = trades[0].date
  const dateSet = new Set<string>(trades.map((t) => t.date))
  for (const list of groups.values()) {
    const bars = market.bars[priceSymbol(list[0].ticker, list[0].exchange)]
    if (bars) for (const d of bars.d) if (d >= first) dateSet.add(d)
  }
  const dates = [...dateSet].sort()
  const n = dates.length
  const missing = new Set<string>()

  const fxCache = new Map<string, number[]>()
  /** Rate converting one unit of `ccy` into the display currency, per bar (via USD). */
  const fxRate = (ccy: string): number[] => {
    const cached = fxCache.get(ccy)
    if (cached) return cached
    const usdPer = (c: string): number[] => {
      const sym = usdRateSymbol(c)
      if (!sym) return new Array<number>(n).fill(1)
      const filled = fillOnAxis(market.bars[sym], dates)
      if (!filled) missing.add(sym)
      return filled ?? new Array<number>(n).fill(1)
    }
    const rate =
      ccy === currency ? new Array<number>(n).fill(1) : (() => {
        const toUsd = usdPer(ccy)
        const displayInUsd = usdPer(currency)
        return toUsd.map((v, i) => v / displayInUsd[i])
      })()
    fxCache.set(ccy, rate)
    return rate
  }

  const holdings: Holding[] = []
  const tradeIn = zeros(n)
  const tradeOut = zeros(n)
  const bdPrice = zeros(n)
  const bdDiv = zeros(n)

  for (const [key, list] of groups) {
    const { ticker, exchange } = list[0]
    const symbol = priceSymbol(ticker, exchange)
    const ccy = list[0].currency || guessCurrency(symbol)
    const events = market.events[symbol] ?? []
    const splits = events.filter((e) => e.kind === 'split' && e.value > 0)
    const fx = fxRate(ccy)

    const qtyDelta = zeros(n)
    const cashIn = zeros(n)
    const cashOut = zeros(n)
    const tradePriceAt: (number | undefined)[] = new Array(n)
    for (const t of list) {
      // Yahoo prices are on today's share basis: restate older trades through later splits.
      let factor = 1
      for (const s of splits) if (s.date > t.date) factor *= s.value
      const i = indexOnOrAfter(dates, t.date)
      const gross = t.quantity * t.price
      if (t.side === 'BUY') {
        qtyDelta[i] += t.quantity * factor
        cashIn[i] += gross + (t.fees || 0)
      } else {
        qtyDelta[i] -= t.quantity * factor
        cashOut[i] += gross - (t.fees || 0)
      }
      tradePriceAt[i] = t.price / factor
    }
    const qty = cumsum(qtyDelta).map((q) => (Math.abs(q) < 1e-9 ? 0 : q))

    // Prices: closes where Yahoo has them; otherwise the most recent trade price.
    const closes = fillOnAxis(market.bars[symbol], dates)
    const firstBar = market.bars[symbol]?.d[0]
    const price = new Array<number>(n)
    let lastTradePrice = list[0].price
    for (let i = 0; i < n; i++) {
      if (tradePriceAt[i] !== undefined) lastTradePrice = tradePriceAt[i]!
      price[i] = closes && firstBar !== undefined && dates[i] >= firstBar ? closes[i] : lastTradePrice
    }
    if (!closes) missing.add(symbol)

    // Dividends: paid on shares held at the close before the ex-date.
    const divNative = zeros(n)
    for (const e of events) {
      if (e.kind !== 'div') continue
      const i = indexOnOrAfter(dates, e.date)
      if (i <= 0) continue
      const shares = qty[i - 1]
      if (shares > 0) divNative[i] += shares * e.value
    }

    const value = new Array<number>(n)
    const flowIn = new Array<number>(n)
    const flowOut = new Array<number>(n)
    const divDisplay = new Array<number>(n)
    const nativeNet = new Array<number>(n)
    for (let i = 0; i < n; i++) {
      value[i] = qty[i] * price[i] * fx[i]
      flowIn[i] = cashIn[i] * fx[i]
      flowOut[i] = (cashOut[i] + divNative[i]) * fx[i]
      divDisplay[i] = divNative[i] * fx[i]
      nativeNet[i] = cashIn[i] - cashOut[i]
      tradeIn[i] += cashIn[i] * fx[i]
      tradeOut[i] += cashOut[i] * fx[i]
    }
    const netFlow = cumsum(flowIn.map((v, i) => v - flowOut[i]))
    const pnl = value.map((v, i) => v - netFlow[i])

    // Breakdown at the latest rate: native price gains, native dividends, and FX as the rest.
    const rateNow = fx[n - 1]
    const nativeInvested = cumsum(nativeNet)
    const nativeDivs = cumsum(divNative)
    for (let i = 0; i < n; i++) {
      bdPrice[i] += (qty[i] * price[i] - nativeInvested[i]) * rateNow
      bdDiv[i] += nativeDivs[i] * rateNow
    }

    holdings.push({
      key,
      ticker: ticker.trim().toUpperCase(),
      exchange: exchange.toUpperCase(),
      symbol,
      currency: ccy,
      qty,
      price,
      hasPrices: closes !== null,
      value,
      pnl,
      flowIn,
      flowOut,
      dividends: cumsum(divDisplay),
    })
  }

  const sumOf = (pick: (h: Holding) => number[]) => {
    const out = zeros(n)
    for (const h of holdings) {
      const xs = pick(h)
      for (let i = 0; i < n; i++) out[i] += xs[i]
    }
    return out
  }
  const totalPnl = sumOf((h) => h.pnl)
  const total = {
    value: sumOf((h) => h.value),
    pnl: totalPnl,
    flowIn: sumOf((h) => h.flowIn),
    flowOut: sumOf((h) => h.flowOut),
    dividends: sumOf((h) => h.dividends),
    breakdown: {
      price: bdPrice,
      dividends: bdDiv,
      fx: totalPnl.map((p, i) => p - bdPrice[i] - bdDiv[i]),
    },
  }

  const benchmarks: Record<string, Line> = {}
  for (const sym of benchmarkSymbols) {
    const closes = fillOnAxis(market.bars[sym], dates)
    if (!closes) {
      missing.add(sym)
      continue
    }
    const fx = fxRate(market.meta[sym]?.currency ?? guessCurrency(sym))
    const divs = (market.events[sym] ?? []).filter((e) => e.kind === 'div')
    const divAt = zeros(n)
    for (const e of divs) {
      const i = indexOnOrAfter(dates, e.date)
      if (i > 0) divAt[i] += e.value
    }
    let units = 0
    const value = new Array<number>(n)
    const flowOut = new Array<number>(n)
    const dividends = new Array<number>(n)
    let divTotal = 0
    for (let i = 0; i < n; i++) {
      const px = closes[i] * fx[i]
      const div = units * divAt[i] * fx[i] // paid on units held at the previous close
      if (px > 0) units += (tradeIn[i] - tradeOut[i]) / px
      value[i] = units * px
      flowOut[i] = tradeOut[i] + div
      divTotal += div
      dividends[i] = divTotal
    }
    const netFlow = cumsum(tradeIn.map((v, i) => v - flowOut[i]))
    benchmarks[sym] = {
      value,
      pnl: value.map((v, i) => v - netFlow[i]),
      flowIn: tradeIn.slice(),
      flowOut,
      dividends,
    }
  }

  holdings.sort((a, b) => b.value[n - 1] - a.value[n - 1] || a.key.localeCompare(b.key))
  return { dates, currency, total, holdings, benchmarks, missing: [...missing].sort() }
}
