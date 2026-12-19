import { isChristmasSeason } from '../../lib/season'

/** The film ribbon crosses the capsule from the reel to the play sign. */
const RIBBON = 'M66 82C114 82 96 18 144 18'
/** Centres of the reel's four windows. */
const WINDOWS = [[50, 34], [50, 66], [34, 50], [66, 50]]

/** Gaps show the surface behind: set `--logo-back` when the logo does not sit on `house`. */
const BACK_FILL = 'fill-(--logo-back,var(--color-house))'

/**
 * MEDI-CINE mark (D38): a two-part capsule, for the name that sounds like
 * "medicine", holding a film reel and a ribbon of film. In the Christmas season
 * the ribbon is a candy cane, the reel a snowflake, and a Santa hat sits on top.
 * Decorative: always next to the name.
 */
export function LogoMark({ className = 'h-7', christmas = false }: { className?: string; christmas?: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 220 100" className={`aspect-[11/5] w-auto shrink-0 overflow-visible ${className}`} fill="none">
      <path d="M100 8H50a42 42 0 0 0 0 84H66M110 92H170a42 42 0 0 0 0-84H144" className="stroke-screen" strokeWidth="8" />
      <g className="logo-reel origin-[50px_50px] motion-safe:group-hover/logo:animate-reel-turn">
        <circle cx="50" cy="50" r="30" className={christmas ? 'fill-snow' : 'fill-lamp'} />
        {christmas ? (
          <path
            d="M50 26V74M44 31l6 6 6-6M44 69l6-6 6 6M29.2 38l41.6 24M30.5 45.7l8.2-2.2-2.2-8.2M69.5 54.3l-8.2 2.2 2.2 8.2M29.2 62l41.6-24M36.5 64.7l2.2-8.2-8.2-2.2M63.5 35.3l-2.2 8.2 8.2 2.2"
            className="stroke-aisle"
            strokeWidth="4.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <>
            {WINDOWS.map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="7.4" className={BACK_FILL} />)}
            <circle cx="50" cy="50" r="3.6" className={BACK_FILL} />
          </>
        )}
      </g>
      <path d={RIBBON} className="stroke-(--logo-back,var(--color-house))" strokeWidth="37" />
      <path d={RIBBON} className="stroke-berry" strokeWidth="28" />
      {christmas ? (
        <path d={RIBBON} className="stroke-snow" strokeWidth="28" strokeDasharray="8 11" />
      ) : (
        <>
          {/* Film holes: a dashed band with the ribbon's middle painted back over it. */}
          <path d={RIBBON} className="stroke-snow" strokeWidth="22" strokeDasharray="5 6" />
          <path d={RIBBON} className="stroke-berry" strokeWidth="12" />
        </>
      )}
      <path d="M158 35L182.3 50L158 65Z" className={christmas ? 'fill-lamp stroke-lamp' : 'fill-screen stroke-screen'} strokeWidth="4.5" strokeLinejoin="round" />
      {christmas && (
        <g transform="translate(38 12) rotate(-22) scale(.135)">
          <SantaHat />
        </g>
      )}
    </svg>
  )
}

/** Drawn around the middle of its fur band, 432 wide: place and scale it with a `<g>`. */
export function SantaHat() {
  return (
    <>
      <path d="M-178-44C-150-230-30-330 92-304 190-282 262-190 286-92 226-140 190-158 168-150 188-110 190-80 186-44Z" className="fill-berry" />
      <path d="M-60-60C-40-170 20-240 110-262 60-190 60-120 76-60Z" className="fill-berry-deep" opacity=".55" />
      <rect x="-214" y="-72" width="432" height="104" rx="52" className="fill-snow" />
      <circle cx="290" cy="-66" r="62" className="fill-snow" />
    </>
  )
}

/** The mark and the name. Put it inside a link; the link text stays "MEDI-CINE". */
export function Logo({ markClassName, christmas = isChristmasSeason() }: { markClassName?: string; christmas?: boolean }) {
  return (
    <span className="group/logo inline-flex items-center gap-2.5">
      <LogoMark className={markClassName} christmas={christmas} />
      <span>
        MEDI<span className="text-lamp">-</span>CINE
      </span>
    </span>
  )
}
