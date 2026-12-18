/**
 * Line drawings for empty states (D36, F8-07): outline in `seat-line`, detail in
 * `dust`, one accent in `sky`. No amber (amber marks actions). Decorative only;
 * the empty state's heading and sentence carry the meaning.
 */
export type EmptyKind = 'tickets' | 'bell' | 'search' | 'reviews' | 'schedule' | 'film' | 'promotion' | 'seats'

const STROKE = { fill: 'none', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

function Drawing({ kind }: { kind: EmptyKind }) {
  switch (kind) {
    case 'tickets':
      return (
        <>
          <path {...STROKE} className="stroke-seat-line" d="M30 30h52v10a7 7 0 0 0 0 14v10H30V54a7 7 0 0 0 0-14z" transform="rotate(-8 56 47)" />
          <path {...STROKE} className="stroke-dust" d="M38 34h52v10a7 7 0 0 0 0 14v10H38V58a7 7 0 0 0 0-14z" />
          <path {...STROKE} className="stroke-dust" strokeDasharray="3 4" d="M74 36v30" />
          <path {...STROKE} className="stroke-sky" d="m56 44 2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z" />
        </>
      )
    case 'bell':
      return (
        <>
          <path {...STROKE} className="stroke-seat-line" d="M42 66V48a18 18 0 0 1 36 0v18l6 6H36z" />
          <path {...STROKE} className="stroke-dust" d="M54 78a6 6 0 0 0 12 0M60 24v6" />
          <circle cx="80" cy="34" r="6" className="fill-sky/20 stroke-sky" strokeWidth="2" />
        </>
      )
    case 'search':
      return (
        <>
          <path {...STROKE} className="stroke-seat-line" d="M24 28h56v40H24zM24 38h56M24 58h56M36 28v40M68 28v40" />
          <circle cx="70" cy="60" r="14" className="fill-house stroke-dust" strokeWidth="2.5" />
          <path {...STROKE} className="stroke-sky" strokeWidth="3" d="m80 70 12 12" />
        </>
      )
    case 'reviews':
      return (
        <>
          <path {...STROKE} className="stroke-seat-line" d="M26 26h68v40H56l-14 12V66H26z" />
          {[42, 60, 78].map((x, i) => (
            <path
              key={x}
              {...STROKE}
              className={i === 0 ? 'stroke-sky' : 'stroke-dust'}
              d={`m${x} 38 2.4 5 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z`}
            />
          ))}
        </>
      )
    case 'schedule':
      return (
        <>
          <path {...STROKE} className="stroke-seat-line" d="M24 28h60v52H24zM24 40h60M38 22v12M70 22v12" />
          <path {...STROKE} className="stroke-dust" d="M34 52h8M50 52h8M34 64h8M50 64h8" />
          <circle cx="82" cy="72" r="14" className="fill-house stroke-sky" strokeWidth="2" />
          <path {...STROKE} className="stroke-sky" d="M82 64v8l5 3" />
        </>
      )
    case 'seats':
      return (
        <>
          <path {...STROKE} className="stroke-sky" d="M26 24c22-8 46-8 68 0" />
          {[34, 52, 70].map((x) => (
            <path key={`a${x}`} {...STROKE} className="stroke-seat-line" d={`M${x} 50v-8a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8M${x - 2} 50h20v6h-20z`} />
          ))}
          {[34, 52, 70].map((x) => (
            <path key={`b${x}`} {...STROKE} className="stroke-dust" d={`M${x} 76v-8a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8M${x - 2} 76h20v6h-20z`} />
          ))}
        </>
      )
    case 'promotion':
      return (
        <>
          <path {...STROKE} className="stroke-seat-line" d="M28 54 58 24h30v30L58 84z" />
          <circle cx="76" cy="36" r="4" className="stroke-dust" strokeWidth="2" fill="none" />
          <path {...STROKE} className="stroke-sky" d="m50 66 16-16M51 52h.01M65 64h.01" strokeWidth="3" />
        </>
      )
    case 'film':
    default:
      return (
        <>
          <path {...STROKE} className="stroke-seat-line" d="M26 34h68v46H26zM26 34l8-12 12 12M46 22l12 12M58 22l12 12M70 22l12 12M82 22l12 12" />
          <path {...STROKE} className="stroke-dust" d="M40 50h40M40 62h26" />
          <circle cx="84" cy="66" r="5" className="fill-sky/20 stroke-sky" strokeWidth="2" />
        </>
      )
  }
}

export function EmptyIllustration({ kind, className = 'h-24 w-30' }: { kind: EmptyKind; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 120 96" className={`shrink-0 ${className}`}>
      <Drawing kind={kind} />
    </svg>
  )
}
