import {
  cloneElement,
  type AriaAttributes,
  type ComponentPropsWithRef,
  type ReactElement,
  type SelectHTMLAttributes,
} from 'react'

export interface FieldProps {
  id: string
  label: string
  hint?: string
  error?: string
  required?: boolean
  children: ReactElement<{
    id?: string
    'aria-describedby'?: string
    'aria-invalid'?: AriaAttributes['aria-invalid']
    'aria-required'?: AriaAttributes['aria-required']
    className?: string
    required?: boolean
  }>
}

const CONTROL_BASE =
  'mt-1.5 w-full rounded-control border bg-house px-3.5 text-screen placeholder:text-dust/70 disabled:bg-aisle/50 disabled:text-dust disabled:cursor-not-allowed ' +
  '[#admin-main_&]:focus-within:border-lamp [#admin-main_&]:open:border-lamp [#admin-main_&]:focus-visible:outline-hidden'

/** Label above, hint and `velvet` error below, wired with aria-invalid + aria-describedby. */
export function Field({ id: fieldId, label, hint, error, required, children }: FieldProps) {
  const id = children.props.id ?? fieldId
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const descriptions = new Set(children.props['aria-describedby']?.match(/\S+/g))
  // This wrapper owns these IDs and only references them while their text is rendered.
  descriptions.delete(hintId)
  descriptions.delete(errorId)
  if (hint) descriptions.add(hintId)
  if (error) descriptions.add(errorId)
  const isRequired = required || children.props.required
  const isInvalid = error ? true : children.props['aria-invalid']
  const border = error ? 'border-velvet' : 'border-seat-line'
  const existingClass = children.props.className ?? ''

  const control = cloneElement(children, {
    id,
    required: isRequired,
    'aria-required': isRequired ? true : children.props['aria-required'],
    'aria-invalid': isInvalid,
    'aria-describedby': [...descriptions].join(' ') || undefined,
    className: `${CONTROL_BASE} ${border} ${existingClass}`.trim(),
  })

  return (
    <div>
      <label htmlFor={id} className="block font-semibold text-screen">
        {label}
        {isRequired && (
          <span aria-hidden="true" className="ml-1 text-velvet">
            *
          </span>
        )}
      </label>
      {control}
      {hint && (
        <p id={hintId} className="mt-1.5 wrap-anywhere text-caption text-dust">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1.5 wrap-anywhere text-caption text-velvet">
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

export function Textarea({ className = '', rows = 3, ...props }: ComponentPropsWithRef<'textarea'>) {
  return <textarea rows={rows} className={`py-2.5 ${className}`.trim()} {...props} />
}
