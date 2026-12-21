import { describe, expect, it } from 'vitest'
import { computePortfolio } from './compute'
import { allocateTags, cleanRule, describeRule, matchesRule, type Tag, tradesForTag, tradesForTags } from './tags'
import { emptyMarket, type MarketData, type Trade } from './types'

let nextId = 0
function trade(p: Partial<Trade> & Pick<Trade, 'date' | 'ticker' | 'side' | 'quantity' | 'price'>): Trade {
  return { id: `t${nextId++}`, exchange: 'US', currency: 'USD', fees: 0, account: null, source: 'manual', external_id: null, ...p }
}
const tag = (id: string, rule: Tag['rule']): Tag => ({ id, name: id, color: null, rule })

describe('matchesRule', () => {
  const t = trade({ date: '2026-07-01', ticker: 'aapl', side: 'BUY', quantity: 1, price: 1, account: 'IBKR' })
  it('ANDs fields and ORs values, case-insensitively', () => {
    expect(matchesRule(t, { account: ['ibkr', 'Superhero'], exchange: ['US'] })).toBe(true)
    expect(matchesRule(t, { account: ['IBKR'], exchange: ['ASX'] })).toBe(false)
    expect(matchesRule(t, { ticker: ['AAPL'] })).toBe(true)
  })
  it('uses inclusive dates', () => {
    expect(matchesRule(t, { from: '2026-07-01' })).toBe(true)
    expect(matchesRule(t, { to: '2026-06-30' })).toBe(false)
    expect(matchesRule(t, { from: '2026-01-01', to: '2026-07-01' })).toBe(true)
  })
  it('never matches an empty rule', () => {
    expect(matchesRule(t, null)).toBe(false)
    expect(matchesRule(t, {})).toBe(false)
    expect(matchesRule(t, { account: [] })).toBe(false)
  })
})

describe('allocateTags', () => {
  it('splits a sell across the lots it closes (FIFO)', () => {
    const trades = [
      trade({ date: '2026-05-01', ticker: 'AAA', side: 'BUY', quantity: 10, price: 10, fees: 0 }),
      trade({ date: '2026-07-01', ticker: 'AAA', side: 'BUY', quantity: 10, price: 12, fees: 0 }),
      trade({ date: '2026-08-01', ticker: 'AAA', side: 'SELL', quantity: 15, price: 15, fees: 3 }),
    ]
    const tags = [tag('after', { from: '2026-06-01' }), tag('before', { to: '2026-05-31' })]
    const alloc = allocateTags(trades, tags, {}, emptyMarket())
    const before = tradesForTag(alloc, 'before')
    const after = tradesForTag(alloc, 'after')
    expect(before.map((t) => [t.side, t.quantity, t.fees])).toEqual([
      ['BUY', 10, 0],
      ['SELL', 10, 2],
    ])
    expect(after.map((t) => [t.side, t.quantity, t.fees])).toEqual([
      ['BUY', 10, 0],
      ['SELL', 5, 1],
    ])
    // The two subsets add back up to the whole portfolio.
    const m: MarketData = { ...emptyMarket(), bars: { AAA: { d: ['2026-05-01', '2026-07-01', '2026-08-01'], c: [10, 12, 15] } } }
    const all = computePortfolio(trades, m, 'USD')!
    const a = computePortfolio(after, m, 'USD')!
    const b = computePortfolio(before, m, 'USD')!
    expect(a.total.pnl.at(-1)! + b.total.pnl.at(-1)!).toBeCloseTo(all.total.pnl.at(-1)!)
    expect(b.total.value.at(-1)).toBe(0)
  })

  it('keeps lots per account and restates through splits', () => {
    const trades = [
      trade({ date: '2026-01-02', ticker: 'AAA', side: 'BUY', quantity: 5, price: 100, account: 'A' }),
      trade({ date: '2026-01-02', ticker: 'AAA', side: 'BUY', quantity: 5, price: 100, account: 'B' }),
      trade({ date: '2026-03-02', ticker: 'AAA', side: 'SELL', quantity: 10, price: 60, account: 'A' }),
    ]
    const m: MarketData = { ...emptyMarket(), events: { AAA: [{ date: '2026-02-01', kind: 'split', value: 2 }] } }
    const tags = [tag('a', { account: ['A'] }), tag('b', { account: ['B'] })]
    const alloc = allocateTags(trades, tags, {}, m)
    expect(tradesForTag(alloc, 'a').map((t) => t.quantity)).toEqual([5, 10])
    expect(tradesForTag(alloc, 'b').map((t) => t.quantity)).toEqual([5])
  })

  it('combines rules with manual links and unions filters', () => {
    const t1 = trade({ date: '2026-01-02', ticker: 'AAA', side: 'BUY', quantity: 1, price: 1 })
    const t2 = trade({ date: '2026-01-02', ticker: 'BBB', side: 'BUY', quantity: 1, price: 1, exchange: 'ASX' })
    const tags = [tag('us', { exchange: ['US'] }), tag('fav', null)]
    const alloc = allocateTags([t1, t2], tags, { [t2.id]: ['fav'] }, emptyMarket())
    expect(tradesForTag(alloc, 'fav').map((t) => t.ticker)).toEqual(['BBB'])
    expect(tradesForTags(alloc, ['us', 'fav']).length).toBe(2)
    expect(tradesForTags(alloc, []).length).toBe(2)
  })

  it('gives an unmatched sell its own tags', () => {
    const s = trade({ date: '2026-01-02', ticker: 'AAA', side: 'SELL', quantity: 1, price: 1, account: 'X' })
    const alloc = allocateTags([s], [tag('x', { account: ['X'] })], {}, emptyMarket())
    expect(tradesForTag(alloc, 'x')).toEqual([s])
  })
})

describe('rule helpers', () => {
  it('cleans and describes rules', () => {
    expect(cleanRule({ account: [' IBKR ', ''], from: 'bad', junk: 1 })).toEqual({ account: ['IBKR'] })
    expect(cleanRule({})).toBeNull()
    expect(describeRule({ exchange: ['US'], from: '2026-06-01' })).toBe('market US · from 2026-06-01')
    expect(describeRule(null)).toBe('Manual')
  })
})
