import { describe, expect, it } from 'vitest'
import { liveBar } from './sync'

describe('liveBar', () => {
  const open = new Date('2026-12-21T15:00:00Z') // Monday 10:00 New York
  const time = (iso: string) => Date.parse(iso) / 1000

  it('turns a fresh quote into today\'s bar while open', () => {
    const q = { price: 612.5, time: time('2026-12-21T14:59:30Z') }
    expect(liveBar('VOO', 'America/New_York', q, open)).toEqual({ d: ['2026-12-21'], c: [612.5] })
  })

  it('uses the exchange date for ASX', () => {
    const now = new Date('2026-12-21T01:00:00Z') // Monday 12:00 Sydney
    const q = { price: 150, time: time('2026-12-21T00:59:00Z') }
    expect(liveBar('CBA.AX', 'Australia/Sydney', q, now)).toEqual({ d: ['2026-12-21'], c: [150] })
  })

  it('ignores quotes when closed, stale or invalid', () => {
    const q = { price: 612.5, time: time('2026-12-21T14:59:30Z') }
    expect(liveBar('VOO', 'America/New_York', q, new Date('2026-12-20T15:00:00Z'))).toBeNull()
    expect(liveBar('VOO', 'America/New_York', { price: 1, time: time('2026-12-21T13:00:00Z') }, open)).toBeNull()
    expect(liveBar('VOO', 'America/New_York', { price: null, time: null }, open)).toBeNull()
    expect(liveBar('VOO', 'America/New_York', undefined, open)).toBeNull()
  })
})
