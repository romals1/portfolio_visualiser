import { type FormEvent, useMemo, useState } from 'react'
import { localToday, money, number } from '../lib/format'
import { defaultCurrency, EXCHANGES } from '../lib/markets'
import { tradesToCsv } from '../lib/parsers'
import type { NewTrade, Side, Trade } from '../lib/types'
import { directTags, type Tag, type TagLinks } from '../lib/tags'
import { TagChip } from './TagsDialog'
import { Modal } from './ui'

const PAGE = 200

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

interface FormState {
  date: string
  ticker: string
  exchange: string
  currency: string
  side: Side
  quantity: string
  price: string
  fees: string
  account: string
}

function TradeForm({
  initial,
  accounts,
  onSave,
  onClose,
}: {
  initial: Trade | null
  accounts: string[]
  onSave: (t: Omit<NewTrade, 'source' | 'external_id'>) => Promise<void>
  onClose: () => void
}) {
  const [f, setF] = useState<FormState>(() =>
    initial
      ? {
          date: initial.date,
          ticker: initial.ticker,
          exchange: initial.exchange,
          currency: initial.currency,
          side: initial.side,
          quantity: String(initial.quantity),
          price: String(initial.price),
          fees: String(initial.fees),
          account: initial.account ?? '',
        }
      : { date: localToday(), ticker: '', exchange: 'US', currency: 'USD', side: 'BUY', quantity: '', price: '', fees: '0', account: '' },
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<FormState>) => setF((s) => ({ ...s, ...patch }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const quantity = Number(f.quantity)
    const price = Number(f.price)
    const fees = Number(f.fees || 0)
    const ticker = f.ticker.trim().toUpperCase()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return setError('Enter a valid date')
    if (!ticker) return setError('Enter a ticker')
    if (!(quantity > 0)) return setError('Quantity must be more than 0')
    if (!(price >= 0)) return setError('Price must be 0 or more')
    if (!(fees >= 0)) return setError('Fees must be 0 or more')
    setBusy(true)
    try {
      await onSave({ date: f.date, ticker, exchange: f.exchange, currency: f.currency, side: f.side, quantity, price, fees, account: f.account.trim() || null })
      onClose()
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  const field = 'block text-sm'
  const label = 'muted mb-1 block text-xs'
  return (
    <Modal title={initial ? 'Edit trade' : 'Add trade'} onClose={onClose}>
      <form onSubmit={submit} className="grid grid-cols-2 gap-3">
        <label className={field}>
          <span className={label}>Date</span>
          <input className="input w-full" type="date" required value={f.date} onChange={(e) => set({ date: e.target.value })} />
        </label>
        <label className={field}>
          <span className={label}>Side</span>
          <select className="input w-full" value={f.side} onChange={(e) => set({ side: e.target.value as Side })}>
            <option value="BUY">Buy</option>
            <option value="SELL">Sell</option>
          </select>
        </label>
        <label className={field}>
          <span className={label}>Ticker</span>
          <input className="input w-full uppercase" required placeholder="AAPL" value={f.ticker} onChange={(e) => set({ ticker: e.target.value })} autoFocus={!initial} />
        </label>
        <label className={field}>
          <span className={label}>Market</span>
          <select
            className="input w-full"
            value={f.exchange}
            onChange={(e) => set({ exchange: e.target.value, currency: defaultCurrency(e.target.value) })}
          >
            {EXCHANGES.map((x) => (
              <option key={x} value={x}>
                {x === 'US' ? 'US (NYSE, Nasdaq)' : x}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className={label}>Quantity</span>
          <input className="input w-full" inputMode="decimal" required value={f.quantity} onChange={(e) => set({ quantity: e.target.value })} />
        </label>
        <label className={field}>
          <span className={label}>Price per share ({f.currency})</span>
          <input className="input w-full" inputMode="decimal" required value={f.price} onChange={(e) => set({ price: e.target.value })} />
        </label>
        <label className={field}>
          <span className={label}>Total fees ({f.currency})</span>
          <input className="input w-full" inputMode="decimal" value={f.fees} onChange={(e) => set({ fees: e.target.value })} />
        </label>
        <label className={field}>
          <span className={label}>Account</span>
          <input className="input w-full" list="accounts" placeholder="e.g. IBKR" value={f.account} onChange={(e) => set({ account: e.target.value })} />
          <datalist id="accounts">
            {accounts.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </label>
        {error && <p className="col-span-2 text-sm text-loss">{error}</p>}
        <div className="col-span-2 flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Saving…' : initial ? 'Save' : 'Add trade'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function TradesTab({
  trades,
  tags,
  links,
  onLinkTag,
  onManageTags,
  onAdd,
  onUpdate,
  onRemove,
  onImport,
}: {
  trades: Trade[]
  tags: Tag[]
  links: TagLinks
  onLinkTag: (tagId: string, tradeIds: string[], on: boolean) => Promise<void>
  onManageTags: () => void
  onAdd: (rows: NewTrade[]) => Promise<Trade[]>
  onUpdate: (id: string, patch: Partial<NewTrade>) => Promise<void>
  onRemove: (ids: string[]) => Promise<void>
  onImport: () => void
}) {
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Trade | 'new' | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [limit, setLimit] = useState(PAGE)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const accounts = useMemo(() => [...new Set(trades.map((t) => t.account).filter((a): a is string => Boolean(a)))].sort(), [trades])
  const tagsOf = useMemo(() => {
    const byId = new Map(tags.map((g) => [g.id, g]))
    const out = new Map<string, Tag[]>()
    for (const t of trades) out.set(t.id, [...directTags(t, tags, links)].map((id) => byId.get(id)).filter((g): g is Tag => Boolean(g)))
    return out
  }, [trades, tags, links])
  const rows = useMemo(() => {
    const words = query.trim().toUpperCase().split(/\s+/).filter(Boolean)
    const list = trades.filter((t) => {
      const tagNames = (tagsOf.get(t.id) ?? []).map((g) => g.name).join(' ')
      const hay = `${t.date} ${t.ticker} ${t.exchange} ${t.side} ${t.account ?? ''} ${t.source} ${tagNames}`.toUpperCase()
      return words.every((w) => hay.includes(w))
    })
    return list.reverse() // newest first (trades arrive sorted oldest first)
  }, [trades, query, tagsOf])
  const visible = rows.slice(0, limit)
  const allSelected = rows.length > 0 && rows.every((t) => selected.has(t.id))

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  const removeSelected = () => {
    const ids = [...selected]
    if (!window.confirm(`Delete ${ids.length} trade${ids.length === 1 ? '' : 's'}? This can't be undone.`)) return
    void run(async () => {
      await onRemove(ids)
      setSelected(new Set())
    })
  }

  const setAccount = () => {
    const value = window.prompt('Account for the selected trades (leave empty to clear):', accounts[0] ?? '')
    if (value === null) return
    const ids = [...selected]
    void run(async () => {
      for (const id of ids) await onUpdate(id, { account: value.trim() || null })
    })
  }

  const tagSelected = (value: string) => {
    if (!value) return
    if (value === 'manage') return onManageTags()
    const [action, tagId] = value.split(':')
    const ids = [...selected]
    void run(() => onLinkTag(tagId, ids, action === 'add'))
  }

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-2 border-b border-black/10 p-3 dark:border-white/10">
        <input className="input w-56" placeholder="Filter: ticker, date, account, tag…" aria-label="Filter trades" value={query} onChange={(e) => setQuery(e.target.value)} />
        {selected.size > 0 ? (
          <>
            <span className="text-sm muted">{selected.size} selected</span>
            <button type="button" className="btn" disabled={busy} onClick={setAccount}>
              Set account
            </button>
            <select
              className="input py-1 text-sm"
              aria-label="Tag selected trades"
              disabled={busy}
              value=""
              onChange={(e) => tagSelected(e.target.value)}
            >
              <option value="">Tag…</option>
              {tags.length > 0 && (
                <optgroup label="Add tag">
                  {tags.map((g) => (
                    <option key={g.id} value={`add:${g.id}`}>
                      {g.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {tags.length > 0 && (
                <optgroup label="Remove tag">
                  {tags.map((g) => (
                    <option key={g.id} value={`remove:${g.id}`}>
                      {g.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="manage">New tag…</option>
            </select>
            <button type="button" className="btn text-loss" disabled={busy} onClick={removeSelected}>
              Delete
            </button>
            <button type="button" className="btn-ghost" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </>
        ) : null}
        <div className="ml-auto flex gap-2">
          <button type="button" className="btn" disabled={trades.length === 0} onClick={() => download(`trades-${localToday()}.csv`, tradesToCsv(trades))}>
            Download CSV
          </button>
          <button type="button" className="btn" onClick={onImport}>
            Import CSV
          </button>
          <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
            Add trade
          </button>
        </div>
      </div>
      {error && <p className="border-b border-black/10 px-3 py-2 text-sm text-loss dark:border-white/10">{error}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr>
              <th className="th w-8">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((t) => t.id)))}
                />
              </th>
              <th className="th">Date</th>
              <th className="th">Ticker</th>
              <th className="th">Side</th>
              <th className="th text-right">Quantity</th>
              <th className="th text-right">Price</th>
              <th className="th text-right">Fees</th>
              <th className="th">Account</th>
              <th className="th">Tags</th>
              <th className="th">Source</th>
              <th className="th" />
            </tr>
          </thead>
          <tbody>
            {visible.map((t) => (
              <tr key={t.id} className="border-t border-black/5 dark:border-white/5">
                <td className="td">
                  <input
                    type="checkbox"
                    aria-label={`Select ${t.side} ${t.ticker} on ${t.date}`}
                    checked={selected.has(t.id)}
                    onChange={() =>
                      setSelected((s) => {
                        const next = new Set(s)
                        if (next.has(t.id)) next.delete(t.id)
                        else next.add(t.id)
                        return next
                      })
                    }
                  />
                </td>
                <td className="td">{t.date}</td>
                <td className="td">
                  <span className="font-medium">{t.ticker}</span>
                  <span className="ml-1.5 text-xs muted">{t.exchange}</span>
                </td>
                <td className="td">{t.side === 'BUY' ? 'Buy' : 'Sell'}</td>
                <td className="td text-right">{number(t.quantity, 6)}</td>
                <td className="td text-right">{money(t.price, t.currency)}</td>
                <td className="td text-right">{money(t.fees, t.currency)}</td>
                <td className="td">{t.account ?? <span className="muted">—</span>}</td>
                <td className="td">
                  <div className="flex flex-wrap gap-1">
                    {(tagsOf.get(t.id) ?? []).map((g) => {
                      const manual = links[t.id]?.includes(g.id)
                      return (
                        <span key={g.id} title={manual ? 'Tagged by hand' : 'Auto-tagged by rule'}>
                          <TagChip tag={g} onRemove={manual ? () => void run(() => onLinkTag(g.id, [t.id], false)) : undefined} />
                        </span>
                      )
                    })}
                  </div>
                </td>
                <td className="td muted">{t.source}</td>
                <td className="td text-right">
                  <button type="button" className="btn-ghost text-xs" onClick={() => setEditing(t)}>
                    Edit
                  </button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={11} className="td py-10 text-center muted">
                  {trades.length === 0 ? 'No trades yet. Import a CSV or add one.' : 'No matching trades'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <div className="border-t border-black/10 p-3 text-center dark:border-white/10">
          <button type="button" className="btn" onClick={() => setLimit((l) => l + PAGE)}>
            Show more ({rows.length - limit} left)
          </button>
        </div>
      )}
      {editing && (
        <TradeForm
          initial={editing === 'new' ? null : editing}
          accounts={accounts}
          onClose={() => setEditing(null)}
          onSave={async (t) => {
            if (editing === 'new') await onAdd([{ ...t, source: 'manual', external_id: null }])
            else await onUpdate(editing.id, t)
          }}
        />
      )}
    </div>
  )
}
