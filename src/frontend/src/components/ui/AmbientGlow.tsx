/**
 * Page-top light (D36, after Pathé): the movie's still, blurred and saturated,
 * fading into the house colour, so a page takes on the film's colour. Without a
 * still it is a soft teal glow. Decorative only; the parent must be
 * `relative isolate` so the glow sits behind the content.
 *
 * Scrim (DESIGN.md "The Scrim Rule"): the still shows at 40 % under a fade
 * that starts at 65 % `house`, so text at the top keeps 86 % `house` behind it;
 * over a worst-case white still `dust` stays 5.4:1 (computed 15/12/2026).
 */
export function AmbientGlow({ src, className = 'h-[30rem]' }: { src?: string | null; className?: string }) {
  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 top-0 -z-10 overflow-hidden ${className}`}>
      {src ? (
        <img src={src} alt="" className="size-full scale-125 object-cover opacity-40 blur-3xl saturate-150" />
      ) : (
        <div className="size-full bg-[radial-gradient(70%_90%_at_30%_0%,rgb(94_128_127/0.32),transparent_70%)]" />
      )}
      <div className="absolute inset-0 bg-linear-to-b from-house/65 via-house/80 to-house" />
    </div>
  )
}
