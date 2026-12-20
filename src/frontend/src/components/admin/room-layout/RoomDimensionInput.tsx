import type { ComponentProps } from 'react'
import { Input } from '../../ui'

interface Props extends Omit<ComponentProps<'input'>, 'name' | 'value' | 'onChange'> {
  name: 'rowCount' | 'columnCount'
  value: string
  onValueChange: (value: string) => void
}

export default function RoomDimensionInput({ name, value, onValueChange, className, ...props }: Props) {
  const dimension = name === 'rowCount' ? 'hàng' : 'cột'
  const count = Number(value)

  function stepButton(delta: -1 | 1) {
    const increase = delta === 1
    const next = value === '' ? 1 : increase ? Math.floor(count) + 1 : Math.ceil(count) - 1
    return (
      <button type="button" data-form-change aria-controls={props.id}
        aria-label={`${increase ? 'Tăng' : 'Giảm'} số ${dimension}`}
        disabled={props.disabled || (value !== '' && (increase ? count >= 100 : count <= 1))}
        onClick={() => onValueChange(String(Math.max(1, Math.min(100, next))))}
        className="grid h-full w-9 shrink-0 place-items-center rounded-control text-dust enabled:hover:bg-aisle enabled:hover:text-lamp focus-visible:-outline-offset-2 disabled:opacity-40">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M3 8h10" />
          {increase && <path d="M8 3v10" />}
        </svg>
      </button>
    )
  }

  return (
    <div className={`${className} flex h-11 items-center px-0!`}>
      {stepButton(-1)}
      <Input {...props} name={name} type="number" inputMode="numeric" min={1} max={100}
        value={value} onChange={(event) => onValueChange(event.target.value)}
        className="min-w-0 flex-1 [appearance:textfield] bg-transparent text-center tabular-nums focus-visible:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
      {stepButton(1)}
    </div>
  )
}
