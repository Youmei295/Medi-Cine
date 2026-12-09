import {
  cloneElement,
  type ComponentPropsWithRef,
  type ReactElement,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'

export interface FieldProps {
  id: string
  label: string
  hint?: string
  error?: string
  required?: boolean
  children: ReactElement<{
    id?: string
    'aria-invalid'?: boolean
    'aria-describedby'?: string
    className?: string
  }>
}

const CONTROL_BASE =
  'mt-1.5 w-full rounded-control border bg-house px-3.5 text-screen placeholder:text-dust/70 disabled:bg-aisle/50 disabled:text-dust disabled:cursor-not-allowed'

/** Label above, hint and `velvet` error below, wired with aria-invalid + aria-describedby. */
export function Field({ id, label, hint, error, required, children }: FieldProps) {
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const describedBy = [hint && hintId, error && errorId].filter(Boolean).join(' ') || undefined
  const border = error ? 'border-velvet' : 'border-seat-line'
  const existingClass = children.props.className ?? ''

  const control = cloneElement(children, {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
    className: `${CONTROL_BASE} ${border} ${existingClass}`.trim(),
  })

  return (
    <div>
      <label htmlFor={id} className="block font-semibold text-screen">
        {label}
        {required && (
          <span aria-hidden="true" className="ml-1 text-velvet">
            *
          </span>
        )}
      </label>
      {control}
      {hint && (
        <p id={hintId} className="mt-1.5 text-caption text-dust">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1.5 text-caption text-velvet">
          {error}
        </p>
      )}
    </div>
  )
}

// React 19: `ref` is a plain prop, so callers can focus the input (e.g. the first invalid field).
export function Input({ className = '', ...props }: ComponentPropsWithRef<'input'>) {
  return <input className={`h-11 ${className}`.trim()} {...props} />
}

export function Select({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`h-11 ${className}`.trim()} {...props} />
}

export function Textarea({ className = '', rows = 3, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={rows} className={`py-2.5 ${className}`.trim()} {...props} />
}
