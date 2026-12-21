/**
 * Brokerage CSV importers. Everything here is pure: text in, `NewTrade`s out.
 *
 * Supported files (see `detectFormat` for how they are told apart):
 *  - Superhero "Transaction Statement": a few preamble lines, then a quoted header starting with
 *    "Transaction Date". Buys, sells, dividends and corporate actions share one table.
 *  - Interactive Brokers trade confirmation / Flex Query export: Symbol, Buy/Sell, TradeDate, Quantity,
 *    TradePrice, IBCommission, plus optional CurrencyPrimary, TradeID, AssetClass, ...
 *  - Manual: `date,ticker,action,quantity,price,fees,exchange,currency,account` (what `tradesToCsv` writes).
 */
import type { NewTrade, Side, Trade } from './types'
import { parseCsv, parseNumber, toCsv } from './csv'

export type CsvFormat = 'superhero' | 'ib' | 'manual'

export interface ParseOptions {
  /**
   * Market for the whole file. Replaces Superhero's auto-detection and IBKR's "AUD means ASX" rule;
   * in a manual file it only fills in rows that have no exchange of their own.
   */
  exchange?: 'ASX' | 'US'
  /** Account label for the imported trades. Defaults to 'Superhero' / 'IBKR'; manual rows keep their own, else this, else null. */
  account?: string | null
}

export interface ParseResult {
  format: CsvFormat
  /** Buys and sells only, oldest first. */
  trades: NewTrade[]
  /** Things worth telling the user: a guessed market, skipped rows, ... */
  warnings: string[]
}

type Market = 'ASX' | 'US'
type Row = string[]
type Parsed = { trades: NewTrade[]; warnings: string[] }

const LABEL: Record<CsvFormat, string> = { superhero: 'Superhero', ib: 'Interactive Brokers', manual: 'Manual' }

const UNRECOGNISED =
  'Unrecognised CSV format. Expected a Superhero transaction statement, an Interactive Brokers trade export ' +
  '(columns Symbol, Buy/Sell, TradeDate, Quantity, TradePrice, IBCommission) or a manual file with the columns ' +
  'date,ticker,action,quantity,price,fees,exchange,currency,account.'

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

/** Header text as a lookup key: "Buy/Sell", "buy_sell " and "BUY SELL" all become "buysell". */
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

const cell = (row: Row, i: number) => (i >= 0 && i < row.length ? row[i].trim() : '')
const isBlank = (row: Row) => row.every((c) => c.trim() === '')
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)
const isFractional = (n: number) => Math.abs(n - Math.round(n)) > 1e-9
const currencyFor = (exchange: Market) => (exchange === 'ASX' ? 'AUD' : 'USD')

/** Column finder for a header row. Names are `key()`ed; the first one that exists wins; -1 if none do. */
function columns(header: Row): (...names: string[]) => number {
  const index = new Map<string, number>()
  header.forEach((h, i) => {
    const k = key(h)
    if (k && !index.has(k)) index.set(k, i)
  })
  return (...names) => {
    for (const n of names) {
      const i = index.get(n)
      if (i !== undefined) return i
    }
    return -1
  }
}

function requireColumns(format: CsvFormat, cols: Record<string, number>): void {
  const missing = Object.keys(cols).filter((name) => cols[name] < 0)
  if (missing.length > 0) {
    throw new Error(
      `${LABEL[format]} CSV is missing ${missing.length === 1 ? 'a required column' : 'required columns'}: ${missing.join(', ')}`,
    )
  }
}

/** `row` is the 1-based record number in the file. */
const rowError = (format: CsvFormat, row: number, message: string) =>
  new Error(`${LABEL[format]} CSV, row ${row}: ${message}`)

function numberCell(format: CsvFormat, row: number, what: string, raw: string): number {
  const n = parseNumber(raw)
  if (Number.isNaN(n)) throw rowError(format, row, raw === '' ? `missing ${what}` : `invalid ${what} "${raw}"`)
  return n
}

