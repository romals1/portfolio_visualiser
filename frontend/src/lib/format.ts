const moneyFormats = new Map<string, Intl.NumberFormat>()

/** $12,345.67 for USD, A$12,345.67 for AUD. */
export function money(value: number, currency: string, opts: { sign?: boolean; compact?: boolean } = {}): string {
  if (!Number.isFinite(value)) return '—'
  const key = `${currency}|${opts.compact ? 'c' : ''}`
  let fmt = moneyFormats.get(key)
  if (!fmt) {
    // en-US + symbol: USD shows as $ and AUD as A$, so mixed-currency tables stay unambiguous.
    fmt = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      currencyDisplay: 'symbol',
      ...(opts.compact
        ? { notation: 'compact', maximumFractionDigits: 1 }
        : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    })
    moneyFormats.set(key, fmt)
  }
  const text = fmt.format(Math.abs(value) < 0.005 ? 0 : value)
  if (opts.sign && value >= 0.005) return `+${text}`
  return text
}

export function currencyPrefix(currency: string): string {
  return currency === 'AUD' ? 'A$' : currency === 'USD' ? 'US$' : `${currency} `
}

export function percent(value: number | null | undefined, opts: { sign?: boolean; digits?: number } = {}): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const digits = opts.digits ?? 2
  const text = `${(value * 100).toFixed(digits)}%`
  if (opts.sign !== false && value * 100 >= 0.5 * 10 ** -digits) return `+${text}`
  return text.replace(/^-0\.0+%$/, '0.00%')
}

export function number(value: number, maxDigits = 4): string {
  return new Intl.NumberFormat('en-AU', { maximumFractionDigits: maxDigits }).format(value)
}

/** Tailwind classes for gain / loss text. Always paired with a +/- sign, never colour alone. */
export function tone(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || Math.abs(value) < 1e-9) return ''
  return value > 0 ? 'text-gain' : 'text-loss'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** '2026-12-18' -> 'Fri 18 Dec' (or with year). */
export function shortDate(date: string, withYear = false): string {
  const d = new Date(`${date}T00:00:00Z`)
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]
  return `${day} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ''}`
}

export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return ''
  const minutes = Math.round((now - Date.parse(iso)) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}

/** Today's date in the browser's time zone, YYYY-MM-DD. */
export function localToday(now = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}
