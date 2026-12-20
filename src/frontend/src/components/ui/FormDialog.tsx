import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from './Button'
import { ConfirmDialog } from './ConfirmDialog'

interface FormDialogProps {
  title: string
  children: ReactNode
  width?: 'medium' | 'wide' | 'large'
  busy?: boolean
  closeId?: string
  cancelId?: string
  submitId?: string
  submitLabel?: string
  submitDisabled?: boolean
  readOnly?: boolean
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void
  onClose: () => void
}

export function FormDialog({
  title, children, width = 'medium', busy, closeId, cancelId, submitId, submitLabel,
  submitDisabled, readOnly, onSubmit, onClose,
}: FormDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [changed, setChanged] = useState(false)
  const [discard, setDiscard] = useState(false)

  useLayoutEffect(() => {
    const element = dialog.current!
    const trigger = document.activeElement
    const root = document.documentElement
    const overflow = root.style.overflow
    root.style.overflow = 'hidden'
    element.showModal()
    return () => {
      element.close()
      root.style.overflow = overflow
      // A discard confirmation can still be modal until React removes both dialogs.
      queueMicrotask(() => {
        if (trigger instanceof HTMLElement && trigger.isConnected && !document.querySelector('dialog:modal')) {
          trigger.focus({ preventScroll: true })
        }
      })
    }
  }, [])

  function close() {
    if (busy && !readOnly) return
    if (!readOnly && changed) setDiscard(true)
    else onClose()
  }

  return (
    <>
      <dialog
        ref={dialog}
        data-unsaved={(!readOnly && changed) || undefined}
        aria-labelledby={titleId}
        onCancel={(event) => { event.preventDefault(); close() }}
        className={`m-auto max-h-[94dvh] w-[calc(100%-1rem)] overflow-hidden rounded-panel border border-aisle bg-wall text-screen shadow-float inset-shadow-edge backdrop:bg-house/80 sm:max-h-[90dvh] sm:w-[calc(100%-3rem)] ${width === 'large' ? 'max-w-[62rem]' : width === 'wide' ? 'max-w-[56rem]' : 'max-w-[40rem]'}`}
      >
        <form
          noValidate
          className="flex max-h-[inherit] flex-col"
          onSubmit={onSubmit ?? ((event) => event.preventDefault())}
          onChange={() => { setChanged(true) }}
          onClick={(event) => {
            // Custom controls can update the form without emitting a change event.
            if ((event.target as Element).closest('button[aria-pressed], button[data-form-change]')) setChanged(true)
          }}
        >
          <header className="flex items-center justify-between gap-3 border-b border-aisle px-4 py-3 sm:px-6">
            <h2 id={titleId} className="line-clamp-2 wrap-anywhere display-wide text-step-1 font-bold">{title}</h2>
            <Button id={closeId} variant="ghost" aria-label="Đóng biểu mẫu" disabled={busy && !readOnly}
              className="shrink-0" onClick={close}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M4 4l12 12M16 4L4 16" />
              </svg>
            </Button>
          </header>
          <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
            {children}
          </div>
          <footer className="flex flex-wrap justify-end gap-3 border-t border-aisle px-4 py-3 sm:px-6">
            <Button id={cancelId} variant="secondary" disabled={busy && !readOnly} onClick={close}>
              {readOnly ? 'Đóng' : 'Huỷ'}
            </Button>
            {onSubmit && <Button id={submitId} type="submit" disabled={submitDisabled} busy={busy}
              busyLabel={readOnly ? 'Đang tra cứu…' : 'Đang lưu…'}>{submitLabel}</Button>}
          </footer>
        </form>
      </dialog>
      <ConfirmDialog open={discard} title="Bỏ thay đổi chưa lưu?"
        description="Nếu đóng biểu mẫu, bạn sẽ mất các thay đổi vừa nhập."
        cancelLabel="Tiếp tục chỉnh sửa" confirmLabel="Bỏ thay đổi" confirmVariant="danger"
        onCancel={() => setDiscard(false)} onConfirm={onClose} />
    </>
  )
}