/** Fees are always stored positive; an empty cell means none. */
const feeCell = (format: CsvFormat, row: number, raw: string) =>
  raw === '' ? 0 : Math.abs(numberCell(format, row, 'fees', raw))

/**
 * A real calendar date as 'YYYY-MM-DD'. Accepts `20250131` (IBKR), `2025-01-31` and `31/01/2025`
 * (day first, as Superhero writes it), optionally followed by a time. Anything else is null.
 */
function parseDate(raw: string): string | null {
  const s = raw.trim()
  const ymd = /^(\d{4})(\d{2})(\d{2})(?!\d)/.exec(s) ?? /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s)
  const dmy = ymd ? null : /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?!\d)/.exec(s)
  let y: number, m: number, d: number
  if (ymd) {
    y = +ymd[1]
    m = +ymd[2]
    d = +ymd[3]
  } else if (dmy) {
    d = +dmy[1]
    m = +dmy[2]
    y = +dmy[3]
  } else {
    return null
  }
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return null
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null // day 0 of next month = last day of this one
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${y}-${pad(m)}-${pad(d)}`
}

const MARKET_ALIASES = new Map<string, Market>([
  ['ASX', 'ASX'],
  ['AX', 'ASX'],
  ['US', 'US'],
  ['USA', 'US'],
  ['NYSE', 'US'],
  ['NASDAQ', 'US'],
  ['ARCA', 'US'],
  ['AMEX', 'US'],
  ['BATS', 'US'],
])
const normalizeExchange = (raw: string): Market | null => MARKET_ALIASES.get(raw.trim().toUpperCase()) ?? null

/** `opts.exchange`, validated, or null when the caller did not force a market. */
function forcedMarket(opts: ParseOptions): Market | null {
  if (opts.exchange == null) return null
  const market = normalizeExchange(opts.exchange)
  if (!market) throw new Error(`Unsupported exchange "${opts.exchange}" (expected ASX or US)`)
  return market
}

const accountLabel = (opts: ParseOptions): string | null => opts.account?.trim() || null

/** Rows that were left out on purpose, and why. */
interface Skipped {
  dividends: number
  zeroQuantity: number
  nonStock: number
  cancelled: number
  other: Map<string, number>
}
const newSkipped = (): Skipped => ({ dividends: 0, zeroQuantity: 0, nonStock: 0, cancelled: 0, other: new Map() })

function skipWarnings(s: Skipped): string[] {
  const out: string[] = []
  if (s.dividends) out.push(`Skipped ${plural(s.dividends, 'dividend row')} (dividends come from price data)`)
  if (s.other.size) {
    const total = [...s.other.values()].reduce((a, b) => a + b, 0)
    const detail = [...s.other].map(([type, n]) => `${type} ×${n}`).join(', ')
    out.push(`Skipped ${plural(total, 'other row')} (${detail})`)
  }
  if (s.zeroQuantity) out.push(`Skipped ${plural(s.zeroQuantity, 'row')} with zero quantity`)
  if (s.nonStock) out.push(`Skipped ${plural(s.nonStock, 'non-stock row')} (FX and other asset classes are not imported)`)
  if (s.cancelled) {
    out.push(
      s.cancelled === 1
        ? '1 cancelled trade (Ca.) was imported as an offsetting trade'
        : `${s.cancelled} cancelled trades (Ca.) were imported as offsetting trades`,
    )
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Format detection
// ---------------------------------------------------------------------------------------------

interface Detected {
  format: CsvFormat
  /** Index of the header row. */
  headerAt: number
}

function detect(rows: Row[]): Detected | null {
  // Superhero puts a few lines of account details above the table, so look for the header anywhere.
  const superhero = rows.findIndex((r) => key(r[0] ?? '') === 'transactiondate')
  if (superhero >= 0) return { format: 'superhero', headerAt: superhero }

  const headerAt = rows.findIndex((r) => !isBlank(r))
  if (headerAt < 0) return null
  const names = new Set(rows[headerAt].map(key))
  if (names.has('symbol') && names.has('buysell') && names.has('tradeprice')) return { format: 'ib', headerAt }
  const hasTicker = names.has('ticker') || names.has('symbol')
  if (names.has('date') && hasTicker && (names.has('action') || names.has('side'))) return { format: 'manual', headerAt }
  return null
}

/** Which broker format is this? null when it is none of them (or not CSV at all). */
export function detectFormat(text: string): CsvFormat | null {
  try {
    return detect(parseCsv(text))?.format ?? null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------
// Superhero
// ---------------------------------------------------------------------------------------------

function parseSuperhero(rows: Row[], headerAt: number, opts: ParseOptions): Parsed {
  const col = columns(rows[headerAt])
  const c = {
    date: col('transactiondate'),
    code: col('securitycode'),
    type: col('transactiontype'),
    quantity: col('quantity'),
    price: col('averageprice'),
    brokerage: col('brokerage'),
    tax: col('tax'),
  }
  requireColumns('superhero', {
    'Transaction Date': c.date,
    'Security Code': c.code,
    'Transaction Type': c.type,
    Quantity: c.quantity,
    'Average Price': c.price,
  })

  const forced = forcedMarket(opts)
  const account = accountLabel(opts) ?? 'Superhero'
  const skipped = newSkipped()
  const drafts: Omit<NewTrade, 'exchange' | 'currency'>[] = []
  let sawTax = false
  let sawFraction = false

  for (let r = headerAt + 1; r < rows.length; r++) {
    const row = rows[r]
    if (isBlank(row)) continue
    const dateText = cell(row, c.date)
    if (dateText.toLowerCase() === 'total') continue // summary line at the bottom

    // US statements carry withholding tax (mostly on dividends); ASX ones do not.
    if (parseNumber(cell(row, c.tax)) > 0) sawTax = true

    const type = cell(row, c.type)
    const kind = type.toLowerCase()
    if (kind !== 'buy' && kind !== 'sell') {
      if (kind.includes('dividend')) skipped.dividends++
      else bump(skipped.other, type || 'untyped')
      continue
    }

    const at = r + 1
    const date = parseDate(dateText)
    if (!date) throw rowError('superhero', at, `invalid date "${dateText}" (expected dd/mm/yyyy)`)
    const ticker = cell(row, c.code).toUpperCase()
    if (!ticker) throw rowError('superhero', at, 'missing Security Code')
    const quantity = Math.abs(numberCell('superhero', at, 'quantity', cell(row, c.quantity)))
    if (quantity === 0) {
      skipped.zeroQuantity++
      continue
    }
    const price = numberCell('superhero', at, 'average price', cell(row, c.price))
    if (price < 0) throw rowError('superhero', at, `negative price "${cell(row, c.price)}"`)
    if (isFractional(quantity)) sawFraction = true // US trades are fractional, ASX ones are whole shares

    drafts.push({
      date,
      ticker,
      side: kind === 'buy' ? 'BUY' : 'SELL',
      quantity,
      price,
      fees: feeCell('superhero', at, cell(row, c.brokerage)),
      account,
      source: 'csv',
      external_id: null,
    })
  }

  const market: Market = forced ?? (sawTax || sawFraction ? 'US' : 'ASX')
  const warnings: string[] = []
  if (!forced) warnings.push(`Detected ${market} market (Superhero)`)
  warnings.push(...skipWarnings(skipped))
  const currency = currencyFor(market)
  return { trades: drafts.map((d) => ({ ...d, exchange: market, currency })), warnings }
}

// ---------------------------------------------------------------------------------------------
// Interactive Brokers
// ---------------------------------------------------------------------------------------------

function parseIb(rows: Row[], headerAt: number, opts: ParseOptions): Parsed {
  const col = columns(rows[headerAt])
  const c = {
    symbol: col('symbol'),
    side: col('buysell'),
    date: col('tradedate', 'datetime'),
    quantity: col('quantity'),
    price: col('tradeprice'),
    fee: col('ibcommission'),
    currency: col('currencyprimary', 'currency'),
    id: col('tradeid'),
    assetClass: col('assetclass', 'assetcategory'),
  }
  requireColumns('ib', {
    Symbol: c.symbol,
    'Buy/Sell': c.side,
    TradeDate: c.date,
    Quantity: c.quantity,
    TradePrice: c.price,
  })

  const forced = forcedMarket(opts)
  const account = accountLabel(opts) ?? 'IBKR'
  const skipped = newSkipped()
  const trades: NewTrade[] = []

  for (let r = headerAt + 1; r < rows.length; r++) {
    const row = rows[r]
    if (isBlank(row)) continue
    const at = r + 1

    // FX rows are named like "AUD.USD". When the export says what each row is, believe it.
    const symbol = cell(row, c.symbol).toUpperCase()
    const isStock = c.assetClass >= 0 ? cell(row, c.assetClass).toUpperCase() === 'STK' : !symbol.includes('.')
    if (symbol === '' || !isStock) {
      skipped.nonStock++
      continue
    }

    const sideText = cell(row, c.side)
    const word = sideText.split(/[\s(]+/)[0].toUpperCase() // "BUY (Ca.)" -> "BUY"
    let side: Side
    if (word === 'BUY' || word === 'BOT') side = 'BUY'
    else if (word === 'SELL' || word === 'SLD') side = 'SELL'
    else throw rowError('ib', at, `unknown Buy/Sell value "${sideText}"`)

    const dateText = cell(row, c.date)
    const date = parseDate(dateText)
    if (!date) throw rowError('ib', at, `invalid trade date "${dateText}" (expected yyyymmdd)`)

    const signedQuantity = numberCell('ib', at, 'quantity', cell(row, c.quantity))
    const quantity = Math.abs(signedQuantity)
    if (quantity === 0) {
      skipped.zeroQuantity++
      continue
    }
    if (/\(\s*ca\.?\s*\)/i.test(sideText)) {
      // "(Ca.)" marks the cancellation of an earlier trade, reported with the opposite quantity sign.
      // Importing it as the offsetting trade keeps positions right whether or not the original is in the file.
      side = signedQuantity < 0 ? 'SELL' : 'BUY'
      skipped.cancelled++
    }

    const price = numberCell('ib', at, 'trade price', cell(row, c.price))
    if (price < 0) throw rowError('ib', at, `negative price "${cell(row, c.price)}"`)
    const currency = cell(row, c.currency).toUpperCase() || 'USD'
    const tradeId = cell(row, c.id)

    trades.push({
      date,
      ticker: symbol,
      exchange: forced ?? (currency === 'AUD' ? 'ASX' : 'US'),
      currency,
      side,
      quantity,
      price,
      fees: feeCell('ib', at, cell(row, c.fee)),
      account,
      source: 'csv',
      external_id: tradeId ? `ibkr:${tradeId}` : null,
    })
  }

  const warnings: string[] = []
  if (c.fee < 0) warnings.push('No IBCommission column found, fees set to 0')
  warnings.push(...skipWarnings(skipped))
  return { trades, warnings }
}

// ---------------------------------------------------------------------------------------------
// Manual
// ---------------------------------------------------------------------------------------------

const BUY_WORDS = new Set(['BUY', 'B', 'BOUGHT', 'BOT'])
const SELL_WORDS = new Set(['SELL', 'S', 'SOLD', 'SLD'])

function parseManual(rows: Row[], headerAt: number, opts: ParseOptions): Parsed {
  const col = columns(rows[headerAt])
  const c = {
    date: col('date'),
    ticker: col('ticker', 'symbol'),
    action: col('action', 'side'),
    quantity: col('quantity', 'qty', 'shares'),
    price: col('price'),
    fees: col('fees', 'fee', 'commission', 'brokerage'),
    exchange: col('exchange', 'market'),
    currency: col('currency'),
    account: col('account', 'broker'),
  }
  requireColumns('manual', {
    date: c.date,
    ticker: c.ticker,
    action: c.action,
    quantity: c.quantity,
    price: c.price,
  })

  // A row's own exchange wins; `opts.exchange` fills in where the file is silent.
  const forced = forcedMarket(opts)
  if (c.exchange < 0 && !forced) {
    throw new Error('Manual CSV is missing a required column: exchange (or choose a market when importing)')
  }
  const fallbackAccount = accountLabel(opts)
  const skipped = newSkipped()
  const trades: NewTrade[] = []

  for (let r = headerAt + 1; r < rows.length; r++) {
    const row = rows[r]
    if (isBlank(row)) continue
    const at = r + 1

    const actionText = cell(row, c.action)
    const action = actionText.toUpperCase()
    let side: Side
    if (BUY_WORDS.has(action)) side = 'BUY'
    else if (SELL_WORDS.has(action)) side = 'SELL'
    else if (action.startsWith('DIV')) {
      skipped.dividends++
      continue
    } else throw rowError('manual', at, `unknown action "${actionText}" (expected BUY or SELL)`)

    const dateText = cell(row, c.date)
    const date = parseDate(dateText)
    if (!date) throw rowError('manual', at, `invalid date "${dateText}" (expected yyyy-mm-dd)`)
    const ticker = cell(row, c.ticker).toUpperCase()
    if (!ticker) throw rowError('manual', at, 'missing ticker')
    const quantity = Math.abs(numberCell('manual', at, 'quantity', cell(row, c.quantity)))
    if (quantity === 0) {
      skipped.zeroQuantity++
      continue
    }
    const price = numberCell('manual', at, 'price', cell(row, c.price))
    if (price < 0) throw rowError('manual', at, `negative price "${cell(row, c.price)}"`)

    const exchangeText = cell(row, c.exchange)
    let exchange: Market
    if (exchangeText) {
      const parsed = normalizeExchange(exchangeText)
      if (!parsed) throw rowError('manual', at, `unknown exchange "${exchangeText}" (expected ASX or US)`)
      exchange = parsed
    } else if (forced) {
      exchange = forced
    } else {
      throw rowError('manual', at, 'missing exchange')
    }
    const currencyText = cell(row, c.currency).toUpperCase()
    if (currencyText && !/^[A-Z]{3}$/.test(currencyText)) {
      throw rowError('manual', at, `invalid currency "${currencyText}" (expected a code like USD)`)
    }

    trades.push({
      date,
      ticker,
      exchange,
      currency: currencyText || currencyFor(exchange),
      side,
      quantity,
      price,
      fees: feeCell('manual', at, cell(row, c.fees)),
      account: cell(row, c.account) || fallbackAccount,
      source: 'csv',
      external_id: null,
    })
  }

  return { trades, warnings: skipWarnings(skipped) }
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * Parse a Superhero, Interactive Brokers or manual trades CSV into trades (buys and sells only,
 * oldest first). Throws an Error with a readable message if the file is not recognised or a trade
 * row is malformed (the message names the row).
 */
export function parseTradesCsv(text: string, opts: ParseOptions = {}): ParseResult {
  const rows = parseCsv(text)
  if (rows.every(isBlank)) throw new Error('The CSV file is empty')
  const found = detect(rows)
  if (!found) throw new Error(UNRECOGNISED)

  const parse = found.format === 'superhero' ? parseSuperhero : found.format === 'ib' ? parseIb : parseManual
  const { trades, warnings } = parse(rows, found.headerAt, opts)
  trades.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)) // stable: same-day trades keep file order
  if (trades.length === 0) warnings.push('No buy or sell rows found in this file')
  return { format: found.format, trades, warnings }
}

/** Trades as a manual-format CSV that `parseTradesCsv` reads back. */
export function tradesToCsv(
  trades: Array<Pick<Trade, 'date' | 'ticker' | 'side' | 'quantity' | 'price' | 'fees' | 'exchange' | 'currency' | 'account'>>,
): string {
  return toCsv([
    ['date', 'ticker', 'action', 'quantity', 'price', 'fees', 'exchange', 'currency', 'account'],
    ...trades.map((t) => [t.date, t.ticker, t.side, t.quantity, t.price, t.fees, t.exchange, t.currency, t.account]),
  ])
}
