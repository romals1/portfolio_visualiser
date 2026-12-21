import { useMemo, useState } from 'react'
import { computePortfolio } from '../lib/compute'
import { money, percent, tone } from '../lib/format'
import { baselineIndex, type RangeKey, rangeStartDate, rangeStats, type RangeStats, twrIndex } from '../lib/metrics'
import { type Tag, type TaggedTrade, tradesForTag } from '../lib/tags'
import type { DisplayCurrency, MarketData } from '../lib/types'
import { baseLayout, type ChartColors } from './chartTheme'
import { Plot } from './Plot'
import { Segmented } from './ui'

interface Row {
  tag: Tag
  trades: number
  value: number
  stats: RangeStats
  bench: RangeStats | null
  x: string[]
  net: number[]
  ret: number[]
}

/** One portfolio per tag over the chosen range: a table of stats and their lines on one chart. */
export function TagCompare({
  tags,
  allocated,
  market,
  currency,
  benchmark,
  range,
  lastDate,
  colors: c,
}: {
  tags: Tag[]
  allocated: TaggedTrade[]
  market: MarketData
  currency: DisplayCurrency
  benchmark: string | undefined
  range: RangeKey
  lastDate: string
  colors: ChartColors
}) {
  const [unit, setUnit] = useState<'money' | 'percent'>('percent')
  const start = rangeStartDate(range, lastDate)

  const rows = useMemo(() => {
    const out: Row[] = []
    for (const tag of tags) {
      const trades = tradesForTag(allocated, tag.id)
      const p = trades.length ? computePortfolio(trades, market, currency, benchmark ? [benchmark] : []) : null
      if (!p) continue
      const idx = twrIndex(p.total)
      const e = p.dates.length - 1
      const b = baselineIndex(p.dates, start)
      if (b >= e) continue
      const bl = benchmark ? p.benchmarks[benchmark] : undefined
      const from = Math.max(b, 0)
      const basePnl = b >= 0 ? p.total.pnl[b] : 0
      const baseIdx = b >= 0 ? idx[b] : 1
      out.push({
        tag,
        trades: new Set(trades.map((t) => t.id)).size,
        value: p.total.value[e],
        stats: rangeStats(p.dates, p.total, idx, b, e),
        bench: bl ? rangeStats(p.dates, bl, twrIndex(bl), b, e) : null,
        x: p.dates.slice(from),
        net: p.total.pnl.slice(from).map((v) => v - basePnl),
        ret: idx.slice(from).map((v) => v / baseIdx - 1),
      })
    }
    return out
  }, [tags, allocated, market, currency, benchmark, start])

  const data = useMemo(
    () =>
      rows.map((r) => ({
        type: 'scatter',
        mode: 'lines',
        name: r.tag.name,
        x: r.x,
        y: unit === 'money' ? r.net : r.ret,
        line: { color: r.tag.color ?? c.other, width: 2 },
        customdata: (unit === 'money' ? r.net : r.ret).map((v) => (unit === 'money' ? money(v, currency, { sign: true }) : percent(v))),
        hovertemplate: `%{customdata}<extra>${r.tag.name}</extra>`,
      })),
    [rows, unit, currency, c],
  )
  const layout = useMemo(() => baseLayout(c, { unit, currency, legend: rows.length > 1, zeroLine: true }), [c, unit, currency, rows.length])

  if (rows.length === 0) return <p className="py-6 text-center text-sm muted">No tagged trades in this range.</p>

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Segmented
          label="Compare by"
          size="xs"
          options={[
            { key: 'percent', label: 'Return %' },
            { key: 'money', label: 'Net $' },
          ]}
          value={unit}
          onChange={setUnit}
        />
      </div>
      <Plot data={data} layout={layout} height={320} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr>
              <th className="th">Tag</th>
              <th className="th text-right">Trades</th>
              <th className="th text-right">Value</th>
              <th className="th text-right">Net return</th>
              <th className="th text-right">Return (TWR)</th>
              <th className="th text-right">Annualised</th>
              {benchmark && <th className="th text-right">{benchmark} (same trades)</th>}
              {benchmark && <th className="th text-right">vs {benchmark}</th>}
              <th className="th text-right">Max drawdown</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const vs = r.bench ? r.stats.ret - r.bench.ret : null
              return (
                <tr key={r.tag.id} className="border-t border-black/5 dark:border-white/5">
                  <td className="td">
                    <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: r.tag.color ?? c.other }} />
                    {r.tag.name}
                  </td>
                  <td className="td text-right">{r.trades}</td>
                  <td className="td text-right">{money(r.value, currency)}</td>
                  <td className={`td text-right ${tone(r.stats.pnl)}`}>{money(r.stats.pnl, currency, { sign: true })}</td>
                  <td className={`td text-right ${tone(r.stats.ret)}`}>{percent(r.stats.ret)}</td>
                  <td className={`td text-right ${tone(r.stats.annualised)}`}>{percent(r.stats.annualised)}</td>
                  {benchmark && <td className={`td text-right ${tone(r.bench?.ret)}`}>{r.bench ? percent(r.bench.ret) : '—'}</td>}
                  {benchmark && <td className={`td text-right ${tone(vs)}`}>{percent(vs)}</td>}
                  <td className="td text-right">{percent(r.stats.maxDrawdown, { sign: false })}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs muted">
        Each tag is valued as its own portfolio. Sells count towards the tags of the buys they close (first in, first out), so a
        trade can appear in several tags.
      </p>
    </div>
  )
}
