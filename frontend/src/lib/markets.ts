import type { SymbolMeta } from './types'

/** Markets a trade can be on. `exchange` on a trade is one of these keys. */
export const MARKETS: Record<string, { currency: string; timezone: string }> = {
  US: { currency: 'USD', timezone: 'America/New_York' },
  ASX: { currency: 'AUD', timezone: 'Australia/Sydney' },
}
export const EXCHANGES = Object.keys(MARKETS)

export function defaultCurrency(exchange: string): string {
  return MARKETS[exchange.toUpperCase()]?.currency ?? 'USD'
}

/** Ticker + market -> Yahoo symbol. Keep in step with public.price_symbol() in supabase/migrations. */
export function priceSymbol(ticker: string, exchange: string): string {
  const t = ticker.trim().toUpperCase()
  if (exchange.toUpperCase() === 'ASX') return `${t}.AX`
  return t.replace(/[. ]/g, '-')
}

/** Yahoo symbol quoting one unit of `currency` in USD, e.g. AUDUSD=X. FX is converted via USD. */
export function usdRateSymbol(currency: string): string | null {
  return currency === 'USD' ? null : `${currency}USD=X`
}

/** Best guess of a symbol's currency before Yahoo has told us. */
export function guessCurrency(symbol: string): string {
  return symbol.endsWith('.AX') || symbol.startsWith('^AX') ? 'AUD' : 'USD'
}

function guessTimezone(symbol: string): string {
  if (symbol.endsWith('=X')) return 'Europe/London'
  if (symbol.endsWith('.AX') || symbol.startsWith('^AX')) return 'Australia/Sydney'
  return 'America/New_York'
}

/** Regular sessions, in minutes after local midnight. `pad`: minutes after the close until Yahoo's daily bar is final. */
const SESSIONS: Record<string, { open: number; close: number; pad: number; liveEvery: number }> = {
  'America/New_York': { open: 9 * 60 + 30, close: 16 * 60, pad: 20, liveEvery: 5 },
  'Australia/Sydney': { open: 10 * 60, close: 16 * 60 + 12, pad: 20, liveEvery: 5 },
}
// FX trades around the clock on weekdays; refresh hourly.
const FX_SESSION = { open: 0, close: 22 * 60, pad: 0, liveEvery: 60 }

interface Wall {
  date: string
  minutes: number
  weekday: number // 0 = Sunday
}

const formatters = new Map<string, Intl.DateTimeFormat>()
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function wallClock(at: Date, timeZone: string): Wall {
  let fmt = formatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatters.set(timeZone, fmt)
  }
  const p: Record<string, string> = {}
  for (const part of fmt.formatToParts(at)) p[part.type] = part.value
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    weekday: WEEKDAYS.indexOf(p.weekday),
  }
}

/** Calendar date of an instant in a time zone (YYYY-MM-DD). */
export function localDate(at: Date, timeZone: string): string {
  return wallClock(at, timeZone).date
}

function previousDay(date: string): { date: string; weekday: number } {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay() }
}

const isWeekday = (weekday: number) => weekday >= 1 && weekday <= 5

/** Is the symbol's market in its regular session (plus the settle pad)? Weekends only; holidays are ignored. */
export function isMarketOpen(symbol: string, timezone: string | null, now: Date): boolean {
  const tz = timezone ?? guessTimezone(symbol)
  const session = symbol.endsWith('=X') ? FX_SESSION : SESSIONS[tz]
  if (!session) return false
  const w = wallClock(now, tz)
  return isWeekday(w.weekday) && w.minutes >= session.open && w.minutes < session.close + session.pad
}

/**
 * Could Yahoo have bars this symbol's cache lacks? True while its market is open (at most
 * every few minutes) or when a session has closed since the last fetch.
 */
export function isStale(symbol: string, meta: SymbolMeta | undefined, now: Date): boolean {
  if (!meta?.fetched_at) return true
  const fetched = new Date(meta.fetched_at)
  const ageMinutes = (now.getTime() - fetched.getTime()) / 60_000
  if (meta.error) return ageMinutes > 24 * 60
  const tz = meta.timezone ?? guessTimezone(symbol)
  const session = symbol.endsWith('=X') ? FX_SESSION : SESSIONS[tz]
  if (!session) return ageMinutes > 60
  if (ageMinutes < Math.min(5, session.liveEvery)) return false

  const nowWall = wallClock(now, tz)
  if (isWeekday(nowWall.weekday) && nowWall.minutes >= session.open && nowWall.minutes < session.close + session.pad) {
    return ageMinutes >= session.liveEvery
  }
  // Last moment the latest finished session's bar became final, in market-local wall time.
  const settle = session.close + session.pad
  let day = { date: nowWall.date, weekday: nowWall.weekday }
  if (!(isWeekday(day.weekday) && nowWall.minutes >= settle)) {
    do day = previousDay(day.date)
    while (!isWeekday(day.weekday))
  }
  const fetchedWall = wallClock(fetched, tz)
  return fetchedWall.date < day.date || (fetchedWall.date === day.date && fetchedWall.minutes < settle)
}
