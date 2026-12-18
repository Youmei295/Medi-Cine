/** What Lumi shows inside the glass: its only face, so every picture has a meaning. */
export type LumiMood = 'idle' | 'think' | 'happy' | 'calm' | 'sad'

/**
 * Lumi, the usher who listens (D37): the capsule of our logo in a cinema coat. The pictures line
 * up, so a new mood fades in over the resting one and only the glass seems to change.
 * Decorative: whatever it stands next to says the same in words.
 */
export function Lumi({ mood, className = '' }: { mood: LumiMood; className?: string }) {
  return (
    <span aria-hidden="true" data-lumi={mood} className={`relative block aspect-[143/160] shrink-0 ${className}`}>
      <img src="/art/lumi-idle.webp" alt="" width={286} height={320} draggable={false} className="size-full" />
      {mood !== 'idle' && (
        <img key={mood} src={`/art/lumi-${mood}.webp`} alt="" width={286} height={320} draggable={false} className="lumi-mood absolute inset-0 size-full" />
      )}
    </span>
  )
}
