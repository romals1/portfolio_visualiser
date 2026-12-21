import { useMemo, useState } from 'react'
import { money, number } from '../lib/format'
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

interface Candidate {
  trade: NewTrade
  file: string
  duplicate: boolean
}

const FORMAT_LABEL: Record<CsvFormat, string> = { superhero: 'Superhero', ib: 'Interactive Brokers', manual: 'Trades CSV' }

/** Same trade, compared loosely enough to survive rounding in different exports. */
function tradeKey(t: Pick<Trade, 'date' | 'ticker' | 'exchange' | 'side' | 'quantity' | 'price'>): string {
  return [t.date, t.ticker.toUpperCase(), t.exchange, t.side, t.quantity.toFixed(4), t.price.toFixed(3)].join('|')
}

/**
 * Marks rows that are already saved. Files are treated as overlapping views of one history: a trade
 * that appears n times in the busiest file is imported n times, minus the copies already saved.
 * Identical rows inside one file (e.g. partial fills) are kept.
 */
export function planImport(files: Parsed[], existing: Trade[]): Candidate[] {
  const saved = new Map<string, number>()
  const ids = new Set(existing.map((t) => t.external_id).filter(Boolean))
  for (const t of existing) saved.set(tradeKey(t), (saved.get(tradeKey(t)) ?? 0) + 1)

  const busiest = new Map<string, number>()
  for (const f of files) {
    const counts = new Map<string, number>()
    for (const t of f.trades) counts.set(tradeKey(t), (counts.get(tradeKey(t)) ?? 0) + 1)
    for (const [k, n] of counts) busiest.set(k, Math.max(busiest.get(k) ?? 0, n))
  }
  const quota = new Map([...busiest].map(([k, n]) => [k, Math.max(0, n - (saved.get(k) ?? 0))]))

  const out: Candidate[] = []
  for (const f of files) {
    for (const trade of f.trades) {
      const k = tradeKey(trade)
      let duplicate = Boolean(trade.external_id && ids.has(trade.external_id))
      if (!duplicate) {
        const left = quota.get(k) ?? 0
        if (left > 0) quota.set(k, left - 1)
        else duplicate = true
      }
      if (trade.external_id) ids.add(trade.external_id)
      out.push({ trade, file: f.name, duplicate })
    }
  }
  return out
}

export function ImportDialog({
  existing,
  onImport,
  onClose,
}: {
  existing: Trade[]
  onImport: (rows: NewTrade[]) => Promise<Trade[]>
  onClose: () => void
}) {
  const [files, setFiles] = useState<LoadedFile[]>([])
  const [exchange, setExchange] = useState<'' | 'ASX' | 'US'>('')
  const [account, setAccount] = useState('')
  const [skip, setSkip] = useState<Set<number>>(new Set())
  const [include, setInclude] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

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
  const candidates = useMemo(() => planImport(parsed, existing), [parsed, existing])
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
      await onImport(toImport.map((c) => c.trade))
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

        {files.length > 0 && (
          <>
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

            <ul className="space-y-1 text-sm">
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
          <button type="button" className="btn-primary" disabled={busy || toImport.length === 0} onClick={() => void submit()}>
            {busy ? 'Importing…' : `Import ${toImport.length} trade${toImport.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}
