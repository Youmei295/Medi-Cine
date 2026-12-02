import type { HTMLAttributes, ReactNode } from 'react'

export interface PanelProps extends HTMLAttributes<HTMLDivElement> {
  /** Compact padding for denser Admin/Staff sections; default is DESIGN.md 24 px. */
  compact?: boolean
  children: ReactNode
}

/**
 * Raised surface per DESIGN.md: `wall` fill + 1 px `aisle` border, 12 px radius,
 * no drop shadow. Panels never nest inside other panels.
 */
export function Panel({ compact = false, className = '', children, ...rest }: PanelProps) {
  return (
    <div
      className={`rounded-panel border border-aisle bg-wall ${compact ? 'p-4 sm:p-5' : 'p-5 sm:p-6'} ${className}`.trim()}
      {...rest}
    >
      {children}
    </div>
  )
}
