import type { CSSProperties } from 'react'

/** Bulb colours of the garland picture. Decoration, so lamp is allowed here (D37). */
const GLOW = ['#ffc55c', '#ff6b78', '#62d6d0', '#8fb8ff', '#ffe3a3']
/** Enough lights for a 2560 px wide screen; the rest is clipped. */
const LIGHTS = Array.from({ length: 40 }, (_, i) => i)

/**
 * Fir garland with lights along the top of a header (Christmas season only, D37).
 * The picture repeats every 668 px; the lights only change opacity and scale, and
 * stand still with reduced motion. `offset` continues the pattern of a neighbour.
 */
export function Garland({ offset = 0 }: { offset?: number }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-18 overflow-hidden">
      <div
        className="absolute inset-x-0 -top-1 h-16 bg-[url(/art/garland.webp)] bg-size-[668px_64px] bg-repeat-x drop-shadow-[0_5px_6px_rgb(0_0_0/0.35)]"
        style={{ backgroundPositionX: -offset }}
      />
      {LIGHTS.map((i) => (
        <span
          key={i}
          className="garland-glow"
          style={{
            left: i * 64 + ((i * 37) % 40),
            top: 20 + ((i * 23) % 26),
            '--glow': GLOW[i % GLOW.length],
            animationDelay: `${-((i * 0.83) % 2.8)}s`,
          } as CSSProperties}
        />
      ))}
    </div>
  )
}
