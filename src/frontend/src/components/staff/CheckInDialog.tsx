import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button } from '../ui'

export function CheckInDialog({ title, children, busy, onClose }: {
  title: string
  children: ReactNode
  busy?: boolean
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={ref} aria-labelledby={titleId} className="m-auto max-h-[90dvh] w-[calc(100%-1rem)] max-w-4xl overflow-y-auto overscroll-contain rounded-panel border border-aisle bg-wall text-screen backdrop:bg-house/80"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}>
      <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-aisle bg-wall px-4 py-3">
        <h2 id={titleId} className="display-wide text-step-1 font-bold">{title}</h2>
        <Button size="sm" variant="secondary" disabled={busy} onClick={onClose}>Đóng</Button>
      </header>
      <div className="p-4">{children}</div>
    </dialog>
  )
}
