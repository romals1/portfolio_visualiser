import { useCallback, useEffect, useState } from 'react'

/** useState persisted to localStorage as JSON. `valid` guards against stale or hand-edited values. */
export function useStoredState<T>(key: string, initial: T, valid: (v: unknown) => v is T = (v): v is T => v !== undefined) {
  const [value, setValue] = useState<T>(() => {
    let raw: string | null = null
    try {
      raw = localStorage.getItem(key)
      if (raw === null) return initial
      const parsed: unknown = JSON.parse(raw)
      return valid(parsed) ? parsed : initial
    } catch {
      // v1 stored some values as bare strings (e.g. display_currency = USD)
      return valid(raw) ? raw : initial
    }
  })
  const set = useCallback(
    (next: T) => {
      setValue(next)
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        // storage disabled: keep it in memory only
      }
    },
    [key],
  )
  return [value, set] as const
}

export const oneOf =
  <T extends string>(...options: T[]) =>
  (v: unknown): v is T =>
    typeof v === 'string' && (options as string[]).includes(v)

export type Theme = 'light' | 'dark'

const systemTheme = (): Theme => (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')

/** Explicit choice in localStorage 'theme' (same key as v1), otherwise the system setting. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('theme')
    return saved === 'dark' || saved === 'light' ? saved : systemTheme()
  })
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }, [theme])
  useEffect(() => {
    if (localStorage.getItem('theme')) return
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    const onChange = () => setTheme(systemTheme())
    mq?.addEventListener('change', onChange)
    return () => mq?.removeEventListener('change', onChange)
  }, [])
  const toggle = useCallback(() => {
    setTheme((t) => {
      const next = t === 'dark' ? 'light' : 'dark'
      localStorage.setItem('theme', next)
      return next
    })
  }, [])
  return { theme, toggle }
}
