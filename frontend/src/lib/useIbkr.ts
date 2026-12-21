import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchIbkrTrades, type IbkrSettings, isSyncDue, planSync } from './ibkr'
import type { TradeStore } from './store'
import type { NewTrade, Trade } from './types'

const CHECK_EVERY_MS = 30 * 60_000

export interface IbkrSyncState {
  /** undefined while loading. */
  settings: IbkrSettings | null | undefined
  running: boolean
  /** Trades added by the last automatic sync (null: none ran yet). */
  added: number | null
  error: string | null
}

/**
 * Loads the IBKR settings and, once trades are loaded and the last sync is a few hours old, fetches
 * from IBKR in the background and saves trades that aren't already saved. The first sync is never
 * automatic: it is reviewed in the import dialog.
 */
export function useIbkrSync(
  store: TradeStore,
  data: { loaded: boolean; trades: Trade[]; addTrades: (rows: NewTrade[]) => Promise<Trade[]> },
) {
  const [state, setState] = useState<IbkrSyncState>({ settings: undefined, running: false, added: null, error: null })
  const ref = useRef({ state, data })
  ref.current = { state, data }

  useEffect(() => {
    let live = true
    store
      .loadIbkr()
      .then((settings) => live && setState((s) => ({ ...s, settings })))
      .catch(() => live && setState((s) => ({ ...s, settings: null }))) // table not migrated yet: feature off
    return () => {
      live = false
    }
  }, [store])

  const save = useCallback(
    async (settings: IbkrSettings | null) => {
      await store.saveIbkr(settings)
      setState((s) => ({ ...s, settings, error: null }))
    },
    [store],
  )

  const run = useCallback(async () => {
    const { state: s, data: d } = ref.current
    if (s.running || !d.loaded || !s.settings || !isSyncDue(s.settings, new Date())) return
    const settings = s.settings
    setState((x) => ({ ...x, running: true, error: null }))
    try {
      const fetched = await fetchIbkrTrades(settings)
      const fresh = planSync(fetched, ref.current.data.trades)
        .filter((c) => !c.duplicate)
        .map((c) => c.trade)
      if (fresh.length > 0) await ref.current.data.addTrades(fresh)
      const next = { ...settings, last_synced_at: new Date().toISOString() }
      await store.saveIbkr(next)
      setState((x) => ({ ...x, settings: next, running: false, added: fresh.length }))
    } catch (e) {
      // Leave last_synced_at alone so the next check retries.
      setState((x) => ({ ...x, running: false, error: e instanceof Error ? e.message : String(e) }))
    }
  }, [store])

  const ready = data.loaded && state.settings !== undefined
  useEffect(() => {
    if (!ready) return
    void run()
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void run(), CHECK_EVERY_MS)
    return () => window.clearInterval(timer)
  }, [ready, run])

  const dismiss = useCallback(() => setState((s) => ({ ...s, added: null, error: null })), [])

  return { ...state, save, dismiss }
}
