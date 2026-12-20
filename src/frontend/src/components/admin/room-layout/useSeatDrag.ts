import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import type { Area, BrushTool } from './layoutChanges'

interface Position { row: number; col: number; width: number }

export interface DesignerControls {
  brush: BrushTool
  zoom: number
  fit: boolean
  selection: Area | null
  onArea: (area: Area) => void
  onEdit: (row: number, col: number) => void
  onSelect: (area: Area) => void
}

function hit(element: Element | null): Position | undefined {
  const cell = element?.closest<HTMLElement>('[data-row][data-col]')
  if (cell) return { row: Number(cell.dataset.row), col: Number(cell.dataset.col), width: Number(cell.getAttribute('aria-colspan') ?? 1) }
}

function rectangle(a: Position, b: Position): Area {
  return {
    top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col), right: Math.max(a.col + a.width, b.col + b.width) - 1,
  }
}

export function useSeatDrag(designer?: DesignerControls) {
  const start = useRef<Position | null>(null)
  const [area, setArea] = useState<Area | null>(null)
  const [hover, setHover] = useState<Area | null>(null)
  const ignoreClick = useRef(false)
  const pending = useRef<{ target: HTMLElement; run: () => void; timer: number } | null>(null)

  // Defer single paint until we can distinguish it from opening seat properties.
  const enabled = !!designer
  useEffect(() => {
    if (!enabled) return
    function flush(event: globalThis.PointerEvent | KeyboardEvent) {
      const action = pending.current
      if (!action || (event.type === 'pointerdown' && action.target.contains(event.target as Node))) return
      clearTimeout(action.timer)
      pending.current = null
      if (!('key' in event) || event.key !== 'Escape') action.run()
    }
    document.addEventListener('pointerdown', flush, true)
    document.addEventListener('keydown', flush, true)
    return () => {
      document.removeEventListener('pointerdown', flush, true)
      document.removeEventListener('keydown', flush, true)
      clearTimeout(pending.current?.timer)
    }
  }, [enabled])

  function onPointerOver(e: PointerEvent<HTMLDivElement>) {
    if (designer?.brush !== 'SWEETBOX' || e.pointerType === 'touch' || start.current) return
    const cell = hit(e.target as Element)
    setHover((old) => {
      if (!cell) return null
      if (old?.top === cell.row && old.left === cell.col) return old
      return { top: cell.row, bottom: cell.row, left: cell.col, right: cell.col }
    })
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!designer || e.button !== 0 || !e.isPrimary) return
    ignoreClick.current = false
    const first = hit(e.target as Element)
    if (!first || (e.pointerType === 'touch' && !designer.fit)) return
    setHover(null)
    start.current = first
    const cell = (e.target as Element).closest<HTMLElement>('[data-row][data-col]')!
    cell.setPointerCapture(e.pointerId)
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!start.current || !designer || !e.isPrimary) return
    const element = document.elementFromPoint(e.clientX, e.clientY)
    if (!e.currentTarget.contains(element)) return
    const end = hit(element)
    if (!end) return
    const first = start.current
    if (first.row === end.row && first.col === end.col) {
      setArea(null)
      return
    }
    const next = rectangle(first, end)
    setArea((old) => old && old.left === next.left && old.right === next.right &&
      old.top === next.top && old.bottom === next.bottom ? old : next)
  }

  function cancel() {
    start.current = null
    setArea(null)
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    if (!start.current || !designer || !e.isPrimary) return
    const element = document.elementFromPoint(e.clientX, e.clientY)
    if (!e.currentTarget.contains(element)) {
      ignoreClick.current = true
    } else {
      const end = hit(element)
      const last = end ? rectangle(start.current, end) : area
      if (last && (!end || end.row !== start.current.row || end.col !== start.current.col)) {
        ignoreClick.current = true
        designer.onArea(last)
      }
    }
    cancel()
  }

  function click(e: MouseEvent<HTMLDivElement>, button: HTMLButtonElement) {
    if (!designer) return
    if (ignoreClick.current && e.detail) {
      ignoreClick.current = false
      return
    }
    const position = hit(button)!
    const run = () => designer.onArea({
      top: position.row, bottom: position.row, left: position.col, right: position.col,
    })
    if (pending.current?.target === button) {
      clearTimeout(pending.current.timer)
      pending.current = null
      designer.onEdit(position.row, position.col)
    } else if (e.detail === 0 || designer.brush === 'SELECT') {
      run()
    } else {
      const timer = window.setTimeout(() => { pending.current = null; run() }, 260)
      pending.current = { target: button, timer, run }
    }
  }

  return {
    area: area ?? designer?.selection,
    pair: designer?.brush === 'SWEETBOX' ? area ?? hover : null,
    click,
    events: designer ? {
      onPointerOver, onPointerLeave: () => setHover(null),
      onPointerDown, onPointerMove, onPointerUp, onPointerCancel: cancel, onLostPointerCapture: cancel,
    } : {},
  }
}
