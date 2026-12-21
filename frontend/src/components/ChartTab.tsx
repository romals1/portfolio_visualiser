import { useMemo, useState } from 'react'
import type { Portfolio } from '../lib/compute'
import { localToday, money, percent, tone } from '../lib/format'
import { addDays } from '../lib/sync'
import type { Tag, TaggedTrade } from '../lib/tags'
import type { MarketData } from '../lib/types'
import {
  baselineIndex,
  PERIODS,
  type PeriodKey,
  periodStart,
  RANGES,
  type RangeKey,
  rangeStartDate,
  rangeStats,
  relativeStats,
  twrIndex,
} from '../lib/metrics'
import { mainChart, METRICS, type Metric, type PeriodRow, periodRows, type View } from '../lib/views'
import { baseLayout, type ChartColors, chartColors, seriesColor } from './chartTheme'
import { Plot } from './Plot'
import { TagCompare } from './TagCompare'
import { Segmented } from './ui'

const PRESETS = [
  { symbol: 'VOO', label: 'VOO · S&P 500' },
  { symbol: 'QQQ', label: 'QQQ · Nasdaq 100' },
  { symbol: 'IOZ.AX', label: 'IOZ · ASX 200' },
  { symbol: 'VGS.AX', label: 'VGS · World ex-Australia' },
]
const SYMBOL = /^[A-Z0-9^][A-Z0-9.\-=^&]{0,24}$/
/** Weekly bars over many years get too thin: start zoomed to the most recent ones (pan for the rest). */
const MAX_BARS_SHOWN = 52

function BenchmarkPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const preset = value.length === 0 ? 'none' : value.length === 1 && PRESETS.some((p) => p.symbol === value[0]) ? value[0] : 'custom'
  const [editing, setEditing] = useState(preset === 'custom')
  const [text, setText] = useState(preset === 'custom' ? value.join(', ') : '')

  const apply = () => {
    const symbols = [...new Set(text.toUpperCase().split(/[\s,]+/).filter((s) => SYMBOL.test(s)))].slice(0, 3)
    if (symbols.length > 0 && symbols.join(',') !== value.join(',')) onChange(symbols)
  }

  return (
    <div className="flex items-center gap-2">
      <label className="text-sm muted" htmlFor="benchmark">
        Benchmark
      </label>
      <select
        id="benchmark"
        className="input py-1"
        value={editing ? 'custom' : preset}
        onChange={(e) => {
          const v = e.target.value
          if (v === 'custom') {
            setEditing(true)
            return
          }
          setEditing(false)
          onChange(v === 'none' ? [] : [v])
        }}
      >
        {PRESETS.map((p) => (
          <option key={p.symbol} value={p.symbol}>
            {p.label}
          </option>
        ))}
        <option value="custom">Other…</option>
        <option value="none">None</option>
      </select>
      {editing && (
        <input
          className="input w-44 py-1"
          placeholder="Yahoo symbols: SPY, VAS.AX"
          aria-label="Benchmark symbols"
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onBlur={apply}
          onKeyDown={(e) => e.key === 'Enter' && apply()}
        />
      )}
    </div>
  )
}

function lineTraces(chart: ReturnType<typeof mainChart>, currency: string, c: ChartColors) {
  const fmt = chart.unit === 'percent' ? (v: number) => percent(v) : (v: number) => money(v, currency, { sign: true })
  return chart.series.map((s) => ({
    type: 'scatter',
    mode: 'lines',
    name: s.name,
    x: chart.x,
    y: s.y,
    line: { color: seriesColor(s.slot, c), width: 2 },
    customdata: s.y.map(fmt),
    hovertemplate: `%{customdata}<extra>${s.name}</extra>`,
  }))
}

/** Bars sit across their whole period on a date axis (Plotly xperiod), so ticks and panning use real dates. */
const XPERIOD: Record<PeriodKey, { xperiod: number | string; xperiod0?: string }> = {
  week: { xperiod: 7 * 86_400_000, xperiod0: '2000-01-03' },
  month: { xperiod: 'M1' },
  quarter: { xperiod: 'M3' },
  year: { xperiod: 'M12' },
}
const HOVER_FORMAT: Record<PeriodKey, string> = { week: 'Week of %-d %b %Y', month: '%B %Y', quarter: 'Q%q %Y', year: '%Y' }
const PERIOD_DAYS: Record<PeriodKey, number> = { week: 7, month: 31, quarter: 92, year: 366 }

