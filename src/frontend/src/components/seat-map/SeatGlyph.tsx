import type { SeatType } from '../../types/api'
import { SEAT_TYPE_COLOR, type SeatVisualState } from './seatVisual'

// One seat drawn in its grid box. Type is shown by SHAPE and repeated by colour (D37);
// state by fill + pattern + icon, so nothing depends on colour alone (UCS UC02, brief §5).
//   REGULAR  40x42: backrest + cushion.
//   VIP      40x42: taller backrest with a diamond mark.
//   SWEETBOX 88x42: one couple sofa with armrests, across two columns and the gap.

const line = (type: SeatType) => `color-mix(in srgb, ${SEAT_TYPE_COLOR[type]} 50%, white)`

function paint(type: SeatType, state: SeatVisualState): { fill: string; stroke: string } {
  switch (state) {
    case 'available': return { fill: SEAT_TYPE_COLOR[type], stroke: line(type) }
    case 'selected': return { fill: 'var(--color-lamp)', stroke: 'var(--color-lamp)' }
    case 'held': return { fill: 'url(#seat-hatch)', stroke: 'var(--color-seat-line)' }
    case 'sold': return { fill: 'var(--color-house)', stroke: 'var(--color-aisle)' }
    // Dashes and no number: "a seat that exists but is closed".
    case 'off': return { fill: 'transparent', stroke: 'var(--color-seat-line)' }
  }
}

const WIDE = 88

interface Props {
  type: SeatType
  state: SeatVisualState
  label?: string
  className?: string
}

export default function SeatGlyph({ type, state, label, className }: Props) {
  const wide = type === 'SWEETBOX'
  const vip = type === 'VIP'
  const centre = wide ? WIDE / 2 : 20
  const shape = { ...paint(type, state), strokeWidth: 1.4, strokeDasharray: state === 'off' ? '3 3' : undefined }

  return (
    <svg viewBox={`0 0 ${wide ? WIDE : 40} 42`} aria-hidden="true" className={className} focusable="false">
      {wide ? (
        <>
          <rect x="7" y="3" width="74" height="17" rx="7" {...shape} />
          <rect x="9" y="16" width="70" height="22" rx="7" {...shape} />
          <rect x="1.5" y="13" width="9" height="24" rx="4.5" {...shape} />
          <rect x="77.5" y="13" width="9" height="24" rx="4.5" {...shape} />
        </>
      ) : (
        <>
          <rect x="5" y={vip ? 1 : 5} width="30" height={vip ? 18 : 14} rx="6" {...shape} />
          <rect x="3" y="16" width="34" height="22" rx="7" {...shape} />
        </>
      )}
      {vip && (state === 'available' || state === 'selected') && (
        <path d="M20 3.5l4 4.2-4 4.2-4-4.2z" className={state === 'selected' ? 'fill-house' : 'fill-screen'} />
      )}

      {/* State marks, centred on the cushion */}
      {label && (
        <text x={centre} y="27" dy="0.35em" textAnchor="middle" fontSize="14" fontWeight="600" className="tabular fill-screen">
          {label}
        </text>
      )}
      {state === 'selected' && (
        // The tick grows from its own centre (fill-box), not the svg corner.
        <path
          d={`M${centre - 7} 27l5 5 9-10`}
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="origin-center animate-seat-mark stroke-house [transform-box:fill-box]"
        />
      )}
      {state === 'held' && (
        <g strokeWidth="1.6" strokeLinecap="round" className="fill-house stroke-screen">
          <circle cx={centre} cy="27" r="7.5" />
          <path d={`M${centre} 23v4.3l2.6 1.7`} fill="none" />
        </g>
      )}
      {state === 'sold' && (
        <path d={`M${centre - 5} 22l10 10M${centre + 5} 22l-10 10`} strokeWidth="2.2" strokeLinecap="round" className="stroke-dust" />
      )}
    </svg>
  )
}

/** Shared SVG defs (hatch pattern for HELD seats). Render once per page. */
export function SeatDefs() {
  return (
    <svg width="0" height="0" aria-hidden="true" className="absolute">
      <defs>
        <pattern id="seat-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="var(--color-house)" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--color-seat-line)" strokeWidth="3" />
        </pattern>
      </defs>
    </svg>
  )
}
