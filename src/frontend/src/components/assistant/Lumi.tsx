import { isChristmasSeason } from '../../lib/season'

/** Each picture has a meaning: Lumi changes its arm and the little screen on its belly. */
export type LumiMood = 'idle' | 'wave' | 'think' | 'happy' | 'calm' | 'oops'

/**
 * Lumi, the usher who listens (D37): the capsule of our logo in a cinema coat. Every frame is the
 * same square canvas with the same body, so they swap without a jump, and the Santa hat of the
 * Christmas season fits them all. Set the size with a width; about a fifth of it is empty margin.
 * Decorative: whatever it stands next to says the same in words.
 */
export function Lumi({ mood, className = '' }: { mood: LumiMood; className?: string }) {
  const frame = 'absolute inset-0 size-full'
  return (
    <span aria-hidden="true" data-lumi={mood} className={`pointer-events-none relative block aspect-square shrink-0 ${className}`}>
      <img src="/art/lumi-idle.webp" alt="" width={400} height={400} draggable={false} className={`${frame} ${mood === 'idle' ? '' : 'lumi-rest'}`} />
      {mood !== 'idle' && (
        <img key={mood} src={`/art/lumi-${mood}.webp`} alt="" width={400} height={400} draggable={false} className={`${frame} lumi-mood`} />
      )}
      {isChristmasSeason() && <img src="/art/lumi-hat.webp" alt="" width={400} height={400} draggable={false} className={frame} />}
    </span>
  )
}
