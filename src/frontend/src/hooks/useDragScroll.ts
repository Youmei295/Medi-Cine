import { useEffect, type RefObject } from 'react'

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** How long a rail rests on one step before it moves by itself. */
const STEP_MS = 5200

/**
 * A row that scrolls sideways can also be dragged with the mouse, with a little glide
 * afterwards. With `drift` it steps to the next item by itself while it is on screen: it
 * waits under the pointer or keyboard focus, and stops for good once the visitor drags,
 * touches or wheels it. Touch and trackpad scrolling stay native.
 */
export function useDragScroll(ref: RefObject<HTMLElement | null>, drift: boolean) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let dragging = false
    let start = 0
    let from = 0
    let moved = 0
    let last = 0
    let speed = 0
    let frame = 0

    const down = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return
      cancelAnimationFrame(frame)
      dragging = true
      moved = speed = 0
      start = last = event.clientX
      from = el.scrollLeft
    }
    const move = (event: PointerEvent) => {
      if (!dragging) return
      const distance = event.clientX - start
      moved = Math.max(moved, Math.abs(distance))
      if (moved <= 4) return
      el.dataset.dragging = ''
      el.scrollLeft = from - distance
      speed = last - event.clientX
      last = event.clientX
    }
    const up = () => {
      if (!dragging) return
      dragging = false
      speed = reducedMotion() ? 0 : Math.max(-18, Math.min(18, speed))
      const glide = () => {
        if (Math.abs(speed) < 0.5) {
          delete el.dataset.dragging
          return
        }
        el.scrollLeft += speed
        speed *= 0.93
        frame = requestAnimationFrame(glide)
      }
      glide()
    }
    // A drag that ends on a poster must not open it.
    const click = (event: MouseEvent) => {
      if (moved <= 4) return
      event.preventDefault()
      event.stopPropagation()
      moved = 0
    }
    const noGhost = (event: DragEvent) => event.preventDefault()

    el.addEventListener('pointerdown', down)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    el.addEventListener('click', click, true)
    el.addEventListener('dragstart', noGhost)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('pointerdown', down)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      el.removeEventListener('click', click, true)
      el.removeEventListener('dragstart', noGhost)
    }
  }, [ref])

  useEffect(() => {
    const el = ref.current
    if (!el || !drift || reducedMotion()) return
    let visible = false
    let taken = false
    const take = () => {
      taken = true
    }
    const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting }, { threshold: 0.6 })
    seen.observe(el)
    el.addEventListener('pointerdown', take)
    el.addEventListener('wheel', take, { passive: true })
    const timer = window.setInterval(() => {
      if (!visible || taken || document.hidden || el.matches(':hover') || el.contains(document.activeElement)) return
      const [first, second] = el.children
      if (!first || !second) return
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4
      const width = second.getBoundingClientRect().left - first.getBoundingClientRect().left
      el.scrollTo({ left: atEnd ? 0 : el.scrollLeft + width, behavior: 'smooth' })
    }, STEP_MS)
    return () => {
      window.clearInterval(timer)
      seen.disconnect()
      el.removeEventListener('pointerdown', take)
      el.removeEventListener('wheel', take)
    }
  }, [ref, drift])
}