function barTraces(rows: PeriodRow[], unit: 'money' | 'percent', currency: string, benchmark: string | undefined, c: ChartColors, period: PeriodKey) {
  const x = rows.map((r) => r.start)
  const align = { ...XPERIOD[period], xperiodalignment: 'middle' }
  const text = (pnl: number, ret: number) => `${money(pnl, currency, { sign: true })} (${percent(ret)})`
  const traces: object[] = [
    {
      type: 'bar',
      name: 'Portfolio',
      x,
      ...align,
      y: rows.map((r) => (unit === 'money' ? r.pnl : r.ret)),
      marker: { color: c.slots[0] },
      customdata: rows.map((r) => text(r.pnl, r.ret)),
      hovertemplate: '%{customdata}<extra>Portfolio</extra>',
    },
  ]
  if (benchmark && rows.some((r) => r.bench)) {
    traces.push({
      type: 'bar',
      name: benchmark,
      x,
      ...align,
      y: rows.map((r) => (r.bench ? (unit === 'money' ? r.bench.pnl : r.bench.ret) : null)),
      marker: { color: c.slots[1] },
      customdata: rows.map((r) => (r.bench ? text(r.bench.pnl, r.bench.ret) : '')),
      hovertemplate: `%{customdata}<extra>${benchmark}</extra>`,
    })
  }
  return traces
}

function Card({ title, controls, children }: { title: string; controls?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card p-4" aria-label={title}>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="mr-auto font-semibold">{title}</h2>
        {controls}
      </div>
      {children}
    </section>
  )
}

