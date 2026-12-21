import { useEffect, useMemo, useState } from 'react'
import { computePortfolio } from '../lib/compute'
import { relativeTime } from '../lib/format'
import { twrIndex } from '../lib/metrics'
import { oneOf, useStoredState, useTheme } from '../lib/prefs'
import type { TradeStore } from '../lib/store'
import type { DisplayCurrency } from '../lib/types'
import { usePortfolioData } from '../lib/useData'
import { ChartTab } from './ChartTab'
import { HoldingsTab } from './HoldingsTab'
import { ImportDialog } from './ImportDialog'
import { StatsBar } from './StatsBar'
import { TradesTab } from './TradesTab'
import { Banner, Segmented, Spinner } from './ui'

type Tab = 'chart' | 'holdings' | 'trades'

const isSymbolList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), everyMs)
    return () => window.clearInterval(id)
  }, [everyMs])
  return now
}

export function Dashboard({
  store,
  user,
  email,
  onSignOut,
}: {
  store: TradeStore
  user: string
  email: string | null
  onSignOut: (() => Promise<void>) | null
}) {
  const { theme, toggle } = useTheme()
  const [currency, setCurrency] = useStoredState<DisplayCurrency>('display_currency', 'USD', oneOf('USD', 'AUD'))
  const [benchmarks, setBenchmarks] = useStoredState<string[]>('pv:benchmarks', ['VOO'], isSymbolList)
  const [tab, setTab] = useState<Tab>('chart')
  const [importing, setImporting] = useState(false)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const data = usePortfolioData(store, user, benchmarks, currency)
  const now = useNow(30_000)

  const portfolio = useMemo(
    () => computePortfolio(data.trades, data.market, currency, benchmarks),
    [data.trades, data.market, currency, benchmarks],
  )
  const index = useMemo(() => (portfolio ? twrIndex(portfolio.total) : []), [portfolio])

  const lastFetch = useMemo(() => {
    let latest: string | null = data.pricesAt
    for (const m of Object.values(data.market.meta)) if (m.fetched_at && (!latest || m.fetched_at > latest)) latest = m.fetched_at
    return latest
  }, [data.market.meta, data.pricesAt])

  const failed = useMemo(
    () =>
      Object.entries(data.market.meta)
        .filter(([, m]) => m.error)
        .map(([s]) => s)
        .sort(),
    [data.market.meta],
  )
  const missing = portfolio?.missing.filter((s) => !data.fetching.includes(s)) ?? []
  const missingKey = missing.join(',')

  let status: React.ReactNode = null
  if (!data.ready) status = 'Loading your portfolio…'
  else if (data.syncing) status = 'Syncing…'
  else if (data.fetching.length > 0) status = `Updating ${data.fetching.length} price${data.fetching.length === 1 ? '' : 's'}…`
  else if (lastFetch) status = `Prices updated ${relativeTime(lastFetch, now)}`

  const busy = !data.ready || data.syncing || data.fetching.length > 0

  return (
    <div className="mx-auto max-w-7xl px-3 pb-16 sm:px-6">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
        <div className="mr-auto flex items-baseline gap-3">
          <h1 className="text-lg font-semibold">Portfolio</h1>
          <span className="flex items-center gap-1.5 text-xs muted" aria-live="polite">
            {busy && <Spinner className="h-3 w-3" />}
            {status}
            {!busy && (
              <button type="button" className="btn-ghost px-1 py-0 text-xs" onClick={() => void data.sync()} title="Reload trades and prices">
                ↻
              </button>
            )}
          </span>
        </div>
        <Segmented
          label="Display currency"
          size="xs"
          options={[
            { key: 'USD', label: 'USD' },
            { key: 'AUD', label: 'AUD' },
          ]}
          value={currency}
          onChange={setCurrency}
        />
        <button type="button" className="btn-ghost" onClick={toggle} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
          {theme === 'dark' ? '☀' : '☾'}
        </button>
        {onSignOut ? (
          <div className="flex items-center gap-2 text-sm">
            <span className="hidden muted sm:inline">{email}</span>
            <button type="button" className="btn" onClick={() => void onSignOut()}>
              Sign out
            </button>
          </div>
        ) : (
          <span className="text-xs muted">Local mode</span>
        )}
      </header>

      <div className="space-y-2">
        {store.kind === 'local' && dismissed !== 'local' && (
          <Banner tone="info" onClose={() => setDismissed('local')}>
            Supabase isn’t configured, so trades are saved in this browser only.
          </Banner>
        )}
        {data.error && (
          <Banner tone="error">
            Couldn’t load your trades: {data.error}{' '}
            <button type="button" className="underline" onClick={() => void data.sync()}>
              Try again
            </button>
          </Banner>
        )}
        {data.priceError && (
          <Banner tone="warn">
            Couldn’t update prices ({data.priceError}). Showing the last saved prices.{' '}
            <button type="button" className="underline" onClick={() => void data.refreshPrices()}>
              Try again
            </button>
          </Banner>
        )}
        {(missing.length > 0 || failed.length > 0) && dismissed !== `missing:${missingKey}` && (
          <Banner tone="warn" onClose={() => setDismissed(`missing:${missingKey}`)}>
            No prices for {(missing.length > 0 ? missing : failed).join(', ')}
            {missing.length > 0 ? ': those positions are valued at their last trade price.' : '.'}
          </Banner>
        )}
      </div>

      {portfolio && <StatsBar portfolio={portfolio} index={index} benchmark={benchmarks[0]} />}

      <nav className="mt-6 flex items-center gap-1 border-b border-black/10 dark:border-white/10" aria-label="Sections">
        {(
          [
            ['chart', 'Chart'],
            ['holdings', 'Holdings'],
            ['trades', `Trades${data.trades.length ? ` (${data.trades.length})` : ''}`],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            aria-current={tab === key ? 'page' : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === key ? 'border-accent text-[#191919] dark:text-[#efefef]' : 'border-transparent muted hover:text-[#191919] dark:hover:text-[#efefef]'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="mt-4">
        {!data.ready ? (
          <div className="flex h-64 items-center justify-center gap-2 muted">
            <Spinner /> Loading…
          </div>
        ) : data.trades.length === 0 && tab !== 'trades' ? (
          <div className="card flex flex-col items-center gap-3 px-6 py-16 text-center">
            <p className="font-medium">No trades yet</p>
            <p className="max-w-md text-sm muted">Import a CSV from Superhero or Interactive Brokers, or add trades by hand.</p>
            <div className="flex gap-2">
              <button type="button" className="btn-primary" onClick={() => setImporting(true)}>
                Import CSV
              </button>
              <button type="button" className="btn" onClick={() => setTab('trades')}>
                Add a trade
              </button>
            </div>
          </div>
        ) : tab === 'chart' && portfolio ? (
          <ChartTab portfolio={portfolio} index={index} benchmarks={benchmarks} onBenchmarks={setBenchmarks} dark={theme === 'dark'} />
        ) : tab === 'holdings' && portfolio ? (
          <HoldingsTab portfolio={portfolio} />
        ) : tab === 'trades' ? (
          <TradesTab
            trades={data.trades}
            onAdd={data.addTrades}
            onUpdate={data.updateTrade}
            onRemove={data.removeTrades}
            onImport={() => setImporting(true)}
          />
        ) : null}
      </main>

      {importing && <ImportDialog existing={data.trades} onImport={data.addTrades} onClose={() => setImporting(false)} />}
    </div>
  )
}
