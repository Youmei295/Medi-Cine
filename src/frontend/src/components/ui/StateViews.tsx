import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from './Button'
import { EmptyIllustration, type EmptyKind } from './EmptyIllustration'
import { Notice } from './Notice'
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
      <div aria-hidden="true" className={grid}>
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
  headingLevel = 2,
  illustration = 'film',
}: {
  title: string
  description: string
  action?: ReactNode
  headingLevel?: 1 | 2 | 3
  /** Line drawing beside the text (D36); `null` for a plain box inside a tight space. */
  illustration?: EmptyKind | null
}) {
  const Heading = `h${headingLevel}` as const
  return (
    // Container query: the drawing goes beside the text only when the box itself is wide enough.
    <Panel className="max-w-2xl @container">
      <div className="flex flex-col gap-5 @md:flex-row @md:items-center @md:gap-7">
        {illustration && <EmptyIllustration kind={illustration} />}
        <div className="min-w-0">
          <Heading className="display-wide text-step-2 font-bold">{title}</Heading>
          <p className="mt-2 max-w-prose text-dust">{description}</p>
          {action && <div className="mt-5">{action}</div>}
        </div>
      </div>
    </Panel>
  )
}

export function FormErrorSummary({ errors, message }: {
  errors: readonly { id: string; message: string }[]
  message?: string
}) {
  const summaryRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    summaryRef.current?.focus()
  }, [errors, message])

  return (
    <div ref={summaryRef} tabIndex={-1} role="group" aria-label="Tóm tắt lỗi biểu mẫu">
      <Notice tone="error" title="Kiểm tra lại thông tin đã nhập">
        {message && <p>{message}</p>}
        {errors.length > 0 && (
          <ul className="list-disc space-y-1 pl-5">
            {errors.map(({ id, message: issue }) => (
              // One field can carry several issues (e.g. a seat's label and type), so the id alone is not unique.
              <li key={`${id}:${issue}`}>
                <a
                  href={`#${id}`}
                  className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp"
                  onClick={(event) => {
                    const field = document.getElementById(id)
                    if (!field) return
                    event.preventDefault()
                    field.focus()
                  }}
                >
                  {issue}
                </a>
              </li>
            ))}
          </ul>
        )}
      </Notice>
    </div>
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
  headingLevel?: 1 | 2 | 3
}) {
  const Heading = `h${headingLevel}` as const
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
