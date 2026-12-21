import { describe, expect, it } from 'vitest'
import { computePortfolio } from './compute'
import { baselineIndex, bucketChange, periodBuckets, rangeStats, twrIndex } from './metrics'
import type { MarketData, Trade } from './types'

let nextId = 0
function trade(p: Partial<Trade> & Pick<Trade, 'date' | 'ticker' | 'side' | 'quantity' | 'price'>): Trade {
  return {
    id: `t${nextId++}`,
    exchange: 'US',
    currency: 'USD',
    fees: 0,
    account: null,
    source: 'manual',
    external_id: null,
    ...p,
  }
}

function market(bars: Record<string, [string, number][]>, events: MarketData['events'] = {}): MarketData {
  const out: MarketData = { bars: {}, events, meta: {} }
  for (const [sym, rows] of Object.entries(bars)) {
    out.bars[sym] = { d: rows.map((r) => r[0]), c: rows.map((r) => r[1]) }
  }
  return out
}

describe('computePortfolio', () => {
  it('tracks value, cash flows and P&L for a round trip', () => {
    const p = computePortfolio(
      [
        trade({ date: '2026-01-05', ticker: 'AAA', side: 'BUY', quantity: 10, price: 100, fees: 1 }),
        trade({ date: '2026-01-07', ticker: 'AAA', side: 'SELL', quantity: 10, price: 105, fees: 1 }),
      ],
      market({ AAA: [['2026-01-05', 100], ['2026-01-06', 110], ['2026-01-07', 105]] }),
      'USD',
    )!
    expect(p.dates).toEqual(['2026-01-05', '2026-01-06', '2026-01-07'])
    expect(p.total.value).toEqual([1000, 1100, 0])
    expect(p.total.flowIn).toEqual([1001, 0, 0])
    expect(p.total.flowOut).toEqual([0, 0, 1049])
    expect(p.total.pnl).toEqual([-1, 99, 48])
    const index = twrIndex(p.total)
    expect(index[2]).toBeCloseTo((1000 / 1001) * 1.1 * (1049 / 1100), 10)
    expect(p.missing).toEqual([])
  })

  it('converts native currencies at each day’s FX rate and splits out FX P&L', () => {
    const p = computePortfolio(
      [trade({ date: '2026-01-05', ticker: 'CBA', exchange: 'ASX', currency: 'AUD', side: 'BUY', quantity: 10, price: 100 })],
      market({
        'CBA.AX': [['2026-01-05', 100], ['2026-01-06', 100]],
        'AUDUSD=X': [['2026-01-05', 0.6], ['2026-01-06', 0.66]],
      }),
      'USD',
    )!
    expect(p.total.value[0]).toBeCloseTo(600)
    expect(p.total.value[1]).toBeCloseTo(660)
    expect(p.total.pnl[1]).toBeCloseTo(60)
    expect(p.total.breakdown.price[1]).toBeCloseTo(0)
    expect(p.total.breakdown.fx[1]).toBeCloseTo(60)

    const inAud = computePortfolio(
      [trade({ date: '2026-01-05', ticker: 'CBA', exchange: 'ASX', currency: 'AUD', side: 'BUY', quantity: 10, price: 100 })],
      market({ 'CBA.AX': [['2026-01-05', 100], ['2026-01-06', 100]], 'AUDUSD=X': [['2026-01-05', 0.6]] }),
      'AUD',
    )!
    expect(inAud.total.value).toEqual([1000, 1000])
  })

  it('restates trades made before a split onto the split-adjusted price basis', () => {
    const p = computePortfolio(
      [trade({ date: '2024-06-03', ticker: 'NVDA', side: 'BUY', quantity: 1, price: 1150 })],
      market(
        { NVDA: [['2024-06-03', 115], ['2024-06-10', 121]] },
        { NVDA: [{ date: '2024-06-10', kind: 'split', value: 10 }] },
      ),
      'USD',
    )!
    expect(p.holdings[0].qty).toEqual([10, 10])
    expect(p.total.value).toEqual([1150, 1210])
    expect(p.total.pnl[1]).toBeCloseTo(60)
  })

  it('pays dividends on shares held at the close before the ex-date', () => {
    const p = computePortfolio(
      [
        trade({ date: '2026-03-02', ticker: 'KO', side: 'BUY', quantity: 10, price: 50 }),
        trade({ date: '2026-03-03', ticker: 'KO', side: 'BUY', quantity: 5, price: 50 }),
      ],
      market(
        { KO: [['2026-03-02', 50], ['2026-03-03', 50], ['2026-03-04', 50]] },
        { KO: [{ date: '2026-03-03', kind: 'div', value: 0.5 }] },
      ),
      'USD',
    )!
    // 10 shares at the 2 Mar close are entitled; the 3 Mar purchase is not.
    expect(p.total.dividends).toEqual([0, 5, 5])
    expect(p.total.pnl).toEqual([0, 5, 5])
  })

  it('mirrors the same cash flows into a benchmark', () => {
    const p = computePortfolio(
      [
        trade({ date: '2026-01-05', ticker: 'AAA', side: 'BUY', quantity: 10, price: 100 }),
        trade({ date: '2026-01-07', ticker: 'AAA', side: 'SELL', quantity: 5, price: 120 }),
      ],
      market(
        {
          AAA: [['2026-01-05', 100], ['2026-01-06', 110], ['2026-01-07', 120]],
          VOO: [['2026-01-05', 500], ['2026-01-06', 500], ['2026-01-07', 550]],
        },
        { VOO: [{ date: '2026-01-06', kind: 'div', value: 2 }] },
      ),
      'USD',
      ['VOO'],
    )!
    const voo = p.benchmarks.VOO
    // 1000 buys 2 units; a 2/unit dividend on 6 Jan; 600 of sales on 7 Jan sells 600/550 units.
    expect(voo.dividends).toEqual([0, 4, 4])
    expect(voo.value[2]).toBeCloseTo((2 - 600 / 550) * 550)
    expect(voo.pnl[2]).toBeCloseTo(voo.value[2] - 1000 + 600 + 4)
  })

  it('values positions without prices at their last trade price and reports them', () => {
    const p = computePortfolio(
      [
        trade({ date: '2026-01-05', ticker: 'GONE', side: 'BUY', quantity: 2, price: 10 }),
        trade({ date: '2026-01-06', ticker: 'AAA', side: 'BUY', quantity: 1, price: 100 }),
      ],
      market({ AAA: [['2026-01-06', 100], ['2026-01-07', 101]] }),
      'USD',
    )!
    expect(p.missing).toEqual(['GONE'])
    expect(p.total.value).toEqual([20, 120, 121])
  })
})

