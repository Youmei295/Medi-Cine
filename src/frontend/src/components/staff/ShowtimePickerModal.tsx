import { useEffect, useId, useRef } from 'react'
import { dateKey, formatTime, formatWeekdayDay } from '../../lib/format'
import type { Movie, ScreenFormat, Showtime } from '../../types/api'
import {
  Button,
  CursorPagination,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingSkeleton,
  Select,
  StatusBadge,
} from '../ui'

const FORMATS: ScreenFormat[] = ['2D', '3D', 'IMAX']
const WINDOW_BEFORE_MS = 30 * 60_000
const WINDOW_AFTER_MS = 15 * 60_000
export const MISSING_SHOWTIME_MOVIE_TITLE = 'Chưa có thông tin tên phim'

// oxlint-disable-next-line react/only-export-components -- The page and picker present the same movie title.
export function getShowtimeMovieTitle(
  showtime: Showtime, moviesById: Map<string, Movie>, ticketMovieTitles: Map<string, string>,
): string | undefined {
  return showtime.movieTitle?.trim() || moviesById.get(showtime.movieId)?.title.trim() || ticketMovieTitles.get(showtime.id)
}

type WindowHintKind = 'open' | 'upcoming' | 'closed' | 'blocked'

interface WindowHint {
  kind: WindowHintKind
  label: string
}

function getWindowHint(showtime: Showtime, nowMs: number): WindowHint {
  if (showtime.status === 'CANCELLED' || showtime.cancellationStatus !== 'NONE') {
    return { kind: 'blocked', label: 'Suất đã huỷ' }
  }
  if (showtime.status === 'DRAFT') {
    return { kind: 'upcoming', label: 'Chưa mở cửa' }
  }
  if (showtime.status === 'COMPLETED') {
    return { kind: 'closed', label: 'Đã đóng cửa' }
  }
  const startsMs = new Date(showtime.startsAt).getTime()
  const diffMs = nowMs - startsMs
  if (diffMs >= -WINDOW_BEFORE_MS && diffMs < WINDOW_AFTER_MS) {
    return { kind: 'open', label: 'Đang nhận khách' }
  }
  if (diffMs < -WINDOW_BEFORE_MS) {
    return { kind: 'upcoming', label: 'Chưa mở cửa' }
  }
  return { kind: 'closed', label: 'Đã đóng cửa' }
}

