import type { ReactNode } from 'react'
import { Button } from './Button'
import { Panel } from './Panel'

/** Placeholder blocks matching the real layout while data loads (DESIGN.md: no spinner-only pages). */
export function LoadingSkeleton({ rows = 4, label = 'Đang tải dữ liệu' }: { rows?: number; label?: string }) {
  return (
    <div aria-busy="true" aria-label={label} className="grid gap-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-14 rounded-panel border border-aisle bg-wall" />
      ))}
    </div>
  )
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <Panel className="max-w-prose">
      <h2 className="display-wide text-step-2 font-bold">{title}</h2>
      <p className="mt-2 text-dust">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </Panel>
  )
}

export function ErrorState({
  title,
  description,
  onRetry,
  secondaryAction,
}: {
  title: string
  description: string
  onRetry?: () => void
  secondaryAction?: ReactNode
}) {
  return (
    <Panel role="alert" className="max-w-prose border-velvet/70">
      <h2 className="display-wide text-step-2 font-bold text-velvet">{title}</h2>
      <p className="mt-2 text-dust">{description}</p>
      {(onRetry || secondaryAction) && (
        <div className="mt-5 flex flex-wrap items-center gap-4">
          {onRetry && <Button onClick={onRetry}>Thử lại</Button>}
          {secondaryAction}
        </div>
      )}
    </Panel>
  )
}
