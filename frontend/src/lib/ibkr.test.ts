import { describe, expect, it } from 'vitest'
import { AUTO_SYNC_EVERY_MS, isSyncDue, type IbkrSettings, parseQueryIds, planSync, validateSettings } from './ibkr'
import type { NewTrade, Trade } from './types'

const synced = (over: Partial<NewTrade>): NewTrade => ({
  date: '2025-12-24',
  ticker: 'AMZN',
  exchange: 'US',
  currency: 'USD',
  side: 'BUY',
  quantity: 10,
  price: 231.85,
  fees: 1,
  account: 'IBKR',
  source: 'ibkr',
  external_id: 'ibkr:1',
  ...over,
})

let n = 0
const saved = (over: Partial<Trade>): Trade => ({
  ...synced({ account: null, source: 'legacy', external_id: null }),
  id: `id${n++}`,
  ...over,
})

const dupes = (fetched: NewTrade[], existing: Trade[]) => planSync(fetched, existing).map((c) => c.duplicate)

describe('planSync', () => {
  it('skips trades already saved by external id', () => {
    expect(dupes([synced({}), synced({ external_id: 'ibkr:2', ticker: 'VOO' })], [saved({ external_id: 'ibkr:1', source: 'ibkr' })])).toEqual([
      true,
      false,
    ])
  })

  it('matches legacy rows without an id on date/ticker/side/quantity/price', () => {
    expect(dupes([synced({})], [saved({})])).toEqual([true])
    expect(dupes([synced({ price: 240 })], [saved({ quantity: 5 })])).toEqual([false])
  })

  it('treats fills as duplicates when a saved whole-order row covers them', () => {
    const fills = [synced({ quantity: 4, external_id: 'ibkr:1' }), synced({ quantity: 6, external_id: 'ibkr:2', price: 231.9 })]
    expect(dupes(fills, [saved({ quantity: 10, price: 231.88 })])).toEqual([true, true])
  })

  it('keeps fills when the saved rows cover less than was traded', () => {
    const fills = [synced({ quantity: 4, external_id: 'ibkr:1' }), synced({ quantity: 6, external_id: 'ibkr:2' })]
    expect(dupes(fills, [saved({ quantity: 3 })])).toEqual([false, false])
  })

  it('does not let a sell cover a buy, or another day', () => {
    expect(dupes([synced({})], [saved({ side: 'SELL' }), saved({ date: '2025-12-23' })])).toEqual([false])
  })
})

describe('isSyncDue', () => {
  const base: IbkrSettings = { token: '12345678', query_ids: ['1'], last_synced_at: '2025-12-24T00:00:00Z' }
  const at = (ms: number) => new Date(Date.parse(base.last_synced_at!) + ms)

  it('waits a few hours between syncs', () => {
    expect(isSyncDue(base, at(AUTO_SYNC_EVERY_MS - 1))).toBe(false)
    expect(isSyncDue(base, at(AUTO_SYNC_EVERY_MS))).toBe(true)
  })

  it('never runs the first sync or a disconnected one on its own', () => {
    expect(isSyncDue({ ...base, last_synced_at: null }, at(0))).toBe(false)
    expect(isSyncDue(null, at(0))).toBe(false)
  })
})

describe('settings input', () => {
  it('splits and dedupes query ids', () => {
    expect(parseQueryIds(' 123, 456;123 \n789')).toEqual(['123', '456', '789'])
  })

  it('validates token and ids', () => {
    expect(validateSettings('123456789012', ['1', '2'])).toBeNull()
    expect(validateSettings('12 34', ['1'])).toMatch(/token/)
    expect(validateSettings('123456789012', [])).toMatch(/at least one/)
    expect(validateSettings('123456789012', ['abc'])).toMatch(/numbers/)
    expect(validateSettings('123456789012', ['1', '2', '3', '4'])).toMatch(/At most/)
  })
})
