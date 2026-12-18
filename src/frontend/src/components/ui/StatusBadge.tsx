export type KnownStatus =
  | 'PENDING'
  | 'SUCCESS'
  | 'FAILED'
  | 'EXPIRED'
  | 'UNUSED'
  | 'USED'
  | 'CANCELLED'
  | 'VALID'
  | 'INVALID'
  | 'ACTIVE'
  | 'INACTIVE'
  | 'DRAFT'
  | 'COMPLETED'
  | 'NOW_SHOWING'
  | 'COMING_SOON'

type Tone = 'moss' | 'velvet' | 'sky' | 'neutral'

interface StatusMeta {
  label: string
  tone: Tone
  icon: 'check' | 'clock' | 'cross' | 'dot' | 'ban'
}

const STATUS_MAP: Record<KnownStatus, StatusMeta> = {
  PENDING: { label: 'Chờ thanh toán', tone: 'sky', icon: 'clock' },
  SUCCESS: { label: 'Đã thanh toán', tone: 'moss', icon: 'check' },
  FAILED: { label: 'Thanh toán thất bại', tone: 'velvet', icon: 'cross' },
  EXPIRED: { label: 'Hết hạn', tone: 'velvet', icon: 'clock' },
  UNUSED: { label: 'Chưa sử dụng', tone: 'moss', icon: 'check' },
  USED: { label: 'Đã sử dụng', tone: 'neutral', icon: 'check' },
  CANCELLED: { label: 'Đã huỷ', tone: 'velvet', icon: 'ban' },
  VALID: { label: 'Hợp lệ', tone: 'moss', icon: 'check' },
  INVALID: { label: 'Không hợp lệ', tone: 'velvet', icon: 'cross' },
  ACTIVE: { label: 'Đang hoạt động', tone: 'moss', icon: 'check' },
  INACTIVE: { label: 'Ngưng hoạt động', tone: 'neutral', icon: 'ban' },
  DRAFT: { label: 'Bản nháp', tone: 'neutral', icon: 'dot' },
  COMPLETED: { label: 'Đã chiếu xong', tone: 'neutral', icon: 'check' },
  NOW_SHOWING: { label: 'Đang chiếu', tone: 'moss', icon: 'dot' },
  COMING_SOON: { label: 'Sắp chiếu', tone: 'sky', icon: 'clock' },
}

const TONE_CLASS: Record<Tone, string> = {
  moss: 'border-moss/60 bg-house text-moss',
  velvet: 'border-velvet bg-house text-velvet',
  sky: 'border-sky/60 bg-house text-sky',
  neutral: 'border-seat-line bg-house text-dust',
}

/**
 * Unified status badge: always renders an icon + Vietnamese label (never colour alone).
 */
export function StatusBadge({
  status,
  labelOverride,
  className = '',
}: {
  status: KnownStatus
  labelOverride?: string
  className?: string
}) {
  // A status the contract adds later must not crash a whole table: show a neutral badge instead.
  const meta: StatusMeta = Object.hasOwn(STATUS_MAP, status)
    ? STATUS_MAP[status]
    : { label: 'Trạng thái khác', tone: 'neutral', icon: 'dot' }
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-control border px-2.5 py-0.5 text-caption font-semibold ${TONE_CLASS[meta.tone]} ${className}`.trim()}
    >
      <StatusIcon kind={meta.icon} />
      <span className="min-w-0 wrap-anywhere">{labelOverride ?? meta.label}</span>
    </span>
  )
}

function StatusIcon({ kind }: { kind: StatusMeta['icon'] }) {
  if (kind === 'check') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'clock') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4.5V8l2.5 1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'cross') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" strokeLinecap="round" />
      </svg>
    )
  }
  if (kind === 'ban') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
        <circle cx="8" cy="8" r="6" />
        <path d="M4 12 12 4" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3 shrink-0" fill="currentColor">
      <circle cx="8" cy="8" r="4" />
    </svg>
  )
}
