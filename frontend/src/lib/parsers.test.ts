import { describe, expect, it } from 'vitest'
import { csvField, parseCsv, parseNumber, toCsv } from './csv'
import { detectFormat, parseTradesCsv, tradesToCsv } from './parsers'
import type { NewTrade } from './types'

// ---------------------------------------------------------------------------------------------
// Synthetic fixtures. The layouts mirror the real exports (Superhero's preamble and all-quoted
// table, IBKR's quoted Flex Query columns); every name, ticker and amount is made up.
// ---------------------------------------------------------------------------------------------

/** Quote every cell, the way both brokers do. */
const q = (cells: string[]) => cells.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')
const text = (...lines: string[]) => lines.join('\n') + '\n'

const SH_PREAMBLE = [
  'Entity Name,Example Pty Ltd',
  'Account Name,Example Account',
  'Account Number,A0000000',
  'Report Start Date,01/01/2025',
  'Report End Date,31/12/2025',
  'Report Creation Date,05/01/2026 10:00:00',
  '',
  '',
  '0',
]
const SH_COLUMNS = [
  'Transaction Date',
  'Settlement Date',
  'Security',
  'Security Code',
  'Transaction Type',
  'Quantity ',
  'Average Price ',
  'Net Amount ',
  'Brokerage ',
  'GST ',
  'Tax ',
]
const SH_HEADER = q(SH_COLUMNS) // note the trailing spaces inside some names, as in the real export

function shRow(
  date: string,
  code: string,
  type: string,
  qty: string,
  price: string,
  net: string,
  brokerage = '$5.00',
  tax = '$0.00',
): string {
  const settles = type === 'Buy' || type === 'Sell' || type === 'BUY'
  return q([date, settles ? date : '', `${code.trim()} Example Co`, code, type, qty, price, net, brokerage, '$0.00', tax])
}
const SH_TOTAL = q(['TOTAL', '', '', '', '', '', '', '-$1,000.00', '$20.00', '$0.00', '$0.00'])
const superhero = (...rows: string[]) => text(...SH_PREAMBLE, SH_HEADER, ...rows)

/** Whole shares, no tax: looks like an ASX statement. Out of date order, with a same-day pair. */
const SH_ASX = superhero(
  shRow('20/05/2025', 'AAA', 'Sell', '10', '$22.0000', '$215.00'),
  shRow('10/02/2025', 'AAA', 'Buy', '10', '$20.5000', '-$210.00'),
  shRow('11/03/2025', 'BBB', 'Buy', '150', '$12.0000', '-$1,805.00'),
  shRow('11/03/2025', 'CCC', 'BUY', '1,000', '$1.2000', '-$1,205.00'),
  shRow('15/04/2025', 'AAA', 'Dividend Received', '', '', '$3.50', '$0.00'),
  shRow('16/04/2025', 'BBB', 'Dividend Received', '', '', '$7.00', '$0.00'),
  shRow('01/06/2025', 'AAA', 'Entitlements', '', '', '$0.00', '$0.00'),
  SH_TOTAL,
)

/** Fractional shares, and withholding tax on the dividend: looks like a US statement. */
const SH_US = superhero(
  shRow('06/03/2025', 'DDD', 'Buy', '2.5', '$100.0000', '-$251.00', '$1.00'),
  shRow('14/03/2025', 'DDD', 'Dividend Received', '', '$0.5000', '$1.20', '$0.00', '$0.30'),
  shRow('02/04/2025', 'EEE', 'Buy', '0.12345', '$250.5000', '-$31.93', '$1.00'),
  shRow('03/04/2025', 'DDD', 'Security Change', '2.5', '', '$0.00', '$0.00'),
  q(['TOTAL', '', '', '', '', '', '', '-$281.93', '$2.00', '$0.00', '$0.30']),
)

const IB_COLUMNS = [
  'Symbol',
  'Buy/Sell',
  'CurrencyPrimary',
  'Description',
  'TradeDate',
  'Quantity',
  'TradePrice',
  'TradeMoney',
  'IBCommission',
  'IBCommissionCurrency',
  'FifoPnlRealized',
  'MtmPnl',
  'OrderTime',
]
const IB_HEADER = q(IB_COLUMNS)
const ibRow = (
  symbol: string,
  side: string,
  currency: string,
  description: string,
  date: string,
  qty: string,
  price: string,
  money: string,
  commission: string,
) => q([symbol, side, currency, description, date, qty, price, money, commission, currency, '0', '0', ''])

/** Trade confirmation without TradeID / AssetClass, FX conversion row included. */
const IB_BASIC = text(
  IB_HEADER,
  ibRow('TSTA', 'BUY', 'USD', 'TEST A INC', '20250115', '10', '50.25', '502.5', '-1'),
  ibRow('TSTB', 'SELL', 'USD', 'TEST B, CL A "NEW"', '20250220', '-5', '80', '-400', '-1.05'),
  ibRow('AUD.USD', 'SELL', 'USD', 'AUD.USD', '20250115', '-1000.5', '0.62', '-620.31', '0'),
  ibRow('TSTC', 'BUY', 'AUD', 'TEST C LTD', '20250301', '200', '3.1', '620', '-1.5'),
)

