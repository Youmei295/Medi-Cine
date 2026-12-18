import { isChristmasSeason } from '../../lib/season'
import { Snow } from '../season/Snow'

/**
 * One night sky behind the whole app (D37): the Milky Way panorama graded to the
 * project teal, with a veil that keeps text on it readable. It sits behind every
 * page, so pages only add light, never a block of background colour.
 * In season snow falls in front of the sky and behind everything else; `snow` is its density.
 * Photograph: ESO/S. Brunier, CC BY 4.0 (credited in the footer).
 */
export function SkyBackdrop({ snow = 1 }: { snow?: number }) {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-20 overflow-hidden">
      <div className="sky-drift absolute inset-[-36%_-42%] -rotate-11 bg-[url(/art/sky.webp)] bg-cover bg-[50%_44%] opacity-60" />
      <div className="absolute inset-0 bg-[radial-gradient(120%_80%_at_80%_0,rgb(11_26_28/0.1),rgb(11_26_28/0.55))]" />
      {isChristmasSeason() && <Snow density={snow} />}
    </div>
  )
}