export function WindowHintBadge({ showtime, nowMs }: { showtime: Showtime; nowMs: number }) {
  const hint = getWindowHint(showtime, nowMs)
  const toneClass =
    hint.kind === 'open'
      ? 'border-moss/60 bg-moss/10 text-moss'
      : hint.kind === 'blocked'
        ? 'border-velvet/60 bg-velvet/10 text-velvet'
        : 'border-seat-line bg-house text-dust'

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-control border px-2.5 py-0.5 text-caption font-semibold ${toneClass}`}>
      <WindowHintIcon kind={hint.kind} />
      <span>{hint.label}</span>
    </span>
  )
}

function WindowHintIcon({ kind }: { kind: WindowHintKind }) {
  if (kind === 'open') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'blocked') {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
        <circle cx="8" cy="8" r="6" />
        <path d="M4 12 12 4" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export interface ShowtimePickerModalProps {
  open: boolean
  onClose: () => void
  showtimes: Showtime[]
  loading: boolean
  loadingMore: boolean
  error: string | null
  nextCursor: string | null
  selectedShowtimeId: string | null
  moviesById: Map<string, Movie>
  ticketMovieTitles: Map<string, string>
  roomsById: Map<string, string>
  roomNamesByShowtimeId: Map<string, string>
  nowMs: number
  dateFilter: string
  /** Default date (Vietnam): the list starts on today's sessions. */
  todayKey: string
  formatFilter: ScreenFormat | ''
  onDateFilterChange: (date: string) => void
  onFormatFilterChange: (format: ScreenFormat | '') => void
  onClearFilters: () => void
  onRefresh: () => void
  onLoadMore: () => void
  onSelectShowtime: (showtime: Showtime) => void
}

// oxlint-disable-next-line react/only-export-components -- The page and picker present the same room name.
export function getShowtimeRoomName(
  showtime: Showtime,
  roomNamesByShowtimeId: ReadonlyMap<string, string>,
  roomsById: ReadonlyMap<string, string>,
): string | undefined {
  return showtime.roomName?.trim() || roomNamesByShowtimeId.get(showtime.id)?.trim() || roomsById.get(showtime.roomId)?.trim()
}

export function ShowtimePickerModal({
  open,
  onClose,
  showtimes,
  loading,
  loadingMore,
  error,
  nextCursor,
  selectedShowtimeId,
  moviesById,
  ticketMovieTitles,
  roomsById,
  roomNamesByShowtimeId,
  nowMs,
  dateFilter,
  todayKey,
  formatFilter,
  onDateFilterChange,
  onFormatFilterChange,
  onClearFilters,
  onRefresh,
  onLoadMore,
  onSelectShowtime,
}: ShowtimePickerModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const dateFilterId = 'staff-showtime-date'
  const formatFilterId = 'staff-showtime-format'

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      closeBtnRef.current?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  const hasFilters = dateFilter !== todayKey || Boolean(formatFilter)

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
      className="m-auto w-[min(100%-2rem,52rem)] rounded-panel border border-aisle bg-wall shadow-float inset-shadow-edge p-5 text-screen backdrop:bg-house/80 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-aisle pb-4">
        <div className="min-w-0">
          <h2 id={titleId} className="display-wide text-step-2 font-bold text-screen">
            Chọn suất chiếu soát vé
          </h2>
          <p className="mt-1 text-caption text-dust">
            Khung giờ nhận khách mở từ 30 phút trước đến trước 15 phút sau giờ chiếu.
          </p>
        </div>
        <button
          ref={closeBtnRef}
          type="button"
          id="staff-showtime-close"
          onClick={onClose}
          className="shrink-0 rounded-control border border-seat-line px-3.5 py-2 text-caption font-semibold text-screen hover:border-lamp"
        >
          Đóng
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3 border-b border-aisle pb-4">
        <div className="w-full sm:w-44">
          <Field id={dateFilterId} label="Ngày chiếu">
            <Input
              name="date"
              type="date"
              value={dateFilter}
              onChange={(e) => onDateFilterChange(e.target.value)}
            />
          </Field>
        </div>
        <div className="w-full sm:w-40">
          <Field id={formatFilterId} label="Định dạng">
            <Select
              name="format"
              value={formatFilter}
              onChange={(e) => onFormatFilterChange(e.target.value as ScreenFormat | '')}
            >
              <option value="">Tất cả định dạng</option>
              {FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" id="staff-showtime-today" onClick={() => onDateFilterChange(todayKey)}>
            Hôm nay
          </Button>
          {hasFilters && (
            <Button id="staff-showtime-clear-filters" variant="ghost" size="sm" onClick={onClearFilters}>
              Xoá bộ lọc
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onRefresh}>
            Làm mới
          </Button>
        </div>
      </div>

      <div className="mt-4 max-h-[55vh] overflow-y-auto pr-1">
        {loading ? (
          <LoadingSkeleton rows={3} label="Đang tải danh sách suất chiếu soát vé" />
        ) : error ? (
          <ErrorState
            title="Không tải được danh sách suất chiếu"
            description={error}
            onRetry={onRefresh}
          />
        ) : showtimes.length === 0 ? (
          <EmptyState
            illustration="schedule"
            title="Không có suất chiếu phù hợp"
            description={
              hasFilters
                ? 'Không tìm thấy suất chiếu nào khớp với bộ lọc ngày hoặc định dạng hiện tại.'
                : 'Hôm nay chưa có suất chiếu nào. Chọn ngày khác trong bộ lọc để xem lịch chiếu.'
            }
            action={
              hasFilters ? (
                <Button variant="secondary" onClick={onClearFilters}>
                  Đặt lại bộ lọc
                </Button>
              ) : (
                <Button variant="secondary" onClick={onRefresh}>
                  Làm mới
                </Button>
              )
            }
          />
        ) : (
          <div className="min-w-0">
            <div className="grid gap-3 sm:grid-cols-2">
              {showtimes.map((showtime) => {
                const isSelected = selectedShowtimeId === showtime.id
                const movieTitle = getShowtimeMovieTitle(showtime, moviesById, ticketMovieTitles)
                const movieLabel = movieTitle ?? MISSING_SHOWTIME_MOVIE_TITLE
                const roomName = getShowtimeRoomName(showtime, roomNamesByShowtimeId, roomsById)

                return (
                  <button
                    key={showtime.id}
                    data-showtime-time={formatTime(showtime.startsAt)}
                    data-showtime-date={dateKey(showtime.startsAt)}
                    data-showtime-format={showtime.format}
                    data-movie-title={movieTitle}
                    data-showtime-room={roomName}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectShowtime(showtime)}
                    className={`min-w-0 rounded-control border p-3.5 text-left transition-colors duration-150 ${
                      isSelected
                        ? 'border-lamp bg-lamp/10'
                        : 'border-seat-line bg-house hover:border-lamp'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 truncate font-semibold text-screen" title={movieLabel}>
                        {movieLabel}
                      </p>
                      <span className="shrink-0 rounded-control border border-seat-line px-2 py-0.5 text-caption font-semibold text-screen">
                        {showtime.format}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <p className="tabular text-step-1 font-bold text-lamp">
                        {formatTime(showtime.startsAt)} đến {formatTime(showtime.endsAt)}
                      </p>
                      <p className="text-caption text-dust">
                        {formatWeekdayDay(showtime.startsAt)}
                        {roomName ? `, ${roomName}` : ''}
                      </p>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <StatusBadge
                        status={showtime.status}
                        labelOverride={showtime.status === 'ACTIVE' ? 'Đang mở bán' : undefined}
                      />
                      <WindowHintBadge showtime={showtime} nowMs={nowMs} />
                    </div>
                  </button>
                )
              })}
            </div>
            <CursorPagination
              buttonId="staff-showtime-load-more"
              hasMore={Boolean(nextCursor)}
              loading={loadingMore}
              onLoadMore={onLoadMore}
            />
          </div>
        )}
      </div>
    </dialog>
  )
}