/** A Flex Query that also has TradeID, AssetClass and ListingExchange. */
const IB_RICH_HEADER = q([
  'Symbol',
  'Buy/Sell',
  'AssetClass',
  'CurrencyPrimary',
  'ListingExchange',
  'TradeID',
  'TradeDate',
  'Quantity',
  'TradePrice',
  'IBCommission',
])
const IB_RICH = text(
  IB_RICH_HEADER,
  q(['tsta ', 'BUY', 'STK', 'USD', 'NASDAQ', '1001', '20250115', '10', '50.25', '-1']),
  q(['EUR.USD', 'BUY', 'CASH', 'USD', '', '1002', '20250115', '1000', '1.08', '-2']),
  q(['TSTA  250117C00050000', 'BUY', 'OPT', 'USD', '', '1003', '20250115', '1', '2.5', '-0.65']),
  q(['BRK.B', 'BUY', 'STK', 'USD', 'NYSE', '1004', '20250116', '1', '400', '-1']),
  q(['TSTB', 'SELL', 'STK', 'USD', 'NYSE', '', '20250117', '-3', '81.5', '-1']),
)

const MANUAL_HEADER = 'date,ticker,action,quantity,price,fees,exchange,currency,account'
const MANUAL = text(
  MANUAL_HEADER,
  '2025-01-10,ccc,BUY,5,100,1.5,US,USD,Main',
  '10/02/2025,ddd,sell,100,3.25,,ASX,,',
  '2025-03-01,EEE,Buy,1.5,10,,us,,"Joint, ""Family"""',
  '2025-03-05,EEE,DIV,,,,US,,',
)

const trade = (o: Partial<NewTrade> & Pick<NewTrade, 'date' | 'ticker' | 'side' | 'quantity' | 'price'>): NewTrade => ({
  exchange: 'US',
  currency: 'USD',
  fees: 0,
  account: null,
  source: 'csv',
  external_id: null,
  ...o,
})

/** Every trade any parser returns must satisfy these. */
function expectCleanTrades(trades: NewTrade[]) {
  for (const t of trades) {
    expect(t.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(t.ticker).toBe(t.ticker.trim().toUpperCase())
    expect(t.ticker).not.toBe('')
    expect(['ASX', 'US']).toContain(t.exchange)
    expect(t.currency).toMatch(/^[A-Z]{3}$/)
    expect(['BUY', 'SELL']).toContain(t.side)
    expect(t.quantity).toBeGreaterThan(0)
    expect(t.price).toBeGreaterThanOrEqual(0)
    expect(t.fees).toBeGreaterThanOrEqual(0)
    expect(t.source).toBe('csv')
  }
  const dates = trades.map((t) => t.date)
  expect(dates).toEqual([...dates].sort())
}

const asCrlf = (s: string) => s.replace(/\n/g, '\r\n')
const withBom = (s: string) => '\uFEFF' + s

// ---------------------------------------------------------------------------------------------
// csv.ts
// ---------------------------------------------------------------------------------------------

describe('parseCsv', () => {
  it('splits plain rows', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ])
  })

  it('keeps commas, doubled quotes and line breaks inside quoted fields', () => {
    expect(parseCsv('"a,b","say ""hi""","line1\nline2"\n')).toEqual([['a,b', 'say "hi"', 'line1\nline2']])
    expect(parseCsv('"a\r\nb",c')).toEqual([['a\r\nb', 'c']])
    expect(parseCsv('"",""\n')).toEqual([['', '']])
  })

  it('accepts CRLF, LF and lone CR line endings', () => {
    const expected = [
      ['a', 'b'],
      ['1', '2'],
    ]
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual(expected)
    expect(parseCsv('a,b\n1,2\n')).toEqual(expected)
    expect(parseCsv('a,b\r1,2\r')).toEqual(expected)
  })

  it('drops a UTF-8 BOM', () => {
    expect(parseCsv('\uFEFF"Symbol","Buy/Sell"\n')).toEqual([['Symbol', 'Buy/Sell']])
  })

  it('drops trailing blank lines but keeps blank lines in the middle', () => {
    expect(parseCsv('a,b\n\nc,d\n\n\n')).toEqual([['a', 'b'], [''], ['c', 'd']])
    expect(parseCsv('a,b\n  \n')).toEqual([['a', 'b']])
    expect(parseCsv('\n\n')).toEqual([])
    expect(parseCsv('')).toEqual([])
  })

  it('handles a missing final newline and empty fields', () => {
    expect(parseCsv('a,b\n1,')).toEqual([
      ['a', 'b'],
      ['1', ''],
    ])
    expect(parseCsv(',')).toEqual([['', '']])
  })

  it('treats a quote in the middle of an unquoted field literally', () => {
    expect(parseCsv('5" pipe,x')).toEqual([['5" pipe', 'x']])
  })

  it('throws on a quoted field that never closes', () => {
    expect(() => parseCsv('a,"b\nc')).toThrow(/line 1.*never closed/)
  })

  it('reads back what toCsv writes', () => {
    const rows = [
      ['plain', 'with,comma', 'with "quote"', 'two\nlines', ' padded '],
      ['', '1.5', '', 'x', ''],
    ]
    expect(parseCsv(toCsv(rows))).toEqual(rows)
  })
})