export function ChartTab({
  portfolio: p,
  index,
  benchmarks,
  onBenchmarks,
  dark,
  compare,
}: {
  portfolio: Portfolio
  index: number[]
  benchmarks: string[]
  onBenchmarks: (b: string[]) => void
  dark: boolean
  /** Tags to compare side by side (all of them, whatever the current tag filter). */
  compare?: { tags: Tag[]; allocated: TaggedTrade[]; market: MarketData; onManage: () => void }
}) {
  const [range, setRange] = useState<RangeKey>('All')
  const [metric, setMetric] = useState<Metric>('net')
  const [view, setView] = useState<View>('total')
  const [period, setPeriod] = useState<PeriodKey>('week')
  const [barUnit, setBarUnit] = useState<'money' | 'percent'>('money')
  const [showTable, setShowTable] = useState(false)

  const c = chartColors(dark)
  const cur = p.currency
  const e = p.dates.length - 1
  const b = baselineIndex(p.dates, rangeStartDate(range, p.dates[e]))
  const shownBench = benchmarks.filter((s) => p.benchmarks[s])
  const bench = shownBench[0]

  const chart = useMemo(() => mainChart(p, metric, view, b, e, shownBench, index), [p, metric, view, b, e, shownBench.join(','), index]) // eslint-disable-line react-hooks/exhaustive-deps
  const lineData = useMemo(() => lineTraces(chart, cur, c), [chart, cur, c])
  const lineLayout = useMemo(
    () => {
      const base = baseLayout(c, { unit: chart.unit, currency: cur, legend: chart.series.length > 1, zeroLine: metric !== 'value' })
      return metric === 'value' ? { ...base, yaxis: { ...base.yaxis, rangemode: 'tozero' } } : base
    },
    [c, chart, cur, metric],
  )

  const benchLine = bench ? p.benchmarks[bench] : undefined
  const benchIndex = useMemo(() => (benchLine ? twrIndex(benchLine) : null), [benchLine])
  const rows = useMemo(
    () => periodRows(p, index, period, b, e, benchLine && benchIndex ? { line: benchLine, index: benchIndex } : undefined),
    [p, index, period, b, e, benchLine, benchIndex],
  )
  const running = rows.length > 0 && periodStart(localToday(), period) === rows[rows.length - 1].start
  const barData = useMemo(() => barTraces(rows, barUnit, cur, bench, c, period), [rows, barUnit, cur, bench, c, period])
  const barLayout = useMemo(() => {
    const base = baseLayout(c, { unit: barUnit, currency: cur, legend: barData.length > 1, zeroLine: true })
    const n = rows.length
    const zoomed = n > MAX_BARS_SHOWN + 8
    return {
      ...base,
      barmode: 'group',
      bargap: n <= 6 ? 0.55 : n <= 16 ? 0.4 : 0.25,
      bargroupgap: 0.12,
      barcornerradius: 4,
      dragmode: zoomed ? 'pan' : 'zoom',
      xaxis: {
        ...base.xaxis,
        showspikes: false,
        hoverformat: HOVER_FORMAT[period],
        ...(zoomed
          ? { range: [rows[n - MAX_BARS_SHOWN].start, addDays(rows[n - 1].start, PERIOD_DAYS[period])] }
          : { autorange: true }),
      },
    }
  }, [c, barUnit, cur, barData.length, rows, period])

  const stats = useMemo(() => rangeStats(p.dates, p.total, index, b, e), [p, index, b, e])
  const benchStats = useMemo(
    () =>
      shownBench.map((symbol) => {
        const line = p.benchmarks[symbol]
        const idx = twrIndex(line)
        return { symbol, stats: rangeStats(p.dates, line, idx, b, e), rel: relativeStats(p.total, index, line, idx, b, e) }
      }),
    [p, index, b, e, shownBench.join(',')], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const first = benchStats[0]
  const diff = (a: number | null, z: number | null | undefined) => (a === null || z === null || z === undefined ? null : a - z)

  const perfRows: { label: string; get: (s: typeof stats) => number | null; fmt: (v: number | null) => string; signed: boolean }[] = [
    { label: 'Net return', get: (s) => s.pnl, fmt: (v) => (v === null ? '—' : money(v, cur, { sign: true })), signed: true },
    { label: 'Return (time-weighted)', get: (s) => s.ret, fmt: (v) => percent(v), signed: true },
    { label: 'Annualised return', get: (s) => s.annualised, fmt: (v) => percent(v), signed: true },
    { label: 'Volatility (annualised)', get: (s) => s.volatility, fmt: (v) => percent(v, { sign: false }), signed: false },
    { label: 'Max drawdown', get: (s) => s.maxDrawdown, fmt: (v) => percent(v, { sign: false }), signed: false },
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented label="Date range" options={RANGES.map((r) => ({ key: r, label: r }))} value={range} onChange={setRange} />
        <div className="ml-auto">
          <BenchmarkPicker value={benchmarks} onChange={onBenchmarks} />
        </div>
      </div>

      <Card
        title={METRICS.find((m) => m.key === metric)!.label}
        controls={
          <>
            {metric !== 'breakdown' && (
              <Segmented
                label="Lines"
                size="xs"
                options={[
                  { key: 'total', label: 'Total' },
                  { key: 'symbol', label: 'By symbol' },
                ]}
                value={view}
                onChange={setView}
              />
            )}
            <Segmented label="Metric" size="xs" options={METRICS} value={metric} onChange={setMetric} />
          </>
        }
      >
        <Plot data={lineData} layout={lineLayout} height={380} />
        <p className="mt-2 text-xs muted">
          {metric === 'breakdown'
            ? 'Net return split into price moves, dividends and currency moves (native gains valued at the latest exchange rate).'
            : view === 'symbol'
              ? 'Each symbol’s own result; symbols beyond the biggest seven are grouped as Other.'
              : bench
                ? `${shownBench.join(', ')}: the same buys and sells made in the benchmark instead, with its dividends paid out as cash.`
                : 'Choose a benchmark above to compare.'}
        </p>
      </Card>

      <Card
        title={`Profit / loss by ${PERIODS.find((x) => x.key === period)!.label.toLowerCase()}`}
        controls={
          <>
            <Segmented
              label="Bar values"
              size="xs"
              options={[
                { key: 'money', label: '$' },
                { key: 'percent', label: '%' },
              ]}
              value={barUnit}
              onChange={setBarUnit}
            />
            <Segmented label="Period" size="xs" options={PERIODS} value={period} onChange={setPeriod} />
            <button type="button" className="btn-ghost text-xs" onClick={() => setShowTable((v) => !v)} aria-expanded={showTable}>
              {showTable ? 'Hide table' : 'Table'}
            </button>
          </>
        }
      >
        {rows.length === 0 ? (
          <p className="py-10 text-center text-sm muted">No complete periods in this range.</p>
        ) : (
          <Plot data={barData} layout={barLayout} height={300} />
        )}
        {rows.length > MAX_BARS_SHOWN + 8 && (
          <p className="mt-2 text-xs muted">Showing the latest {MAX_BARS_SHOWN}; drag the chart to see earlier ones.</p>
        )}
        {showTable && rows.length > 0 && (
          <div className="mt-3 max-h-96 overflow-auto">
            <table className="w-full text-sm tabular-nums">
              <thead className="sticky top-0 bg-white dark:bg-[#191919]">
                <tr>
                  <th className="th">Period</th>
                  <th className="th text-right">Portfolio</th>
                  <th className="th text-right">Return</th>
                  {bench && <th className="th text-right">{bench}</th>}
                  {bench && <th className="th text-right">Return</th>}
                  {bench && <th className="th text-right">Difference</th>}
                </tr>
              </thead>
              <tbody>
                {rows
                  .slice()
                  .reverse()
                  .map((r, i) => (
                    <tr key={r.start} className="border-t border-black/5 dark:border-white/5">
                      <td className="td">
                        {r.label}
                        {i === 0 && running && <span className="muted"> (to date)</span>}
                      </td>
                      <td className={`td text-right ${tone(r.pnl)}`}>{money(r.pnl, cur, { sign: true })}</td>
                      <td className={`td text-right ${tone(r.ret)}`}>{percent(r.ret)}</td>
                      {bench && <td className={`td text-right ${tone(r.bench?.pnl)}`}>{r.bench ? money(r.bench.pnl, cur, { sign: true }) : '—'}</td>}
                      {bench && <td className={`td text-right ${tone(r.bench?.ret)}`}>{r.bench ? percent(r.bench.ret) : '—'}</td>}
                      {bench && (
                        <td className={`td text-right ${tone(diff(r.ret, r.bench?.ret))}`}>{percent(diff(r.ret, r.bench?.ret))}</td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {compare && compare.tags.length > 0 && (
        <Card
          title={`Compare tags · ${range === 'All' ? 'all time' : range}`}
          controls={
            <button type="button" className="btn-ghost text-xs" onClick={compare.onManage}>
              Manage tags
            </button>
          }
        >
          <TagCompare
            tags={compare.tags}
            allocated={compare.allocated}
            market={compare.market}
            currency={p.currency}
            benchmark={bench}
            range={range}
            lastDate={p.dates[e]}
            colors={c}
          />
        </Card>
      )}

      <Card title={`Metrics · ${range === 'All' ? 'all time' : range}`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr>
                <th className="th" />
                <th className="th text-right">Portfolio</th>
                {benchStats.map((s) => (
                  <th key={s.symbol} className="th text-right">
                    {s.symbol}
                  </th>
                ))}
                {first && <th className="th text-right">Difference vs {first.symbol}</th>}
              </tr>
            </thead>
            <tbody>
              {perfRows.map((row) => {
                const mine = row.get(stats)
                const d = first ? diff(mine, row.get(first.stats)) : null
                return (
                  <tr key={row.label} className="border-t border-black/5 dark:border-white/5">
                    <td className="td muted">{row.label}</td>
                    <td className={`td text-right ${row.signed ? tone(mine) : ''}`}>{row.fmt(mine)}</td>
                    {benchStats.map((s) => {
                      const v = row.get(s.stats)
                      return (
                        <td key={s.symbol} className={`td text-right ${row.signed ? tone(v) : ''}`}>
                          {row.fmt(v)}
                        </td>
                      )
                    })}
                    {first && (
                      <td className={`td text-right ${row.signed ? tone(d) : ''}`}>
                        {d === null ? '—' : row.label === 'Net return' ? money(d, cur, { sign: true }) : percent(d)}
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {benchStats.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr>
                  <th className="th">Against</th>
                  <th className="th text-right" title="How much the portfolio moves when the benchmark moves 1%">
                    Beta
                  </th>
                  <th className="th text-right" title="Correlation of daily returns">
                    Correlation
                  </th>
                  <th className="th text-right" title="Annualised return not explained by beta (risk-free rate 0)">
                    Alpha
                  </th>
                  <th className="th text-right" title="Annualised volatility of the daily return difference">
                    Tracking error
                  </th>
                  <th className="th text-right" title="Annualised excess return per unit of tracking error">
                    Information ratio
                  </th>
                </tr>
              </thead>
              <tbody>
                {benchStats.map(({ symbol, rel }) => (
                  <tr key={symbol} className="border-t border-black/5 dark:border-white/5">
                    <td className="td">{symbol}</td>
                    <td className="td text-right">{rel.beta === null ? '—' : rel.beta.toFixed(2)}</td>
                    <td className="td text-right">{rel.correlation === null ? '—' : rel.correlation.toFixed(2)}</td>
                    <td className={`td text-right ${tone(rel.alpha)}`}>{percent(rel.alpha)}</td>
                    <td className="td text-right">{percent(rel.trackingError, { sign: false })}</td>
                    <td className="td text-right">{rel.informationRatio === null ? '—' : rel.informationRatio.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs muted">From daily returns in the selected range; blank when there are fewer than 10 trading days.</p>
          </div>
        )}
      </Card>
    </div>
  )
}
