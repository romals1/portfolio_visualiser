/** Chart colours and base Plotly layout, light and dark (categorical order is fixed: never cycled). */
const LIGHT = {
  surface: '#ffffff',
  ink: '#191919',
  ink2: '#666666',
  grid: '#e7e7e7',
  axis: '#c2c2c2',
  other: '#9c9c9c',
  slots: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
}

const DARK = {
  surface: '#191919',
  ink: '#efefef',
  ink2: '#9c9c9c',
  grid: '#303030',
  axis: '#474747',
  other: '#6f6f6f',
  slots: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
}

export type ChartColors = typeof LIGHT

export const chartColors = (dark: boolean): ChartColors => (dark ? DARK : LIGHT)

export function seriesColor(slot: number, c: ChartColors): string {
  return slot < 0 ? c.other : c.slots[Math.min(slot, c.slots.length - 1)]
}

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'

export function baseLayout(c: ChartColors, opts: { unit: 'money' | 'percent'; currency: string; legend: boolean; zeroLine: boolean }) {
  const yaxis =
    opts.unit === 'percent'
      ? { tickformat: '.0%', hoverformat: '+.2%' }
      : { tickprefix: opts.currency === 'AUD' ? 'A$' : '$', tickformat: '~s', hoverformat: ',.2f' }
  return {
    paper_bgcolor: c.surface,
    plot_bgcolor: c.surface,
    font: { family: FONT, size: 12, color: c.ink2 },
    margin: { l: 56, r: 12, t: opts.legend ? 32 : 8, b: 32 },
    hovermode: 'x unified',
    hoverlabel: { bgcolor: c.surface, bordercolor: c.axis, font: { family: FONT, color: c.ink, size: 12 } },
    showlegend: opts.legend,
    legend: { orientation: 'h', x: 0, xanchor: 'left', y: 1, yanchor: 'bottom', font: { color: c.ink2 }, bgcolor: 'rgba(0,0,0,0)' },
    xaxis: {
      type: 'date',
      showgrid: false,
      linecolor: c.axis,
      ticks: 'outside',
      tickcolor: c.axis,
      ticklen: 4,
      showspikes: true,
      spikemode: 'across',
      spikethickness: 1,
      spikecolor: c.axis,
      spikedash: 'solid',
      hoverformat: '%a %-d %b %Y',
    },
    yaxis: {
      gridcolor: c.grid,
      gridwidth: 1,
      zeroline: false,
      showline: false,
      ticks: '',
      automargin: true,
      ...yaxis,
    },
    shapes: opts.zeroLine
      ? [{ type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y', y0: 0, y1: 0, line: { color: c.ink2, width: 1.5, dash: 'dash' }, layer: 'below' }]
      : [],
  }
}
