import type { ReactNode } from 'react'

export type NoticeTone = 'error' | 'warning' | 'success' | 'info'

const TONE_CLASSES: Record<NoticeTone, string> = {
  error: 'border-velvet bg-velvet/10 text-screen',
  warning: 'border-lamp bg-lamp/10 text-screen',
  success: 'border-moss bg-moss/10 text-screen',
  info: 'border-seat-line bg-wall text-screen',
}

const TITLE_CLASSES: Record<NoticeTone, string> = {
  error: 'text-velvet',
  warning: 'text-lamp',
  success: 'text-moss',
  info: 'text-screen',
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
    <div
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      className={`animate-notice-in rounded-control border px-4 py-3.5 ${TONE_CLASSES[tone]} ${className}`.trim()}
    >
      <p className={`font-semibold ${TITLE_CLASSES[tone]}`}>{title}</p>
      {children && <div className="mt-1 text-caption text-dust">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}
