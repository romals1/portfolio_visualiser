import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchPrices } from './api'
import { readCache, sortTrades, type TradeStore, writeCache } from './store'
import {
  applyLoad,
  applyRefresh,
  extraSymbols,
  planRefresh,
  sinceMap,
  splitRefetchPlan,
  widenedHistory,
} from './sync'
import { emptyMarket, type MarketData, type NewTrade, type Trade } from './types'

export interface DataState {
  trades: Trade[]
  market: MarketData
  /** Something to show: from the cache or the first load. */
  ready: boolean
  /** Loading trades and stored prices from Supabase. */
  syncing: boolean
  /** Symbols being fetched from Yahoo right now. */
  fetching: string[]
  error: string | null
  priceError: string | null
  /** When prices were last refreshed from Yahoo (ISO). */
  pricesAt: string | null
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Load order: render the cached snapshot at once, then one Supabase RPC for trades and new
 * stored bars, then one API call for whatever is still missing from Yahoo. Repeats the last
 * step every few minutes and when the tab regains focus; isStale() keeps that cheap.
 */
export function usePortfolioData(store: TradeStore, user: string, benchmarks: string[], display: string) {
  const [state, setState] = useState<DataState>(() => {
    const cached = readCache(user)
    return {
      trades: cached?.trades ?? [],
      market: cached?.market ?? emptyMarket(),
      ready: Boolean(cached),
      syncing: false,
      fetching: [],
      error: null,
      priceError: null,
      pricesAt: null,
    }
  })
  const ref = useRef(state)
  const set = useCallback((patch: (s: DataState) => Partial<DataState>) => {
    setState((s) => {
      const next = { ...s, ...patch(s) }
      ref.current = next
      return next
    })
  }, [])
  const save = useCallback(() => writeCache(user, { trades: ref.current.trades, market: ref.current.market }), [user])

  const extrasRef = useRef<string[]>([])
  extrasRef.current = useMemo(
    () => extraSymbols(state.trades, benchmarks, display),
    [state.trades, benchmarks, display],
  )

  const refreshing = useRef(false)
  const refreshPrices = useCallback(async () => {
    if (refreshing.current) return
    const { trades, market } = ref.current
    const plan = planRefresh(trades, extrasRef.current, market, new Date())
    if (Object.keys(plan).length === 0) return
    refreshing.current = true
    set(() => ({ fetching: Object.keys(plan), priceError: null }))
    try {
      const res = await fetchPrices(plan)
      const before = ref.current.market
      let next = applyRefresh(before, plan, res)
      const again = splitRefetchPlan(before, plan, res)
      if (Object.keys(again).length > 0) next = applyRefresh(next, again, await fetchPrices(again))
      set(() => ({ market: next, pricesAt: res.fetched_at }))
      save()
    } catch (e) {
      set(() => ({ priceError: message(e) }))
    } finally {
      refreshing.current = false
      set(() => ({ fetching: [] }))
    }
  }, [save, set])

  const sync = useCallback(async () => {
    set(() => ({ syncing: true, error: null }))
    try {
      const before = ref.current.market
      const res = await store.load(extrasRef.current, sinceMap(before))
      let market = applyLoad(before, res)
      const widened = widenedHistory(before, res)
      if (widened.length > 0) {
        // Another device backfilled older history: reload just those symbols in full.
        const skip = Object.fromEntries(Object.keys(market.bars).filter((s) => !widened.includes(s)).map((s) => [s, '9999-12-31']))
        market = applyLoad(market, await store.load(widened, skip))
      }
      set(() => ({ trades: sortTrades(res.trades), market, ready: true }))
      save()
    } catch (e) {
      set(() => ({ error: message(e), ready: true }))
    } finally {
      set(() => ({ syncing: false }))
    }
    await refreshPrices()
  }, [store, save, set, refreshPrices])

  // Initial load, and again when the benchmark set changes.
  const benchKey = benchmarks.join(',')
  useEffect(() => {
    void sync()
  }, [sync, benchKey])

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void refreshPrices()
    }
    const timer = window.setInterval(tick, 5 * 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [refreshPrices])

  const addTrades = useCallback(
    async (rows: NewTrade[]) => {
      const saved = await store.insert(rows)
      set((s) => ({ trades: sortTrades([...s.trades, ...saved]) }))
      save()
      void refreshPrices()
      return saved
    },
    [store, set, save, refreshPrices],
  )

  const updateTrade = useCallback(
    async (id: string, patch: Partial<NewTrade>) => {
      const saved = await store.update(id, patch)
      set((s) => ({ trades: sortTrades(s.trades.map((t) => (t.id === id ? saved : t))) }))
      save()
      void refreshPrices()
    },
    [store, set, save, refreshPrices],
  )

  const removeTrades = useCallback(
    async (ids: string[]) => {
      await store.remove(ids)
      const drop = new Set(ids)
      set((s) => ({ trades: s.trades.filter((t) => !drop.has(t.id)) }))
      save()
    },
    [store, set, save],
  )

  return { ...state, sync, refreshPrices, addTrades, updateTrade, removeTrades }
}
