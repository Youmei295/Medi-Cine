import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button, type ButtonVariant } from './Button'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  description: ReactNode
  cancelLabel?: string
  confirmLabel: string
  confirmId?: string
  cancelId?: string
  confirmVariant?: ButtonVariant
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Native <dialog> opened with showModal() per DESIGN.md:
 * safe choice ("Ở lại" / cancel) is secondary and receives focus first;
 * destructive/confirm action sits next to it.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  cancelLabel = 'Huỷ',
  confirmLabel,
  confirmId,
  cancelId,
  confirmVariant = 'primary',
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      cancelRef.current?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
      className="m-auto w-[min(100%-2rem,28rem)] rounded-panel border border-aisle bg-wall shadow-float inset-shadow-edge p-6 text-screen backdrop:bg-house/80"
    >
      <h2 id={titleId} className="display-wide text-step-2 font-bold">
        {title}
      </h2>
      <div className="mt-2.5 text-dust">{description}</div>
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button
          ref={cancelRef}
          id={cancelId}
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="rounded-control border border-seat-line px-4 py-2.5 font-semibold text-screen hover:border-lamp disabled:cursor-not-allowed disabled:opacity-60"
        >
          {cancelLabel}
        </button>
        <Button id={confirmId} variant={confirmVariant} busy={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  )
}
