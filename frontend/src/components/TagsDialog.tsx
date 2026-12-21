import { type FormEvent, useMemo, useState } from 'react'
import { describeRule, matchesRule, type NewTag, type Tag, type TagLinks, type TagRule } from '../lib/tags'
import type { Trade } from '../lib/types'
import { Modal } from './ui'

export const TAG_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']

export function TagChip({ tag, onRemove }: { tag: Tag; onRemove?: () => void }) {
  const color = tag.color ?? '#9c9c9c'
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium"
      style={{ backgroundColor: `${color}22`, color }}
    >
      {tag.name}
      {onRemove && (
        <button type="button" className="opacity-70 hover:opacity-100" onClick={onRemove} aria-label={`Remove ${tag.name}`}>
          ✕
        </button>
      )}
    </span>
  )
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const distinct = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => Boolean(x)))].sort()

function Choices({ label, options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  if (options.length === 0) return null
  return (
    <fieldset className="text-sm">
      <legend className="muted mb-1 text-xs">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = value.includes(o)
          return (
            <button
              key={o}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((x) => x !== o) : [...value, o])}
              className={`rounded-md border px-2 py-0.5 text-xs ${on ? 'border-accent bg-black/[0.05] font-medium dark:bg-white/10' : 'border-black/10 dark:border-white/10'}`}
            >
              {o}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

function TagForm({
  initial,
  nextColor,
  trades,
  links,
  onSave,
  onDelete,
  onCancel,
}: {
  initial: Tag | null
  nextColor: string
  trades: Trade[]
  links: TagLinks
  onSave: (tag: NewTag) => Promise<void>
  onDelete: (() => Promise<void>) | null
  onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [color, setColor] = useState(initial?.color ?? nextColor)
  const [rule, setRule] = useState<TagRule>(initial?.rule ?? {})
  const [tickers, setTickers] = useState((initial?.rule?.ticker ?? []).join(', '))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const accounts = useMemo(() => distinct(trades.map((t) => t.account)), [trades])
  const exchanges = useMemo(() => distinct(trades.map((t) => t.exchange.toUpperCase())), [trades])
  const currencies = useMemo(() => distinct(trades.map((t) => t.currency.toUpperCase())), [trades])
  const full: TagRule = { ...rule, ticker: tickers.toUpperCase().split(/[\s,]+/).filter(Boolean) }
  const matched = trades.filter((t) => matchesRule(t, full)).length
  const manual = initial ? Object.values(links).filter((ids) => ids.includes(initial.id)).length : 0
  const set = (patch: Partial<TagRule>) => setRule((r) => ({ ...r, ...patch }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return setError('Enter a name')
    setBusy(true)
    setError(null)
    try {
      const clean: TagRule = {}
      for (const k of ['account', 'exchange', 'currency', 'ticker'] as const) if (full[k]?.length) clean[k] = full[k]
      if (full.from) clean.from = full.from
      if (full.to) clean.to = full.to
      await onSave({ name: name.trim(), color, rule: Object.keys(clean).length ? clean : null })
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="flex items-end gap-3">
        <label className="block flex-1 text-sm">
          <span className="muted mb-1 block text-xs">Name</span>
          <input className="input w-full" required autoFocus placeholder="e.g. US stocks" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="flex gap-1 pb-1.5" role="radiogroup" aria-label="Colour">
          {TAG_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={c}
              onClick={() => setColor(c)}
              className={`h-5 w-5 rounded-full ${color === c ? 'ring-2 ring-offset-2 ring-black/40 dark:ring-white/60 dark:ring-offset-[#191919]' : ''}`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      </div>

      <div className="space-y-3 rounded-lg border border-black/10 p-3 dark:border-white/10">
        <p className="text-xs muted">
          Auto-tag trades that match all of these (leave everything empty to tag trades by hand from the Trades tab).
        </p>
        <Choices label="Account" options={accounts} value={rule.account ?? []} onChange={(v) => set({ account: v })} />
        <Choices label="Market" options={exchanges} value={rule.exchange ?? []} onChange={(v) => set({ exchange: v })} />
        <Choices label="Currency" options={currencies} value={rule.currency ?? []} onChange={(v) => set({ currency: v })} />
        <label className="block text-sm">
          <span className="muted mb-1 block text-xs">Tickers</span>
          <input className="input w-full uppercase" placeholder="AAPL, MSFT" value={tickers} onChange={(e) => setTickers(e.target.value)} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm">
            <span className="muted mb-1 block text-xs">Traded on or after</span>
            <input className="input w-full" type="date" value={rule.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} />
          </label>
          <label className="block text-sm">
            <span className="muted mb-1 block text-xs">Traded on or before</span>
            <input className="input w-full" type="date" value={rule.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} />
          </label>
        </div>
        <p className="text-xs muted">
          Matches {matched} trade{matched === 1 ? '' : 's'}
          {manual > 0 ? `, plus ${manual} tagged by hand` : ''}. Sells count towards the tags of the buys they close (first in, first
          out).
        </p>
      </div>

      {error && <p className="text-sm text-loss">{error}</p>}
      <div className="flex items-center gap-2">
        {onDelete && (
          <button
            type="button"
            className="btn text-loss"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Delete the tag ${initial?.name}? Trades are kept.`)) return
              setBusy(true)
              onDelete().catch((err) => {
                setError(message(err))
                setBusy(false)
              })
            }}
          >
            Delete
          </button>
        )}
        <div className="ml-auto flex gap-2">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Saving…' : initial ? 'Save' : 'Create tag'}
          </button>
        </div>
      </div>
    </form>
  )
}

/** Suggested starting tags, built from the trades' own accounts and markets. */
function suggestions(trades: Trade[], tags: Tag[]): NewTag[] {
  const have = new Set(tags.map((g) => g.name.toLowerCase()))
  const out: NewTag[] = []
  for (const a of distinct(trades.map((t) => t.account))) out.push({ name: a, color: null, rule: { account: [a] } })
  const markets = distinct(trades.map((t) => t.exchange.toUpperCase()))
  if (markets.includes('US') && markets.length > 1) {
    out.push({ name: 'US', color: null, rule: { exchange: ['US'] } })
    out.push({ name: 'Rest of world', color: null, rule: { exchange: markets.filter((m) => m !== 'US') } })
  }
  const free = TAG_COLORS.filter((c) => !tags.some((g) => g.color === c))
  return out
    .filter((g) => !have.has(g.name.toLowerCase()))
    .map((g, i) => ({ ...g, color: free[i] ?? TAG_COLORS[(tags.length + i) % TAG_COLORS.length] }))
}

export function TagsDialog({
  tags,
  trades,
  links,
  onSave,
  onDelete,
  onClose,
}: {
  tags: Tag[]
  trades: Trade[]
  links: TagLinks
  onSave: (id: string | null, tag: NewTag) => Promise<unknown>
  onDelete: (id: string) => Promise<void>
  onClose: () => void
}) {
  const [editing, setEditing] = useState<Tag | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ideas = useMemo(() => suggestions(trades, tags), [trades, tags])

  if (editing) {
    const initial = editing === 'new' ? null : editing
    return (
      <Modal title={initial ? `Edit ${initial.name}` : 'New tag'} onClose={onClose}>
        <TagForm
          initial={initial}
          nextColor={TAG_COLORS.find((c) => !tags.some((g) => g.color === c)) ?? TAG_COLORS[tags.length % TAG_COLORS.length]}
          trades={trades}
          links={links}
          onCancel={() => setEditing(null)}
          onSave={async (tag) => {
            await onSave(initial?.id ?? null, tag)
            setEditing(null)
          }}
          onDelete={
            initial
              ? async () => {
                  await onDelete(initial.id)
                  setEditing(null)
                }
              : null
          }
        />
      </Modal>
    )
  }

  return (
    <Modal title="Tags" onClose={onClose}>
      {tags.length === 0 && (
        <p className="text-sm muted">
          Tag trades to see how each group performs, like one broker against another or trades made after a date. A trade can have
          many tags. Rules tag new trades automatically.
        </p>
      )}
      <ul className="divide-y divide-black/5 dark:divide-white/5">
        {tags.map((g) => (
          <li key={g.id} className="flex items-center gap-3 py-2">
            <TagChip tag={g} />
            <span className="min-w-0 flex-1 truncate text-xs muted">{describeRule(g.rule)}</span>
            <button type="button" className="btn-ghost text-xs" onClick={() => setEditing(g)}>
              Edit
            </button>
          </li>
        ))}
      </ul>
      {ideas.length > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 text-xs muted">Quick add</p>
          <div className="flex flex-wrap gap-1.5">
            {ideas.map((g) => (
              <button
                key={g.name}
                type="button"
                className="btn py-0.5 text-xs"
                title={describeRule(g.rule)}
                onClick={() => onSave(null, g).catch((e) => setError(message(e)))}
              >
                + {g.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-loss">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
        <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
          New tag
        </button>
      </div>
    </Modal>
  )
}
