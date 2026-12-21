import { useMemo, useState } from 'react'
import { money, number, relativeTime } from '../lib/format'
import { fetchIbkrTrades, type IbkrSettings, parseQueryIds, planSync, SYNC_FILE, validateSettings } from '../lib/ibkr'
import { type Candidate, planImport } from '../lib/importPlan'
import { type CsvFormat, parseTradesCsv } from '../lib/parsers'
import type { NewTrade, Trade } from '../lib/types'
import { Modal } from './ui'

interface LoadedFile {
  name: string
  text: string
}

interface Parsed {
  name: string
  format?: CsvFormat
  trades: NewTrade[]
  warnings: string[]
  error?: string
}

const FORMAT_LABEL: Record<CsvFormat, string> = { superhero: 'Superhero', ib: 'Interactive Brokers', manual: 'Trades CSV' }

export function ImportDialog({
  existing,
  onImport,
  onClose,
  ibkr,
  onSaveIbkr,
}: {
  existing: Trade[]
  onImport: (rows: NewTrade[]) => Promise<Trade[]>
  onClose: () => void
  /** Saved Interactive Brokers settings; undefined while loading. */
  ibkr: IbkrSettings | null | undefined
  onSaveIbkr: (settings: IbkrSettings | null) => Promise<void>
}) {
  const [files, setFiles] = useState<LoadedFile[]>([])
  const [exchange, setExchange] = useState<'' | 'ASX' | 'US'>('')
  const [account, setAccount] = useState('')
  const [skip, setSkip] = useState<Set<number>>(new Set())
  const [include, setInclude] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [synced, setSynced] = useState<NewTrade[] | null>(null)

  const parsed = useMemo<Parsed[]>(
    () =>
      files.map((f) => {
        try {
          const r = parseTradesCsv(f.text, { exchange: exchange || undefined, account: account.trim() || undefined })
          return { name: f.name, ...r }
        } catch (e) {
          return { name: f.name, trades: [], warnings: [], error: e instanceof Error ? e.message : String(e) }
        }
      }),
    [files, exchange, account],
  )
  const candidates = useMemo(
    () => [...planImport(parsed, existing), ...(synced ? planSync(synced, existing) : [])],
    [parsed, synced, existing],
  )
  const chosen = (c: Candidate, i: number) => (c.duplicate ? include.has(i) : !skip.has(i))
  const toImport = candidates.filter(chosen)
  const duplicates = candidates.filter((c) => c.duplicate).length

  const addFiles = async (list: FileList | null) => {
    if (!list) return
    const loaded = await Promise.all([...list].map(async (f) => ({ name: f.name, text: await f.text() })))
    setFiles((prev) => [...prev.filter((p) => !loaded.some((l) => l.name === p.name)), ...loaded])
    setSkip(new Set())
    setInclude(new Set())
  }

  const toggle = (i: number, c: Candidate) => {
    const flip = (s: Set<number>) => {
      const next = new Set(s)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    }
    if (c.duplicate) setInclude(flip)
    else setSkip(flip)
  }

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      if (toImport.length > 0) await onImport(toImport.map((c) => c.trade))
      // Reviewed: from now on the dashboard syncs new IBKR trades on its own.
      if (synced && ibkr) await onSaveIbkr({ ...ibkr, last_synced_at: new Date().toISOString() })
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return (
    <Modal title="Import trades" onClose={onClose} wide>
      <div className="space-y-4">
        <label
          className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center text-sm ${
            dragging ? 'border-accent bg-[#257de0]/[0.06]' : 'border-black/15 dark:border-white/15'
          }`}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            void addFiles(e.dataTransfer.files)
          }}
        >
          <input type="file" accept=".csv,text/csv" multiple className="sr-only" onChange={(e) => void addFiles(e.target.files)} />
          <span className="font-medium">Drop CSV files here or click to choose</span>
          <span className="muted">Superhero transaction exports, Interactive Brokers trade CSVs, or a CSV downloaded from this app</span>
        </label>

        <IbkrPanel
          settings={ibkr}
          onSave={onSaveIbkr}
          onFetched={(trades) => {
            setSynced(trades)
            setSkip(new Set())
            setInclude(new Set())
          }}
        />

        {(files.length > 0 || synced) && (
          <>
            {files.length > 0 && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-sm">
                <span className="muted mb-1 block text-xs">Market</span>
                <select className="input" value={exchange} onChange={(e) => setExchange(e.target.value as '' | 'ASX' | 'US')}>
                  <option value="">Detect from the file</option>
                  <option value="ASX">ASX</option>
                  <option value="US">US</option>
                </select>
              </label>
              <label className="text-sm">
                <span className="muted mb-1 block text-xs">Account</span>
                <input className="input w-52" placeholder="Default: Superhero / IBKR" value={account} onChange={(e) => setAccount(e.target.value)} />
              </label>
            </div>
            )}

            <ul className="space-y-1 text-sm">
              {synced && (
                <li>
                  <span className="font-medium">{SYNC_FILE}</span>
                  <span className="muted">
                    {' '}
                    · Flex sync · {synced.length} trade{synced.length === 1 ? '' : 's'}
                  </span>
                  <button type="button" className="btn-ghost ml-1 px-1 py-0 text-xs" aria-label="Remove synced trades" onClick={() => setSynced(null)}>
                    ✕
                  </button>
                </li>
              )}
              {parsed.map((f) => (
                <li key={f.name}>
                  <span className="font-medium">{f.name}</span>
                  {f.error ? (
                    <span className="text-loss"> · {f.error}</span>
                  ) : (
                    <span className="muted">
                      {' '}
                      · {FORMAT_LABEL[f.format!]} · {f.trades.length} trade{f.trades.length === 1 ? '' : 's'}
                      {f.warnings.length > 0 && ` · ${f.warnings.join(' · ')}`}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn-ghost ml-1 px-1 py-0 text-xs"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setFiles((prev) => prev.filter((p) => p.name !== f.name))}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>

            {candidates.length > 0 && (
              <div className="max-h-80 overflow-auto rounded-lg border border-black/10 dark:border-white/10">
                <table className="w-full text-sm tabular-nums">
                  <thead className="sticky top-0 bg-white dark:bg-[#191919]">
                    <tr>
                      <th className="th w-8" />
                      <th className="th">Date</th>
                      <th className="th">Ticker</th>
                      <th className="th">Side</th>
                      <th className="th text-right">Quantity</th>
                      <th className="th text-right">Price</th>
                      <th className="th text-right">Fees</th>
                      <th className="th">Account</th>
                      <th className="th">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {candidates.map((c, i) => (
                      <tr key={i} className={`border-t border-black/5 dark:border-white/5 ${chosen(c, i) ? '' : 'muted'}`}>
                        <td className="td">
                          <input type="checkbox" aria-label="Import this trade" checked={chosen(c, i)} onChange={() => toggle(i, c)} />
                        </td>
                        <td className="td">{c.trade.date}</td>
                        <td className="td">
                          <span className="font-medium">{c.trade.ticker}</span>
                          <span className="ml-1.5 text-xs muted">{c.trade.exchange}</span>
                        </td>
                        <td className="td">{c.trade.side === 'BUY' ? 'Buy' : 'Sell'}</td>
                        <td className="td text-right">{number(c.trade.quantity, 6)}</td>
                        <td className="td text-right">{money(c.trade.price, c.trade.currency)}</td>
                        <td className="td text-right">{money(c.trade.fees, c.trade.currency)}</td>
                        <td className="td">{c.trade.account ?? '—'}</td>
                        <td className="td">{c.duplicate ? 'Already saved' : 'New'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {error && <p className="text-sm text-loss">{error}</p>}
        <div className="flex items-center justify-end gap-2">
          {candidates.length > 0 && (
            <span className="mr-auto text-sm muted">
              {candidates.length - duplicates} new{duplicates > 0 ? `, ${duplicates} already saved (unticked)` : ''}
            </span>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={busy || (toImport.length === 0 && !synced)} onClick={() => void submit()}>
            {busy ? 'Importing…' : toImport.length === 0 ? 'Done' : `Import ${toImport.length} trade${toImport.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function IbkrPanel({
  settings,
  onSave,
  onFetched,
}: {
  settings: IbkrSettings | null | undefined
  onSave: (settings: IbkrSettings | null) => Promise<void>
  onFetched: (trades: NewTrade[]) => void
}) {
  const [editing, setEditing] = useState(false)
  const [token, setToken] = useState('')
  const [ids, setIds] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fetched, setFetched] = useState<number | null>(null)

  if (settings === undefined) return null

  const run = async (next: IbkrSettings) => {
    setBusy(true)
    setError(null)
    try {
      const trades = await fetchIbkrTrades(next)
      if (next !== settings) await onSave(next)
      setEditing(false)
      setFetched(trades.length)
      onFetched(trades)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const submit = () => {
    const queryIds = parseQueryIds(ids)
    const problem = validateSettings(token, queryIds)
    if (problem) setError(problem)
    else void run({ token: token.trim(), query_ids: queryIds, last_synced_at: settings?.last_synced_at ?? null })
  }

  const startEditing = () => {
    setToken(settings?.token ?? '')
    setIds(settings?.query_ids.join(', ') ?? '')
    setError(null)
    setEditing(true)
  }

  return (
    <div className="rounded-xl border border-black/10 px-4 py-3 text-sm dark:border-white/10">
      {!editing && settings && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto">
            <span className="font-medium">Interactive Brokers</span>
            <span className="muted">
              {' '}
              · {settings.last_synced_at ? `synced ${relativeTime(settings.last_synced_at, Date.now())}, checks for new trades every few hours` : 'connected, review the first sync below'}
              {fetched !== null && ` · fetched ${fetched} trade${fetched === 1 ? '' : 's'}`}
            </span>
          </span>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(settings)}>
            {busy ? 'Fetching…' : 'Fetch trades'}
          </button>
          <button type="button" className="btn-ghost" onClick={startEditing}>
            Edit
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void onSave(null).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))}
          >
            Disconnect
          </button>
        </div>
      )}
      {!editing && !settings && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto">
            <span className="font-medium">Interactive Brokers</span>
            <span className="muted"> · sync trades automatically with a Flex Web Service token</span>
          </span>
          <button type="button" className="btn" onClick={startEditing}>
            Connect
          </button>
        </div>
      )}
      {editing && (
        <div className="space-y-3">
          <p className="muted">
            In IBKR Client Portal, create an Activity Flex Query (Trades section, Executions, XML) and optionally a Trade
            Confirmation Flex Query for same-day trades, then enable Flex Web Service under Settings to get a token.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <label>
              <span className="muted mb-1 block text-xs">Flex token</span>
              <input className="input w-64" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
            </label>
            <label>
              <span className="muted mb-1 block text-xs">Flex Query IDs</span>
              <input className="input w-52" placeholder="123456, 654321" value={ids} onChange={(e) => setIds(e.target.value)} />
            </label>
            <button type="button" className="btn-primary" disabled={busy} onClick={submit}>
              {busy ? 'Fetching…' : 'Save and fetch trades'}
            </button>
            <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-loss">{error}</p>}
    </div>
  )
}
