import { useEffect, useRef } from 'react'

interface Flake {
  x: number
  y: number
  r: number
  phase: number
  speed: number
}

/** Soft round flake, drawn once and stamped for every flake. */
function flakeStamp(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 48
  const g = canvas.getContext('2d')!
  const soft = g.createRadialGradient(24, 24, 0, 24, 24, 24)
  soft.addColorStop(0, '#fff')
  soft.addColorStop(0.35, 'rgba(255,255,255,.85)')
  soft.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = soft
  g.fillRect(0, 0, 48, 48)
  return canvas
}

/**
 * Falling snow that fills its parent (D37). It always sits behind panels and text, rests while
 * it is off screen or the tab is hidden, and never falls with reduced motion. `density` 1 is
 * the customer's pages; where people read data or pick seats it is sparser.
 */
export function Snow({ density = 1, className = '' }: { density?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const g = canvas?.getContext('2d')
    if (!canvas || !g || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const stamp = flakeStamp()
    let width = 0
    let height = 0
    let flakes: Flake[] = []
    let frame = 0
    let last = 0
    let visible = false

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5)
      width = canvas.clientWidth
      height = canvas.clientHeight
      canvas.width = width * ratio
      canvas.height = height * ratio
      g.setTransform(ratio, 0, 0, ratio, 0, 0)
      const count = Math.round(Math.min(110, width / 14) * density)
      flakes = Array.from({ length: count }, () => ({
        x: Math.random() * width, y: Math.random() * height, r: 0.8 + Math.random() ** 2 * 3.4,
        phase: Math.random() * Math.PI * 2, speed: 0.25 + Math.random() * 0.6,
      }))
    }
    // Steps are measured in 60ths of a second, so a 144 Hz screen gets the same snowfall.
    const fall = (now: number) => {
      const step = Math.min(3, (now - last) / (1000 / 60))
      last = now
      g.clearRect(0, 0, width, height)
      for (const f of flakes) {
        f.y += f.speed * (0.6 + f.r * 0.35) * step
        f.phase += 0.008 * step
        f.x += Math.sin(f.phase) * 0.35 * step
        if (f.y > height + 6) {
          f.y = -6
          f.x = Math.random() * width
        }
        const near = f.r > 2.6 // close to the eye: large and out of focus
        const size = f.r * (near ? 5 : 3.2)
        g.globalAlpha = near ? 0.38 : 0.26 + f.r * 0.18
        g.drawImage(stamp, f.x - size / 2, f.y - size / 2, size, size)
      }
      frame = requestAnimationFrame(fall)
    }
    const sync = () => {
      cancelAnimationFrame(frame)
      if (!visible || document.hidden) return
      last = performance.now()
      frame = requestAnimationFrame(fall)
    }

    const size = new ResizeObserver(resize)
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    resize()
    size.observe(canvas)
    seen.observe(canvas)
    document.addEventListener('visibilitychange', sync)
    return () => {
      cancelAnimationFrame(frame)
      size.disconnect()
      seen.disconnect()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [density])

  return <canvas ref={ref} aria-hidden="true" data-snow className={`pointer-events-none absolute inset-0 size-full ${className}`} />
}
