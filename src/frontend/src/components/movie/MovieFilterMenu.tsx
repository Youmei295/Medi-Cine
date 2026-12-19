import { useEffect, useRef, type ReactNode } from 'react'

export function MovieFilterOption({ label, count, selected, onClick }: {
  label: string
  count?: number | string
  selected: boolean
  onClick: () => void
}) {
  return (
    <button type="button" aria-pressed={selected} onClick={onClick}
      className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-control px-2 text-left text-caption hover:bg-house/60 focus-visible:outline-offset-[-2px] aria-pressed:bg-lamp/10 aria-pressed:text-lamp disabled:cursor-default">
      <span className="min-w-0 flex-1 wrap-break-word">{label}</span>
      {count !== undefined && <span className="tabular text-dust">({count})</span>}
      {selected && <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0"><path d="m5 12 4 4L19 6" /></svg>}
    </button>
  )
}

/** Native disclosure keeps keyboard activation; Escape and outside clicks dismiss it. */
const PANEL_ALIGNMENT = {
  start: 'left-0',
  end: 'right-0',
  'end-on-mobile': 'right-0 sm:left-0 sm:right-auto',
}

export default function MovieFilterMenu({ label, triggerLabel, count = 0, align = 'start', hint = 'Chọn nhiều', children }: {
  label: string
  triggerLabel?: string
  count?: number
  align?: keyof typeof PANEL_ALIGNMENT
  hint?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) ref.current?.removeAttribute('open')
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !ref.current?.open) return
      ref.current.removeAttribute('open')
      ref.current.querySelector('summary')?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  // tabIndex: plain text (and, in Safari, a button) takes no focus when clicked. The menu takes it instead,
  // or the focus would go to the page and the menu would close before the click counts.
  return (
    <details ref={ref} name="movie-filter" tabIndex={-1} className="group relative min-w-0 outline-none"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.removeAttribute('open')
      }}>
      <summary aria-label={triggerLabel ? `${label}, ${triggerLabel}` : undefined}
        className={`flex h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-control border px-3 text-caption transition-colors hover:border-dust [&::-webkit-details-marker]:hidden ${count ? 'border-lamp/60 bg-lamp/5 text-lamp' : 'border-seat-line bg-house text-screen'}`}>
        <span className="flex items-center gap-2">{triggerLabel ?? label}{count > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-lamp px-1 text-caption font-bold text-house">{count}</span>}</span>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0 transition-transform group-open:rotate-180"><path d="m6 9 6 6 6-6" /></svg>
      </summary>
      <div className={`absolute top-full z-20 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-panel border border-seat-line bg-wall p-3 shadow-float inset-shadow-edge ${PANEL_ALIGNMENT[align]}`}>
        <p className="mb-2 px-2 text-caption text-dust">{label} · {hint}</p>
        {children}
      </div>
    </details>
  )
}
