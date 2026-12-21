import { describe, expect, it } from 'vitest'
import { isMarketOpen, isStale, priceSymbol } from './markets'
import type { SymbolMeta } from './types'

const meta = (fetched_at: string, extra: Partial<SymbolMeta> = {}): SymbolMeta => ({
  symbol: 'X',
  currency: 'USD',
  timezone: 'America/New_York',
  history_from: '2021-01-01',
  fetched_at,
  error: null,
  ...extra,
})

describe('priceSymbol', () => {
  it('maps tickers to Yahoo symbols', () => {
    expect(priceSymbol('cba', 'ASX')).toBe('CBA.AX')
    expect(priceSymbol('BRK.B', 'US')).toBe('BRK-B')
    expect(priceSymbol(' voo ', 'US')).toBe('VOO')
  })
})

describe('isStale', () => {
  // 2026-12-18 is a Friday; New York is UTC-5 in December, Sydney UTC+11.
  const saturday = new Date('2026-12-19T15:00:00Z')

  it('keeps a US close fetched after the session settled', () => {
    expect(isStale('VOO', meta('2026-12-18T21:30:00Z'), saturday)).toBe(false)
  })

  it('refetches when the last fetch happened before the close', () => {
    expect(isStale('VOO', meta('2026-12-18T20:00:00Z'), saturday)).toBe(true)
  })

  it('refreshes live bars at most every five minutes during the session', () => {
    const mondayOpen = new Date('2026-12-21T15:00:00Z')
    expect(isMarketOpen('VOO', 'America/New_York', mondayOpen)).toBe(true)
    expect(isStale('VOO', meta('2026-12-21T14:57:00Z'), mondayOpen)).toBe(false)
    expect(isStale('VOO', meta('2026-12-21T14:50:00Z'), mondayOpen)).toBe(true)
  })

  it('uses the ASX session for .AX symbols', () => {
    const asxAfterClose = new Date('2026-12-21T05:40:00Z') // 16:40 Sydney
    const m = meta('2026-12-21T05:00:00Z', { timezone: 'Australia/Sydney', currency: 'AUD' })
    expect(isStale('CBA.AX', m, asxAfterClose)).toBe(true)
    expect(isStale('CBA.AX', { ...m, fetched_at: '2026-12-21T05:35:00Z' }, asxAfterClose)).toBe(false)
  })

  it('backs off for a day after an error', () => {
    const now = new Date('2026-12-21T15:00:00Z')
    expect(isStale('NOPE', meta('2026-12-21T14:00:00Z', { error: 'not found' }), now)).toBe(false)
    expect(isStale('NOPE', meta('2026-12-20T14:00:00Z', { error: 'not found' }), now)).toBe(true)
  })

  it('treats never-fetched symbols as stale', () => {
    expect(isStale('VOO', undefined, saturday)).toBe(true)
  })
})
