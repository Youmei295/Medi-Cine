import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { Link, type LinkProps } from 'react-router'

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'
export type ButtonSize = 'md' | 'sm'

const BASE =
  'inline-flex items-center justify-center gap-2 rounded-control font-semibold transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] disabled:cursor-not-allowed disabled:active:scale-100'

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-lamp text-house hover:brightness-105 disabled:bg-aisle disabled:text-dust',
  secondary: 'border border-seat-line bg-transparent text-screen hover:border-lamp disabled:border-aisle disabled:text-dust',
  danger: 'border border-velvet bg-transparent text-velvet hover:bg-velvet/10 disabled:border-aisle disabled:text-dust',
  ghost: 'bg-transparent text-dust hover:text-screen disabled:text-dust/60',
}

const SIZES: Record<ButtonSize, string> = {
  md: 'px-5 py-3 text-step-0',
  sm: 'px-3.5 py-2 text-caption',
}

function buttonClasses(variant: ButtonVariant = 'primary', size: ButtonSize = 'md', extra = ''): string {
  return `${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${extra}`.trim()
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  busy?: boolean
  busyLabel?: string
  /** React 19 passes `ref` as a prop; it reaches the native button through `rest`. */
  ref?: Ref<HTMLButtonElement>
}

export function Button({
  variant = 'primary',
  size = 'md',
  busy = false,
  busyLabel,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={buttonClasses(variant, size, `${busy ? 'cursor-wait' : ''} ${className}`)}
      {...rest}
    >
      {busy && busyLabel ? busyLabel : children}
    </button>
  )
}

export interface LinkButtonProps extends LinkProps {
  variant?: ButtonVariant
  size?: ButtonSize
  children: ReactNode
}

export function LinkButton({ variant = 'primary', size = 'md', className = '', children, ...rest }: LinkButtonProps) {
  return (
    <Link className={buttonClasses(variant, size, className)} {...rest}>
      {children}
    </Link>
  )
}
