import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { askAssistantApi } from '../../api/assistant'
import { ApiHttpError } from '../../api/client'
import { getMovieApi, getShowtimeApi } from '../../api/discovery'
import { useCapabilities } from '../../lib/capabilities'
import { formatDuration, formatTime, formatWeekdayDay } from '../../lib/format'
import type { AssistantAnswer, Movie, Showtime } from '../../types/api'
import { Button, LinkButton, Notice } from '../ui'

const MAX_QUERY_LENGTH = 1000

const EXAMPLE_PROMPTS = [
  'Phim đang chiếu nào hay tối nay?',
  'Gợi ý phim hành động hoặc khoa học viễn tưởng',
  'Phim nhẹ nhàng phù hợp đi xem cuối tuần',
]

interface HydratedRecommendation {
  movieId: string
  showtimeId: string | null
  reason: string
  movie: Movie | null
  showtime: Showtime | null
}

interface AssistantErrorState {
  tone: 'warning' | 'info'
  title: string
  detail: string
}

function mapAssistantError(err: unknown): AssistantErrorState {
  if (err instanceof ApiHttpError) {
    switch (err.body.code) {
      case 'ASSISTANT_QUERY_UNSUPPORTED':
        return {
          tone: 'warning',
          title: 'Trợ lý chỉ hỗ trợ gợi ý phim & suất chiếu',
          detail:
            'Trợ lý không thể giữ ghế, đặt vé, thanh toán hay huỷ vé. Bạn hãy chọn phim bên dưới rồi vào trang suất chiếu để tự chọn ghế.',
        }
      case 'VALIDATION_ERROR':
      case 'LIMIT_EXCEEDED':
        return {
          tone: 'warning',
          title: 'Câu hỏi chưa hợp lệ',
          detail: 'Vui lòng nhập câu hỏi ngắn gọn (tối đa 1.000 ký tự) về thể loại, độ tuổi hoặc thời gian xem phim.',
        }
      case 'RATE_LIMITED': {
        const wait = err.retryAfterSeconds
        return {
          tone: 'info',
          title: 'Bạn đang hỏi quá nhanh',
          detail: wait
            ? `Vui lòng thử lại sau khoảng ${wait} giây, hoặc dùng bộ lọc phim ngay bên dưới.`
            : 'Vui lòng thử lại sau ít phút, hoặc dùng bộ lọc phim ngay bên dưới.',
        }
      }
      case 'FEATURE_DISABLED':
        return {
          tone: 'info',
          title: 'Trợ lý AI hiện đang tắt',
          detail: 'Bạn vẫn có thể tìm kiếm và lọc toàn bộ danh mục phim ngay bên dưới.',
        }
      default:
        return {
          tone: 'info',
          title: 'Trợ lý AI tạm thời chưa phản hồi',
          detail: 'Danh mục phim và đặt vé vẫn hoạt động bình thường. Bạn có thể dùng bộ lọc phim ngay bên dưới.',
        }
    }
  }

  return {
    tone: 'info',
    title: 'Không thể kết nối trợ lý AI',
    detail: 'Bạn vẫn có thể xem danh sách phim và chọn suất chiếu bằng bộ lọc ngay bên dưới.',
  }
}

/**
 * Compact single-turn AI discovery panel placed at the top of `/movies` (UC17).
 * - Hidden completely unless `GET /api/v1/capabilities` reports `aiEnabled: true`.
 * - Read-only, stateless (no chat history), and never blocks catalogue browsing.
 */
