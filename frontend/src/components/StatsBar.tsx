import { type ReactNode, useMemo } from 'react'
import type { Portfolio } from '../lib/compute'
import { money, percent, shortDate, tone } from '../lib/format'
import { twrIndex } from '../lib/metrics'
import { sundayBaseline } from '../lib/views'

function Tile({ label, value, sub, valueClass = '' }: { label: string; value: ReactNode; sub?: ReactNode; valueClass?: string }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs muted">{label}</div>
      <div className={`mt-0.5 text-xl font-semibold tabular-nums ${valueClass}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs muted">{sub}</div>}
    </div>
  )
}

function annualise(ret: number, from: string, to: string): number | null {
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
  return days >= 365 && ret > -1 ? (1 + ret) ** (365.25 / days) - 1 : null
}

export function StatsBar({ portfolio: p, index, benchmark }: { portfolio: Portfolio; index: number[]; benchmark?: string }) {
  const e = p.dates.length - 1
  const cur = p.currency
  const pnl = p.total.pnl
  const bench = benchmark ? p.benchmarks[benchmark] : undefined
  const benchIndex = useMemo(() => (bench ? twrIndex(bench) : null), [bench])

  const day = e > 0 ? pnl[e] - pnl[e - 1] : pnl[e]
  const dayRet = index[e] / (e > 0 ? index[e - 1] : 1) - 1
  const s = sundayBaseline(p.dates)
  const week = pnl[e] - (s >= 0 ? pnl[s] : 0)
  const weekRet = index[e] / (s >= 0 ? index[s] : 1) - 1
  const ret = index[e] - 1
  const annual = annualise(ret, p.dates[0], p.dates[e])
  const benchRet = benchIndex ? benchIndex[e] - 1 : null

  return (
    <section aria-label="Summary" className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      <Tile label="Value" value={money(p.total.value[e], cur)} sub={`as of ${shortDate(p.dates[e], true)}`} />
      <Tile label="Day" value={money(day, cur, { sign: true })} valueClass={tone(day)} sub={percent(dayRet)} />
      <Tile label="Since Sunday" value={money(week, cur, { sign: true })} valueClass={tone(week)} sub={percent(weekRet)} />
      <Tile
        label="Net return"
        value={money(pnl[e], cur, { sign: true })}
        valueClass={tone(pnl[e])}
        sub={bench ? `${benchmark}: ${money(bench.pnl[e], cur, { sign: true })}` : 'all time'}
      />
      <Tile
        label="Return (time-weighted)"
        value={percent(ret)}
        valueClass={tone(ret)}
        sub={[annual !== null ? `${percent(annual)}/yr` : null, benchRet !== null ? `${benchmark}: ${percent(benchRet)}` : null]
          .filter(Boolean)
          .join(' · ')}
      />
    </section>
  )
}