describe('parseNumber', () => {
  it.each<[string, number]>([
    ['-$1,602.00', -1602],
    ['$0.00', 0],
    ['$1,234.50', 1234.5],
    ['$-5.25', -5.25],
    ['-5', -5],
    ['+3', 3],
    [' 12 ', 12],
    ['1 234.5', 1234.5],
    ['(1,234.50)', -1234.5],
    ['\u22127', -7],
    ['1e3', 1000],
    ['.5', 0.5],
    ['5.', 5],
    ['2.5', 2.5],
  ])('parses %j as %d', (input, expected) => {
    expect(parseNumber(input)).toBe(expected)
  })

  it.each(['', '   ', '$', '-', 'abc', '1.2.3', '--5', '$$5', '12abc', 'N/A'])('returns NaN for %j', (input) => {
    expect(parseNumber(input)).toBeNaN()
  })

  it('never returns negative zero', () => {
    expect(Object.is(parseNumber('-$0.00'), 0)).toBe(true)
    expect(Object.is(parseNumber('-0'), 0)).toBe(true)
  })
})

describe('csvField / toCsv', () => {
  it('quotes only when needed', () => {
    expect(csvField('plain')).toBe('plain')
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('say "x"')).toBe('"say ""x"""')
    expect(csvField('a\nb')).toBe('"a\nb"')
    expect(csvField(' pad ')).toBe('" pad "')
    expect(csvField(null)).toBe('')
    expect(csvField(undefined)).toBe('')
    expect(csvField(1.5)).toBe('1.5')
  })

  it('writes one newline-terminated line per row', () => {
    expect(
      toCsv([
        ['a', 'b'],
        [1, null],
      ]),
    ).toBe('a,b\n1,\n')
    expect(toCsv([])).toBe('')
  })
})

// ---------------------------------------------------------------------------------------------
// Format detection
// ---------------------------------------------------------------------------------------------

