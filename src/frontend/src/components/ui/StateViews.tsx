import type { ReactNode } from 'react'
import { Button } from './Button'
import { Panel } from './Panel'

const SKELETON_LAYOUTS = {
  rows: { grid: 'grid gap-3', block: 'h-14 rounded-panel border border-aisle bg-wall' },
  cards: { grid: 'grid grid-cols-2 gap-3 sm:grid-cols-3', block: 'aspect-2/3 rounded-poster bg-aisle' },
  text: { grid: 'grid gap-3', block: 'h-4 rounded-control bg-aisle first:h-6 first:w-1/2 last:w-2/3' },
} as const

/** Placeholder blocks matching the real layout while data loads (DESIGN.md: no spinner-only pages). */
export function LoadingSkeleton({
  rows = 4,
  label = 'Đang tải dữ liệu',
  layout = 'rows',
}: {
  rows?: number
  label?: string
  layout?: keyof typeof SKELETON_LAYOUTS
}) {
  const { grid, block } = SKELETON_LAYOUTS[layout]
  return (
    <div role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className={`${grid} motion-safe:animate-pulse`}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className={block} />
        ))}
      </div>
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
  headingLevel = 2,
}: {
  title: string
  description: string
  onRetry?: () => void
  secondaryAction?: ReactNode
  headingLevel?: 1 | 2
}) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2'
  return (
    <Panel role="alert" className="max-w-prose border-velvet/70">
      <Heading className="display-wide text-step-2 font-bold text-velvet">{title}</Heading>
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
