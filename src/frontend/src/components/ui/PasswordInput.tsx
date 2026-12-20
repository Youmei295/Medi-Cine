import type { ComponentPropsWithRef } from 'react'
import { Input } from './Field'

type Props = Omit<ComponentPropsWithRef<'input'>, 'type'> & {
  visible: boolean
  onToggleVisibility: () => void
}

/** Field injects the input id, validation attributes and control classes. */
export function PasswordInput({ visible, onToggleVisibility, className, ...props }: Props) {
  return (
    <div className="relative">
      <Input {...props} type={visible ? 'text' : 'password'} className={`${className ?? ''} pr-12`} />
      <button
        id={`${props.id}-toggle`}
        type="button"
        disabled={props.disabled}
        aria-controls={props.id}
        aria-label={visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
        aria-pressed={visible}
        // A pointer click keeps the input selection. Keyboard users can stay on the button.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggleVisibility}
        className="absolute right-0 bottom-0 grid size-11 place-items-center rounded-control text-dust hover:text-screen focus-visible:-outline-offset-4"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {visible ? (
            <path d="M3 3l18 18M9.5 5.4Q10.7 5 12 5c6 0 10 7 10 7s-1 1.8-2.9 3.6M6.1 7.1A19 19 0 0 0 2 12s4 7 10 7q2.2 0 4.2-1M10 10a3 3 0 0 0 4 4" />
          ) : (
            <>
              <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="3" />
            </>
          )}
        </svg>
      </button>
    </div>
  )
}
