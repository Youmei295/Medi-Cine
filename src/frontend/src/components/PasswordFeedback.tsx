/** Live length bar showing progress toward the server's minimum password length. */
export function PasswordLengthMeter({ length, min = 12 }: { length: number; min?: number }) {
  if (length === 0) return null
  const met = length >= min
  const pct = Math.min(100, Math.round((length / min) * 100))

  return (
    <div className="mt-2" aria-live="polite">
      <div className="h-1 w-full overflow-hidden rounded-full bg-aisle">
        <div
          className={`h-full rounded-full transition-[width,background-color] duration-200 ease-(--ease-enter) ${
            met ? 'bg-moss' : 'bg-sky'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className={`mt-1.5 text-caption tabular ${met ? 'text-moss' : 'text-dust'}`}>
        {met ? `Đã đủ độ dài tối thiểu (${length} ký tự).` : `Đang có ${length}/${min} ký tự tối thiểu.`}
      </p>
    </div>
  )
}

/** Subtle reminder when Caps Lock is active on a password field. */
export function CapsLockHint({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <p role="status" className="mt-1.5 inline-flex items-center gap-1.5 text-caption text-sky">
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 2.5 3 8h3v3h4V8h3L8 2.5Z" />
        <path d="M6 13.5h4" />
      </svg>
      <span>Đang bật Caps Lock.</span>
    </p>
  )
}