describe('metrics', () => {
  const dates = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-12', '2026-02-02']
  const line = {
    value: [100, 110, 121, 121, 133.1],
    pnl: [0, 10, 21, 21, 33.1],
    flowIn: [100, 0, 0, 0, 0],
    flowOut: [0, 0, 0, 0, 0],
    dividends: [0, 0, 0, 0, 0],
  }

  it('finds the baseline bar before a range start', () => {
    expect(baselineIndex(dates, null)).toBe(-1)
    expect(baselineIndex(dates, '2026-01-05')).toBe(0)
    expect(baselineIndex(dates, '2026-01-07')).toBe(2)
    expect(baselineIndex(dates, '2025-01-01')).toBe(-1)
  })

  it('buckets P&L by calendar period', () => {
    const index = twrIndex(line)
    const weeks = periodBuckets(dates, 'week', -1)
    expect(weeks.map((w) => w.start)).toEqual(['2025-12-29', '2026-01-05', '2026-01-12', '2026-02-02'])
    expect(weeks.map((w) => bucketChange(line.pnl, index, w).pnl)).toEqual([0, 21, 0, expect.closeTo(12.1)])
    const months = periodBuckets(dates, 'month', 0)
    expect(months.map((m) => m.label)).toEqual(['Jan 2026', 'Feb 2026'])
    expect(bucketChange(line.pnl, index, months[0]).ret).toBeCloseTo(0.21)
  })

  it('computes range stats', () => {
    const index = twrIndex(line)
    const s = rangeStats(dates, line, index, 0)
    expect(s.pnl).toBeCloseTo(33.1)
    expect(s.ret).toBeCloseTo(0.331)
    expect(s.annualised).toBeNull()
    expect(s.maxDrawdown).toBe(0)
  })
})