describe('detectFormat', () => {
  it('recognises each format', () => {
    expect(detectFormat(SH_ASX)).toBe('superhero')
    expect(detectFormat(SH_US)).toBe('superhero')
    expect(detectFormat(IB_BASIC)).toBe('ib')
    expect(detectFormat(IB_RICH)).toBe('ib')
    expect(detectFormat(MANUAL)).toBe('manual')
  })

  it('is not thrown off by BOMs, CRLF or sloppy preambles', () => {
    for (const [source, format] of [
      [SH_ASX, 'superhero'],
      [IB_BASIC, 'ib'],
      [MANUAL, 'manual'],
    ] as const) {
      expect(detectFormat(withBom(source))).toBe(format)
      expect(detectFormat(asCrlf(source))).toBe(format)
      expect(detectFormat(withBom(asCrlf(source)))).toBe(format)
    }
    expect(detectFormat(SH_ASX.replace('\n\n\n0\n', '\n,,\n,,\n0\n'))).toBe('superhero')
  })

  it('finds the Superhero header wherever it is, whatever the quoting', () => {
    expect(detectFormat('Some title\n\nTransaction Date,Security Code\n')).toBe('superhero')
    expect(detectFormat('"transaction date","x"\n')).toBe('superhero')
  })

  it('returns null for anything else', () => {
    expect(detectFormat('')).toBeNull()
    expect(detectFormat('\n\n')).toBeNull()
    expect(detectFormat('foo,bar\n1,2\n')).toBeNull()
    expect(detectFormat('Symbol,Price\nAAA,1\n')).toBeNull()
    expect(detectFormat('Symbol,Buy/Sell,Quantity\nAAA,BUY,1\n')).toBeNull() // no TradePrice
    expect(detectFormat('date,ticker,quantity,price\n2025-01-01,AAA,1,1\n')).toBeNull() // no action/side
    expect(detectFormat('{"not":"csv"}')).toBeNull()
    expect(detectFormat('"never closed')).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------
// Superhero
// ---------------------------------------------------------------------------------------------

describe('Superhero statements', () => {
  it('parses an ASX-looking statement: quoted money, skipped rows, stable date sort', () => {
    const result = parseTradesCsv(SH_ASX)
    expect(result.format).toBe('superhero')
    const asx = { exchange: 'ASX', currency: 'AUD', account: 'Superhero', fees: 5 }
    expect(result.trades).toEqual([
      trade({ ...asx, date: '2025-02-10', ticker: 'AAA', side: 'BUY', quantity: 10, price: 20.5 }),
      // same day: file order is kept, and "1,000" / "BUY" are read fine
      trade({ ...asx, date: '2025-03-11', ticker: 'BBB', side: 'BUY', quantity: 150, price: 12 }),
      trade({ ...asx, date: '2025-03-11', ticker: 'CCC', side: 'BUY', quantity: 1000, price: 1.2 }),
      trade({ ...asx, date: '2025-05-20', ticker: 'AAA', side: 'SELL', quantity: 10, price: 22 }),
    ])
    expect(result.warnings).toEqual([
      'Detected ASX market (Superhero)',
      'Skipped 2 dividend rows (dividends come from price data)',
      'Skipped 1 other row (Entitlements ×1)',
    ])
  })

  it('parses a US-looking statement with fractional shares', () => {
    const result = parseTradesCsv(SH_US)
    const us = { exchange: 'US', currency: 'USD', account: 'Superhero', fees: 1 }
    expect(result.trades).toEqual([
      trade({ ...us, date: '2025-03-06', ticker: 'DDD', side: 'BUY', quantity: 2.5, price: 100 }),
      trade({ ...us, date: '2025-04-02', ticker: 'EEE', side: 'BUY', quantity: 0.12345, price: 250.5 }),
    ])
    expect(result.warnings).toEqual([
      'Detected US market (Superhero)',
      'Skipped 1 dividend row (dividends come from price data)',
      'Skipped 1 other row (Security Change ×1)',
    ])
  })

  it('detects the US market from fractional quantities alone', () => {
    const csv = superhero(shRow('06/03/2025', 'FFF', 'Buy', '4.5', '$50.0000', '-$226.00', '$1.00'), SH_TOTAL)
    const { trades, warnings } = parseTradesCsv(csv)
    expect(trades.map((t) => [t.exchange, t.currency])).toEqual([['US', 'USD']])
    expect(warnings).toContain('Detected US market (Superhero)')
  })

  it('detects the US market from withholding tax alone', () => {
    const csv = superhero(
      shRow('06/03/2025', 'FFF', 'Buy', '4', '$50.0000', '-$201.00', '$1.00'),
      shRow('20/03/2025', 'FFF', 'Dividend Received', '', '', '$0.70', '$0.00', '$0.30'),
      SH_TOTAL,
    )
    const { trades } = parseTradesCsv(csv)
    expect(trades.map((t) => [t.exchange, t.currency])).toEqual([['US', 'USD']])
  })

  it('falls back to ASX when there is neither fractional shares nor tax', () => {
    const csv = superhero(shRow('06/03/2025', 'FFF', 'Buy', '4', '$50.0000', '-$201.00', '$1.00'), SH_TOTAL)
    const { trades } = parseTradesCsv(csv)
    expect(trades.map((t) => [t.exchange, t.currency])).toEqual([['ASX', 'AUD']])
  })

  it('lets opts.exchange override the detection both ways, without a "Detected" note', () => {
    const asAsx = parseTradesCsv(SH_US, { exchange: 'ASX' })
    expect(asAsx.trades.map((t) => [t.exchange, t.currency])).toEqual([
      ['ASX', 'AUD'],
      ['ASX', 'AUD'],
    ])
    expect(asAsx.warnings.some((w) => w.startsWith('Detected'))).toBe(false)

    const asUs = parseTradesCsv(SH_ASX, { exchange: 'US' })
    expect(new Set(asUs.trades.map((t) => `${t.exchange}/${t.currency}`))).toEqual(new Set(['US/USD']))
    expect(asUs.warnings.some((w) => w.startsWith('Detected'))).toBe(false)
    expect(asUs.warnings).toContain('Skipped 2 dividend rows (dividends come from price data)')
  })

  it('rejects an exchange it does not know', () => {
    expect(() => parseTradesCsv(SH_ASX, { exchange: 'LSE' as 'US' })).toThrow(/Unsupported exchange "LSE"/)
  })

  it('labels the account: opts.account, else "Superhero"', () => {
    expect(new Set(parseTradesCsv(SH_ASX).trades.map((t) => t.account))).toEqual(new Set(['Superhero']))
    expect(new Set(parseTradesCsv(SH_ASX, { account: 'Retirement' }).trades.map((t) => t.account))).toEqual(
      new Set(['Retirement']),
    )
    expect(new Set(parseTradesCsv(SH_ASX, { account: null }).trades.map((t) => t.account))).toEqual(
      new Set(['Superhero']),
    )
    expect(new Set(parseTradesCsv(SH_ASX, { account: '  ' }).trades.map((t) => t.account))).toEqual(
      new Set(['Superhero']),
    )
  })

  it('gives the same result with CRLF line endings and a BOM', () => {
    const plain = parseTradesCsv(SH_ASX)
    expect(parseTradesCsv(asCrlf(SH_ASX))).toEqual(plain)
    expect(parseTradesCsv(withBom(SH_ASX))).toEqual(plain)
    expect(parseTradesCsv(withBom(asCrlf(SH_ASX)))).toEqual(plain)
  })

  it('does not need a final newline and ignores extra trailing blank lines', () => {
    const plain = parseTradesCsv(SH_ASX)
    expect(parseTradesCsv(SH_ASX.trimEnd())).toEqual(plain)
    expect(parseTradesCsv(SH_ASX + '\n\n\n')).toEqual(plain)
  })

  it('normalises tickers, quantities and money', () => {
    const csv = superhero(
      shRow('10/02/2025', ' abc ', 'Buy', '3', '$1,234.5000', '-$3,708.50', '$7.50'),
      shRow('11/02/2025', 'abc', 'sell', '-3', '$1,300.0000', '$3,892.50', '$7.50'),
    )
    expect(parseTradesCsv(csv).trades).toEqual([
      trade({ date: '2025-02-10', ticker: 'ABC', side: 'BUY', quantity: 3, price: 1234.5, fees: 7.5, exchange: 'ASX', currency: 'AUD', account: 'Superhero' }),
      trade({ date: '2025-02-11', ticker: 'ABC', side: 'SELL', quantity: 3, price: 1300, fees: 7.5, exchange: 'ASX', currency: 'AUD', account: 'Superhero' }),
    ])
  })

  it('treats a missing brokerage as no fees and skips zero-quantity rows', () => {
    const csv = superhero(
      shRow('10/02/2025', 'AAA', 'Buy', '3', '$10.0000', '-$30.00', ''),
      shRow('11/02/2025', 'AAA', 'Buy', '0', '$10.0000', '$0.00', '$0.00'),
    )
    const { trades, warnings } = parseTradesCsv(csv)
    expect(trades).toHaveLength(1)
    expect(trades[0].fees).toBe(0)
    expect(warnings).toContain('Skipped 1 row with zero quantity')
  })

  it('returns no trades, with a note, when the file only has dividends', () => {
    const csv = superhero(shRow('15/04/2025', 'AAA', 'Dividend Received', '', '', '$3.50', '$0.00'), SH_TOTAL)
    const { trades, warnings } = parseTradesCsv(csv)
    expect(trades).toEqual([])
    expect(warnings).toContain('No buy or sell rows found in this file')
  })

  it('names the row when a trade is malformed', () => {
    const bad = (row: string) => superhero(row)
    expect(() => parseTradesCsv(bad(shRow('31/02/2025', 'AAA', 'Buy', '1', '$1.00', '-$6.00')))).toThrow(
      /Superhero CSV, row 11: invalid date "31\/02\/2025"/,
    )
    expect(() => parseTradesCsv(bad(shRow('10/02/2025', 'AAA', 'Buy', 'lots', '$1.00', '-$6.00')))).toThrow(
      /row 11: invalid quantity "lots"/,
    )
    expect(() => parseTradesCsv(bad(shRow('10/02/2025', 'AAA', 'Buy', '1', '', '-$6.00')))).toThrow(
      /row 11: missing average price/,
    )
    expect(() => parseTradesCsv(bad(shRow('10/02/2025', '', 'Buy', '1', '$1.00', '-$6.00')))).toThrow(
      /row 11: missing Security Code/,
    )
  })

  it('reports missing columns', () => {
    const noCode = text(q(SH_COLUMNS.filter((c) => c !== 'Security Code')), q(['10/02/2025']))
    expect(() => parseTradesCsv(noCode)).toThrow(/Superhero CSV is missing a required column: Security Code/)
  })
})

// ---------------------------------------------------------------------------------------------
// Interactive Brokers
// ---------------------------------------------------------------------------------------------

describe('Interactive Brokers trade exports', () => {
  it('parses the confirmation layout, skipping the FX row', () => {
    const result = parseTradesCsv(IB_BASIC)
    expect(result.format).toBe('ib')
    expect(result.trades).toEqual([
      trade({ date: '2025-01-15', ticker: 'TSTA', side: 'BUY', quantity: 10, price: 50.25, fees: 1, account: 'IBKR' }),
      trade({ date: '2025-02-20', ticker: 'TSTB', side: 'SELL', quantity: 5, price: 80, fees: 1.05, account: 'IBKR' }),
      // CurrencyPrimary AUD puts the trade on the ASX
      trade({ date: '2025-03-01', ticker: 'TSTC', side: 'BUY', quantity: 200, price: 3.1, fees: 1.5, account: 'IBKR', exchange: 'ASX', currency: 'AUD' }),
    ])
    expect(result.warnings).toEqual(['Skipped 1 non-stock row (FX and other asset classes are not imported)'])
  })

  it('uses TradeID for external_id and AssetClass to pick stocks', () => {
    const result = parseTradesCsv(IB_RICH)
    expect(result.trades).toEqual([
      trade({ date: '2025-01-15', ticker: 'TSTA', side: 'BUY', quantity: 10, price: 50.25, fees: 1, account: 'IBKR', external_id: 'ibkr:1001' }),
      // a dotted symbol is a real stock when the export says STK
      trade({ date: '2025-01-16', ticker: 'BRK.B', side: 'BUY', quantity: 1, price: 400, fees: 1, account: 'IBKR', external_id: 'ibkr:1004' }),
      // an empty TradeID gives no external_id
      trade({ date: '2025-01-17', ticker: 'TSTB', side: 'SELL', quantity: 3, price: 81.5, fees: 1, account: 'IBKR', external_id: null }),
    ])
    expect(result.warnings).toEqual(['Skipped 2 non-stock rows (FX and other asset classes are not imported)'])
  })

  it('has no external_id without a TradeID column', () => {
    expect(parseTradesCsv(IB_BASIC).trades.every((t) => t.external_id === null)).toBe(true)
  })

  it('applies opts.exchange and opts.account', () => {
    const result = parseTradesCsv(IB_BASIC, { exchange: 'ASX', account: 'IBKR Main' })
    expect(result.trades.map((t) => [t.exchange, t.currency, t.account])).toEqual([
      ['ASX', 'USD', 'IBKR Main'],
      ['ASX', 'USD', 'IBKR Main'],
      ['ASX', 'AUD', 'IBKR Main'],
    ])
    const forcedUs = parseTradesCsv(IB_BASIC, { exchange: 'US' })
    expect(forcedUs.trades.map((t) => [t.exchange, t.currency])).toEqual([
      ['US', 'USD'],
      ['US', 'USD'],
      ['US', 'AUD'],
    ])
  })

  it('gives the same result with CRLF line endings and a BOM', () => {
    const plain = parseTradesCsv(IB_RICH)
    expect(parseTradesCsv(asCrlf(IB_RICH))).toEqual(plain)
    expect(parseTradesCsv(withBom(asCrlf(IB_RICH)))).toEqual(plain)
    expect(parseTradesCsv(withBom(IB_BASIC))).toEqual(parseTradesCsv(IB_BASIC))
  })

  it('reads quoted descriptions with commas and quotes without losing columns', () => {
    // TSTB's description is `TEST B, CL A "NEW"`; the columns after it must still line up.
    const sell = parseTradesCsv(IB_BASIC).trades.find((t) => t.ticker === 'TSTB')
    expect(sell).toMatchObject({ date: '2025-02-20', quantity: 5, price: 80, fees: 1.05 })
  })

  it('takes the first word of Buy/Sell and imports cancellations as the offsetting trade', () => {
    const csv = text(
      IB_HEADER,
      ibRow('TSTA', 'BUY', 'USD', 'TEST A INC', '20250115', '10', '50', '500', '-1'),
      ibRow('TSTA', 'BUY (Ca.)', 'USD', 'TEST A INC', '20250116', '-10', '50', '-500', '1'),
      ibRow('TSTB', 'sell', 'USD', 'TEST B INC', '20250117', '-4', '20', '-80', '-1'),
      ibRow('TSTB', 'SELL (Ca.)', 'USD', 'TEST B INC', '20250118', '4', '20', '80', '1'),
    )
    const { trades, warnings } = parseTradesCsv(csv)
    expect(trades.map((t) => [t.date, t.ticker, t.side, t.quantity])).toEqual([
      ['2025-01-15', 'TSTA', 'BUY', 10],
      ['2025-01-16', 'TSTA', 'SELL', 10], // cancels the buy above
      ['2025-01-17', 'TSTB', 'SELL', 4],
      ['2025-01-18', 'TSTB', 'BUY', 4], // cancels the sell above
    ])
    expect(warnings).toEqual(['2 cancelled trades (Ca.) were imported as offsetting trades'])

    // an export that writes plain positive quantities still parses
    const positive = text(IB_HEADER, ibRow('TSTA', 'BUY (Ca.)', 'USD', 'TEST A INC', '20250115', '10', '50', '500', '-1'))
    expect(parseTradesCsv(positive).trades[0]).toMatchObject({ side: 'BUY', quantity: 10 })
    expect(parseTradesCsv(positive).warnings).toEqual(['1 cancelled trade (Ca.) was imported as an offsetting trade'])
  })

  it('accepts ISO trade dates and a missing commission column', () => {
    const csv = text(
      q(['Symbol', 'Buy/Sell', 'TradeDate', 'Quantity', 'TradePrice']),
      q(['TSTA', 'BUY', '2025-01-15', '10', '50']),
    )
    const { trades, warnings } = parseTradesCsv(csv)
    expect(trades).toEqual([trade({ date: '2025-01-15', ticker: 'TSTA', side: 'BUY', quantity: 10, price: 50, account: 'IBKR' })])
    expect(warnings).toEqual(['No IBCommission column found, fees set to 0'])
  })

  it('accepts BOT/SLD actions and a DateTime column when TradeDate is absent', () => {
    const csv = text(
      q(['Symbol', 'Buy/Sell', 'DateTime', 'Quantity', 'TradePrice', 'IBCommission']),
      q(['TSTA', 'BOT', '20250115;093000', '10', '50', '-1']),
      q(['TSTA', 'SLD', '2025-01-16, 14:05:00', '-10', '55', '-1']),
    )
    expect(parseTradesCsv(csv).trades.map((t) => [t.date, t.side, t.quantity])).toEqual([
      ['2025-01-15', 'BUY', 10],
      ['2025-01-16', 'SELL', 10],
    ])
  })

  it('names the row when a trade is malformed', () => {
    const bad = (...cells: Parameters<typeof ibRow>) => text(IB_HEADER, ibRow(...cells))
    expect(() => parseTradesCsv(bad('TSTA', 'BUY', 'USD', 'X', '2025-13-45', '1', '1', '1', '0'))).toThrow(
      /Interactive Brokers CSV, row 2: invalid trade date "2025-13-45"/,
    )
    expect(() => parseTradesCsv(bad('TSTA', 'HOLD', 'USD', 'X', '20250115', '1', '1', '1', '0'))).toThrow(
      /row 2: unknown Buy\/Sell value "HOLD"/,
    )
    expect(() => parseTradesCsv(bad('TSTA', 'BUY', 'USD', 'X', '20250115', 'abc', '1', '1', '0'))).toThrow(
      /row 2: invalid quantity "abc"/,
    )
    expect(() => parseTradesCsv(bad('TSTA', 'BUY', 'USD', 'X', '20250115', '1', '1', '1', 'free'))).toThrow(
      /row 2: invalid fees "free"/,
    )
  })

  it('reports missing columns', () => {
    const csv = text(q(['Symbol', 'Buy/Sell', 'TradePrice', 'TradeDate']), q(['TSTA', 'BUY', '1', '20250115']))
    expect(() => parseTradesCsv(csv)).toThrow(/Interactive Brokers CSV is missing a required column: Quantity/)
  })
})

// ---------------------------------------------------------------------------------------------
// Manual format
// ---------------------------------------------------------------------------------------------

describe('manual CSV', () => {
  it('parses both date styles, case-insensitive actions, per-row accounts and skips dividends', () => {
    const result = parseTradesCsv(MANUAL)
    expect(result.format).toBe('manual')
    expect(result.trades).toEqual([
      trade({ date: '2025-01-10', ticker: 'CCC', side: 'BUY', quantity: 5, price: 100, fees: 1.5, account: 'Main' }),
      trade({ date: '2025-02-10', ticker: 'DDD', side: 'SELL', quantity: 100, price: 3.25, exchange: 'ASX', currency: 'AUD' }),
      trade({ date: '2025-03-01', ticker: 'EEE', side: 'BUY', quantity: 1.5, price: 10, account: 'Joint, "Family"' }),
    ])
    expect(result.warnings).toEqual(['Skipped 1 dividend row (dividends come from price data)'])
  })

  it('falls back to opts.account only where the row has none', () => {
    const { trades } = parseTradesCsv(MANUAL, { account: 'Fallback' })
    expect(trades.map((t) => t.account)).toEqual(['Main', 'Fallback', 'Joint, "Family"'])
    expect(parseTradesCsv(MANUAL, { account: null }).trades.map((t) => t.account)).toEqual(['Main', null, 'Joint, "Family"'])
  })

  it('accepts side/symbol/qty header names and exchange aliases', () => {
    const csv = text('Date,Symbol,Side,Qty,Price,Exchange', '2025-01-10,zzz,buy,2,10,NASDAQ')
    expect(detectFormat(csv)).toBe('manual')
    expect(parseTradesCsv(csv).trades).toEqual([trade({ date: '2025-01-10', ticker: 'ZZZ', side: 'BUY', quantity: 2, price: 10 })])
  })

  it('keeps an explicit currency', () => {
    const csv = text(MANUAL_HEADER, '2025-01-10,AAA,BUY,1,10,0,US,AUD,')
    expect(parseTradesCsv(csv).trades[0]).toMatchObject({ exchange: 'US', currency: 'AUD' })
  })

  it('needs an exchange column unless opts.exchange supplies one', () => {
    const csv = text('date,ticker,action,quantity,price', '2025-01-10,abc,BUY,1,2')
    expect(() => parseTradesCsv(csv)).toThrow(/Manual CSV is missing a required column: exchange/)
    expect(parseTradesCsv(csv, { exchange: 'ASX' }).trades).toEqual([
      trade({ date: '2025-01-10', ticker: 'ABC', side: 'BUY', quantity: 1, price: 2, exchange: 'ASX', currency: 'AUD' }),
    ])
    // a blank exchange cell in a file that has the column is filled the same way
    const blank = text(MANUAL_HEADER, '2025-01-10,abc,BUY,1,2,,,,')
    expect(() => parseTradesCsv(blank)).toThrow(/row 2: missing exchange/)
    expect(parseTradesCsv(blank, { exchange: 'US' }).trades[0].exchange).toBe('US')
  })

  it('names the row when something is wrong', () => {
    const one = (row: string) => text(MANUAL_HEADER, row)
    expect(() => parseTradesCsv(one('2025-01-10,AAA,HOLD,1,2,0,US,USD,'))).toThrow(/Manual CSV, row 2: unknown action "HOLD"/)
    expect(() => parseTradesCsv(one('someday,AAA,BUY,1,2,0,US,USD,'))).toThrow(/row 2: invalid date "someday"/)
    expect(() => parseTradesCsv(one('2025-01-10,AAA,BUY,1,2,0,LSE,GBP,'))).toThrow(/row 2: unknown exchange "LSE"/)
    expect(() => parseTradesCsv(one('2025-01-10,AAA,BUY,1,2,0,US,DOLLARS,'))).toThrow(/row 2: invalid currency "DOLLARS"/)
    expect(() => parseTradesCsv(one('2025-01-10,AAA,BUY,,2,0,US,USD,'))).toThrow(/row 2: missing quantity/)
    expect(() => parseTradesCsv(one('2025-01-10,,BUY,1,2,0,US,USD,'))).toThrow(/row 2: missing ticker/)
  })
})

// ---------------------------------------------------------------------------------------------
// tradesToCsv
// ---------------------------------------------------------------------------------------------

describe('tradesToCsv', () => {
  it('writes the manual header and quotes only what needs it', () => {
    const csv = tradesToCsv([
      { date: '2025-01-10', ticker: 'AAA', side: 'BUY', quantity: 10, price: 20.5, fees: 5, exchange: 'ASX', currency: 'AUD', account: 'Main' },
      { date: '2025-02-11', ticker: 'BBB', side: 'SELL', quantity: 3, price: 1.25, fees: 0, exchange: 'US', currency: 'USD', account: null },
      { date: '2025-02-12', ticker: 'CCC', side: 'BUY', quantity: 1, price: 2, fees: 0, exchange: 'US', currency: 'USD', account: 'A, "B"' },
    ])
    expect(csv).toBe(
      `${MANUAL_HEADER}\n` +
        '2025-01-10,AAA,BUY,10,20.5,5,ASX,AUD,Main\n' +
        '2025-02-11,BBB,SELL,3,1.25,0,US,USD,\n' +
        '2025-02-12,CCC,BUY,1,2,0,US,USD,"A, ""B"""\n',
    )
  })

  it('writes just the header for no trades, and that still reads back as "nothing to import"', () => {
    const csv = tradesToCsv([])
    expect(csv).toBe(`${MANUAL_HEADER}\n`)
    expect(detectFormat(csv)).toBe('manual')
    expect(parseTradesCsv(csv).trades).toEqual([])
  })

  it('round-trips through parseTradesCsv, including awkward numbers and text', () => {
    const trades: NewTrade[] = [
      trade({ date: '2025-01-10', ticker: 'AAA', side: 'BUY', quantity: 10.5, price: 20.123456, fees: 1.5, exchange: 'ASX', currency: 'AUD', account: 'Main, "Joint"' }),
      trade({ date: '2025-01-10', ticker: 'BBB', side: 'SELL', quantity: 1e-7, price: 0.1 + 0.2, fees: 0 }),
      trade({ date: '2025-02-11', ticker: 'BRK.B', side: 'BUY', quantity: 123456789, price: 0, fees: 12.34, account: ' padded ' }),
    ]
    const back = parseTradesCsv(tradesToCsv(trades))
    expect(back.format).toBe('manual')
    expect(back.warnings).toEqual([])
    expect(back.trades).toEqual([trades[0], trades[1], { ...trades[2], account: 'padded' }])
  })

  it('round-trips what the broker parsers produce', () => {
    for (const source of [SH_ASX, SH_US, IB_BASIC]) {
      const first = parseTradesCsv(source)
      const back = parseTradesCsv(tradesToCsv(first.trades))
      expect(back.trades).toEqual(first.trades.map((t) => ({ ...t, external_id: null })))
    }
  })
})

// ---------------------------------------------------------------------------------------------
// Whole-file behaviour
// ---------------------------------------------------------------------------------------------

describe('parseTradesCsv', () => {
  it.each([
    ['Superhero ASX', SH_ASX],
    ['Superhero US', SH_US],
    ['IBKR', IB_BASIC],
    ['IBKR with ids', IB_RICH],
    ['manual', MANUAL],
  ])('returns clean, date-ordered trades for %s', (_name, source) => {
    const { trades } = parseTradesCsv(source)
    expect(trades.length).toBeGreaterThan(0)
    expectCleanTrades(trades)
  })

  it('throws a readable error for files it does not recognise', () => {
    expect(() => parseTradesCsv('foo,bar\n1,2\n')).toThrow(/Unrecognised CSV format/)
    expect(() => parseTradesCsv('Symbol,Price\nAAA,1\n')).toThrow(/Unrecognised CSV format/)
    expect(() => parseTradesCsv('just some text')).toThrow(/Unrecognised CSV format/)
    expect(() => parseTradesCsv('{"trades": []}')).toThrow(/Unrecognised CSV format/)
  })

  it('throws for an empty file and for broken quoting', () => {
    expect(() => parseTradesCsv('')).toThrow(/empty/i)
    expect(() => parseTradesCsv('\n  \n')).toThrow(/empty/i)
    expect(() => parseTradesCsv('"Symbol,"Buy/Sell"\n"AAA')).toThrow(/never closed/)
  })
})
