import type { ReactNode } from 'react'

export type NoticeTone = 'error' | 'warning' | 'success' | 'info'

const TONE_CLASSES: Record<NoticeTone, string> = {
  error: 'border-velvet bg-house text-screen',
  warning: 'border-seat-line bg-wall text-screen',
  success: 'border-moss bg-moss/5 text-screen',
  info: 'border-seat-line bg-wall text-screen',
}

const TITLE_CLASSES: Record<NoticeTone, string> = {
  error: 'text-velvet',
  warning: 'text-screen',
  success: 'text-moss',
  info: 'text-screen',
}

const ICON_PATHS: Record<NoticeTone, string> = {
  error: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 1 0 0-11.5Zm-1.75 4 3.5 3.5m0-3.5-3.5 3.5',
  warning: 'M8 2 14.5 13.5h-13L8 2Zm0 4v3m0 2.25h.01',
  success: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 1 0 0-11.5ZM5.5 8l1.75 1.75L10.5 6.5',
  info: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 1 0 0-11.5Zm0 3.25h.01M8 7.75v3',
}

export interface NoticeProps {
  tone?: NoticeTone
  title: string
  children?: ReactNode
  action?: ReactNode
  className?: string
}

/** Inline notice box per DESIGN.md: bold title + concise action-oriented copy. */
export function Notice({ tone = 'error', title, children, action, className = '' }: NoticeProps) {
  return (
    <div className={`animate-notice-in wrap-anywhere rounded-control border px-4 py-3.5 ${TONE_CLASSES[tone]} ${className}`.trim()}>
      <div role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}>
        <p className={`flex items-start gap-2 font-semibold ${TITLE_CLASSES[tone]}`}>
          <svg aria-hidden="true" className="my-1 size-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d={ICON_PATHS[tone]} />
          </svg>
          <span>{title}</span>
        </p>
        {children && <div className="mt-1 text-caption text-dust">{children}</div>}
      </div>
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}
