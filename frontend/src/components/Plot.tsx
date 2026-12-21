import { useEffect, useRef, useState } from 'react'

type PlotlyModule = typeof import('plotly.js-basic-dist-min').default

// Plotly is ~1 MB: load it once, in parallel with the first data load, and keep it out of the main bundle.
let plotlyPromise: Promise<PlotlyModule> | null = null
export function loadPlotly(): Promise<PlotlyModule> {
  plotlyPromise ??= import('plotly.js-basic-dist-min').then((m) => m.default)
  return plotlyPromise
}

const CONFIG = { displaylogo: false, responsive: false, modeBarButtonsToRemove: ['lasso2d', 'select2d', 'autoScale2d'] }

/** Minimal Plotly wrapper: Plotly.react on every change, resize with the container, purge on unmount. */
export function Plot({ data, layout, height = 380 }: { data: object[]; layout: object; height?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [plotly, setPlotly] = useState<PlotlyModule | null>(null)

  useEffect(() => {
    let live = true
    void loadPlotly().then((p) => live && setPlotly(() => p))
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!plotly || !el) return
    void plotly.react(el, data, { ...layout, height, autosize: true }, CONFIG)
  }, [plotly, data, layout, height])

  useEffect(() => {
    const el = ref.current
    if (!plotly || !el) return
    const observer = new ResizeObserver(() => plotly.Plots.resize(el))
    observer.observe(el)
    return () => {
      observer.disconnect()
      plotly.purge(el)
    }
  }, [plotly])

  return (
    <div className="relative w-full" style={{ height }}>
      <div ref={ref} className="h-full w-full" />
      {!plotly && <div className="absolute inset-0 flex items-center justify-center text-sm muted">Loading chart…</div>}
    </div>
  )
}