export default function MovieAssistantPanel({ catalogMovies }: { catalogMovies: Movie[] }) {
  const { aiEnabled } = useCapabilities()
  const inputId = useId()
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [answer, setAnswer] = useState<AssistantAnswer | null>(null)
  const [hydrated, setHydrated] = useState<HydratedRecommendation[]>([])
  const [error, setError] = useState<AssistantErrorState | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const movieMap = useMemo(() => {
    const map = new Map<string, Movie>()
    for (const m of catalogMovies) map.set(m.id, m)
    return map
  }, [catalogMovies])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const submitQuery = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim()
      if (!trimmed) {
        setError({
          tone: 'warning',
          title: 'Bạn chưa nhập câu hỏi',
          detail: 'Hãy mô tả thể loại, tâm trạng hoặc khung giờ bạn muốn xem phim.',
        })
        return
      }

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setLoading(true)
      setError(null)
      setAnswer(null)
      setHydrated([])

      try {
        const res = await askAssistantApi({ query: trimmed }, controller.signal)
        if (controller.signal.aborted) return

        // Hydrate grounded IDs with authoritative public catalogue data (SC-U17-B03).
        const enriched = await Promise.all(
          res.recommendations.map(async (rec): Promise<HydratedRecommendation> => {
            const cachedMovie = movieMap.get(rec.movieId) ?? null
            const [movie, showtime] = await Promise.all([
              cachedMovie
                ? Promise.resolve(cachedMovie)
                : getMovieApi(rec.movieId, controller.signal).catch(() => null),
              rec.showtimeId
                ? getShowtimeApi(rec.showtimeId, controller.signal).catch(() => null)
                : Promise.resolve(null),
            ])
            return {
              movieId: rec.movieId,
              showtimeId: rec.showtimeId,
              reason: rec.reason,
              movie,
              showtime,
            }
          }),
        )

        if (controller.signal.aborted) return
        setAnswer(res)
        setHydrated(enriched)
      } catch (err) {
        if (controller.signal.aborted) return
        setError(mapAssistantError(err))
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    },
    [movieMap],
  )

  if (!aiEnabled) return null

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submitQuery(query)
  }

  const handleReset = () => {
    abortRef.current?.abort()
    setLoading(false)
    setQuery('')
    setAnswer(null)
    setHydrated([])
    setError(null)
  }

  return (
    <section
      aria-labelledby="ai-assistant-heading"
      className="mt-6 rounded-panel border border-aisle bg-wall p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 id="ai-assistant-heading" className="text-step-1 font-bold text-screen">
            Trợ lý gợi ý phim
          </h2>
          <p className="mt-1 text-caption text-dust">
            Hỏi bằng tiếng Việt hoặc tiếng Anh để tìm phim và suất chiếu công khai. Chỉ hỗ trợ gợi ý, không giữ ghế hay
            đặt vé tự động.
          </p>
        </div>
        {(answer || error || query) && (
          <button
            type="button"
            onClick={handleReset}
            className="text-caption font-medium text-dust underline decoration-seat-line underline-offset-4 hover:text-screen"
          >
            Xoá kết quả
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1">
          <label htmlFor={inputId} className="sr-only">
            Mô tả phim hoặc suất chiếu bạn muốn tìm
          </label>
          <input
            id={inputId}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={MAX_QUERY_LENGTH}
            autoComplete="off"
            placeholder="Ví dụ: Tối nay có phim khoa học viễn tưởng hoặc hành động nào đáng xem?"
            className="h-11 w-full rounded-control border border-seat-line bg-house px-3.5 text-screen placeholder:text-dust"
          />
        </div>
        <Button type="submit" busy={loading} busyLabel="Đang tìm gợi ý…" className="h-11 shrink-0">
          Gợi ý phim
        </Button>
      </form>

      <div className="mt-3 flex flex-wrap gap-2" aria-label="Câu hỏi mẫu">
        {EXAMPLE_PROMPTS.map((sample) => (
          <button
            key={sample}
            type="button"
            disabled={loading}
            onClick={() => {
              setQuery(sample)
              void submitQuery(sample)
            }}
            className="rounded-full border border-seat-line px-3 py-1 text-caption text-dust transition-colors duration-150 hover:border-lamp hover:text-screen disabled:opacity-50"
          >
            {sample}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-4">
          <Notice tone={error.tone} title={error.title}>
            {error.detail}
          </Notice>
        </div>
      )}

      {answer && (
        <div className="mt-5 border-t border-aisle pt-4" aria-live="polite">
          <p className="text-body text-screen">{answer.message}</p>

          {hydrated.length === 0 ? (
            <div className="mt-3">
              <Notice tone="info" title="Chưa có phim khớp với yêu cầu">
                Bạn có thể đổi câu hỏi hoặc dùng thanh tìm kiếm và bộ lọc thể loại ngay bên dưới để xem toàn bộ phim
                đang chiếu.
              </Notice>
            </div>
          ) : (
            <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {hydrated.map((rec) => {
                const movieTitle = rec.movie?.title ?? `Phim (${rec.movieId})`
                return (
                  <li
                    key={`${rec.movieId}-${rec.showtimeId ?? 'movie'}`}
                    className="flex flex-col justify-between rounded-control border border-seat-line bg-house p-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-semibold text-screen">{movieTitle}</h3>
                        {rec.movie?.ageRating && (
                          <span className="shrink-0 rounded-sm border border-seat-line px-1.5 py-0.5 text-caption font-semibold text-dust">
                            {rec.movie.ageRating}
                          </span>
                        )}
                      </div>

                      {rec.movie && (
                        <p className="mt-1 text-caption text-dust">
                          {[rec.movie.genres.slice(0, 2).join(', '), formatDuration(rec.movie.durationMinutes)]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}

                      <p className="mt-2 text-caption text-screen/90">{rec.reason}</p>

                      {rec.showtime && (
                        <p className="mt-2 text-caption font-medium text-lamp">
                          Suất gợi ý: {formatTime(rec.showtime.startsAt)} · {formatWeekdayDay(rec.showtime.startsAt)} (
                          {rec.showtime.format})
                        </p>
                      )}
                    </div>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <LinkButton
                        to={`/movies/${encodeURIComponent(rec.movieId)}`}
                        variant="secondary"
                        size="sm"
                      >
                        Xem chi tiết
                      </LinkButton>
                      {rec.showtimeId && (
                        <LinkButton
                          to={`/showtimes/${encodeURIComponent(rec.showtimeId)}/seats`}
                          variant="primary"
                          size="sm"
                        >
                          Chọn ghế
                        </LinkButton>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
