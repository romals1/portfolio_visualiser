import { useMemo, useState } from 'react'
import type { Portfolio } from '../lib/compute'
import { money, number, percent, tone } from '../lib/format'
import { type HoldingRow, holdingRows } from '../lib/views'

type SortKey = 'ticker' | 'value' | 'weight' | 'day' | 'week' | 'pnl' | 'ret'

const COLUMNS: { key: SortKey | null; label: string; title?: string }[] = [
  { key: 'ticker', label: 'Symbol' },
  { key: null, label: 'Shares' },
  { key: null, label: 'Price' },
  { key: 'value', label: 'Value' },
  { key: 'weight', label: 'Weight' },
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Since Sunday' },
  { key: 'pnl', label: 'Net return', title: 'Value + proceeds + dividends - purchases, fees included' },
  { key: 'ret', label: 'Return %', title: 'Time-weighted, like the portfolio return' },
]

export function HoldingsTab({ portfolio: p }: { portfolio: Portfolio }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'value', dir: -1 })
  const [query, setQuery] = useState('')
  const [showClosed, setShowClosed] = useState(false)
  const cur = p.currency

  const all = useMemo(() => holdingRows(p), [p])
  const closedCount = all.filter((r) => !r.open).length
  const rows = useMemo(() => {
    const q = query.trim().toUpperCase()
    const list = all.filter((r) => (showClosed || r.open) && (!q || r.ticker.includes(q) || r.exchange.includes(q)))
    const get = (r: HoldingRow) => r[sort.key]
    return list.sort((a, b) => {
      const x = get(a)
      const y = get(b)
      if (typeof x === 'string' && typeof y === 'string') return x.localeCompare(y) * sort.dir
      return ((x as number) - (y as number)) * sort.dir || a.ticker.localeCompare(b.ticker)
    })
  }, [all, query, showClosed, sort])

  const total = rows.reduce(
    (s, r) => ({ value: s.value + r.value, weight: s.weight + r.weight, day: s.day + r.day, week: s.week + r.week, pnl: s.pnl + r.pnl }),
    { value: 0, weight: 0, day: 0, week: 0, pnl: 0 },
  )

  const toggle = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'ticker' ? 1 : -1 }))

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-3 border-b border-black/10 p-3 dark:border-white/10">
        <input className="input w-48" placeholder="Filter symbols" aria-label="Filter symbols" value={query} onChange={(e) => setQuery(e.target.value)} />
        {closedCount > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
            Show {closedCount} closed position{closedCount === 1 ? '' : 's'}
          </label>
        )}
        <span className="ml-auto text-xs muted">Values in {cur}; prices in each market’s currency.</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr>
              {COLUMNS.map((col, i) => (
                <th key={col.label} className={`th ${i > 0 ? 'text-right' : ''}`} title={col.title} aria-sort={col.key && sort.key === col.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  {col.key ? (
                    <button type="button" className="hover:underline" onClick={() => toggle(col.key!)}>
                      {col.label}
                      {sort.key === col.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                    </button>
                  ) : (
                    col.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={`border-t border-black/5 dark:border-white/5 ${r.open ? '' : 'muted'}`}>
                <td className="td">
                  <span className="font-medium">{r.ticker}</span>
                  <span className="ml-1.5 text-xs muted">{r.exchange}</span>
                  {!r.hasPrices && (
                    <span className="ml-1.5 rounded bg-[#fbb315]/20 px-1 text-xs" title="No prices from Yahoo: valued at the last trade price">
                      no prices
                    </span>
                  )}
                </td>
                <td className="td text-right">{r.open ? number(r.qty) : '—'}</td>
                <td className="td text-right">{r.open ? money(r.price, r.currency) : '—'}</td>
                <td className="td text-right">{r.open ? money(r.value, cur) : '—'}</td>
                <td className="td text-right">{r.open ? percent(r.weight, { sign: false, digits: 1 }) : '—'}</td>
                <td className={`td text-right ${tone(r.day)}`}>{r.open ? money(r.day, cur, { sign: true }) : '—'}</td>
                <td className={`td text-right ${tone(r.week)}`}>{r.open ? money(r.week, cur, { sign: true }) : '—'}</td>
                <td className={`td text-right ${tone(r.pnl)}`}>{money(r.pnl, cur, { sign: true })}</td>
                <td className={`td text-right ${tone(r.ret)}`}>{percent(r.ret)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length} className="td py-8 text-center muted">
                  No matching holdings
                </td>
              </tr>
            )}
          </tbody>
          {rows.length > 1 && (
            <tfoot>
              <tr className="border-t border-black/10 font-medium dark:border-white/10">
                <td className="td">{closedCount > 0 && !showClosed ? 'Total (open positions)' : 'Total'}</td>
                <td className="td" />
                <td className="td" />
                <td className="td text-right">{money(total.value, cur)}</td>
                <td className="td text-right">{percent(total.weight, { sign: false, digits: 1 })}</td>
                <td className={`td text-right ${tone(total.day)}`}>{money(total.day, cur, { sign: true })}</td>
                <td className={`td text-right ${tone(total.week)}`}>{money(total.week, cur, { sign: true })}</td>
                <td className={`td text-right ${tone(total.pnl)}`}>{money(total.pnl, cur, { sign: true })}</td>
                <td className="td" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  )
}
