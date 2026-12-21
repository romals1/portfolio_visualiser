import type { ReactNode } from 'react'

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  size = 'sm',
}: {
  options: readonly { key: T; label: string }[]
  value: T
  onChange: (v: T) => void
  label: string
  size?: 'sm' | 'xs'
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg bg-black/[0.05] p-0.5 dark:bg-white/[0.08]">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          role="radio"
          aria-checked={value === o.key}
          onClick={() => onChange(o.key)}
          className={`rounded-md font-medium transition-colors ${size === 'xs' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-sm'} ${
            value === o.key
              ? 'bg-white text-[#191919] shadow-sm dark:bg-[#2a2a2a] dark:text-[#efefef]'
              : 'text-[#666666] hover:text-[#191919] dark:text-[#9c9c9c] dark:hover:text-[#efefef]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

export function Banner({ tone = 'info', children, onClose }: { tone?: 'info' | 'warn' | 'error'; children: ReactNode; onClose?: () => void }) {
  const styles = {
    info: 'border-[#257de0]/30 bg-[#257de0]/[0.06]',
    warn: 'border-[#f2a600]/40 bg-[#fbb315]/[0.10]',
    error: 'border-[#dc3c3d]/40 bg-[#dc3c3d]/[0.08]',
  }[tone]
  const icon = { info: 'ℹ', warn: '⚠', error: '⚠' }[tone]
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${styles}`}>
      <span aria-hidden="true" className="mt-px">
        {icon}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
      {onClose && (
        <button type="button" onClick={onClose} className="btn-ghost -my-1 -mr-1 px-1.5" aria-label="Dismiss">
          ✕
        </button>
      )}
    </div>
  )
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className={`card w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} shadow-xl`}>
        <div className="flex items-center justify-between border-b border-black/10 px-4 py-3 dark:border-white/10">
          <h2 className="font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="btn-ghost px-1.5" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  )
}
