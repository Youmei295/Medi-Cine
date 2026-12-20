import type { CSSProperties } from 'react'

/** Fairy lights, warm with a red one now and then. Decoration, so lamp is allowed here (D37). */
const GLOW = ['#ffc55c', '#ffe3a3', '#ffb35c', '#ff6b78', '#ffd98a']
/** The picture (3840 x 400, four swags) as drawn here. */
const TILE = { width: 730, height: 76 }
const SWAG = TILE.width / 4
/** Enough lights for a 2560 px wide screen; the rest is clipped. Three to a swag. */
const LIGHTS = Array.from({ length: 45 }, (_, i) => {
  const along = (i % 3) * 0.3 + 0.2 + ((i * 37) % 10) / 100
  // A swag hangs lowest in its middle, and the lights hang with it.
  return { left: (Math.floor(i / 3) - 0.1) * SWAG + along * SWAG, top: 9 + 70 * along * (1 - along) + ((i * 23) % 9) }
})

/**
 * Fir garland with lights along the top of a header (Christmas season only, D37).
 * The lights only change opacity and scale, and stand still with reduced motion.
 * `offset` continues the pattern of a neighbour.
 */
export function Garland({ offset = 0 }: { offset?: number }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-18 overflow-hidden">
      <div
        className="absolute inset-x-0 -top-1 h-19 bg-[url(/art/garland.webp)] bg-repeat-x drop-shadow-[0_5px_6px_rgb(0_0_0/0.35)]"
        style={{ backgroundPositionX: -offset, backgroundSize: `${TILE.width}px ${TILE.height}px` }}
      />
      {LIGHTS.map(({ left, top }, i) => (
        <span
          key={i}
          className="garland-glow"
          style={{ left: left - (offset % SWAG), top, '--glow': GLOW[i % GLOW.length], animationDelay: `${-((i * 0.83) % 2.8)}s` } as CSSProperties}
        />
      ))}
    </div>
  )
}
