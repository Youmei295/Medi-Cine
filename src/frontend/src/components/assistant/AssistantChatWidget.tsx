import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router'
import { askAssistantApi } from '../../api/assistant'
import { ApiHttpError } from '../../api/client'
import { getMovieApi, getShowtimeApi } from '../../api/discovery'
import { formatRetryWait } from '../../lib/apiErrorMessages'
import { useCapabilities } from '../../lib/capabilities'
import { formatDuration, formatTime, formatWeekdayDay } from '../../lib/format'
import type { Movie, Showtime } from '../../types/api'
import AgeBadge from '../movie/AgeBadge'
import { Button, LinkButton, LoadingSkeleton, Notice } from '../ui'
import { Lumi, type LumiMood } from './Lumi'

const MAX_QUERY_LENGTH = 1000
const MAX_STORED_MESSAGES = 40
const STORAGE_KEY = 'medicine.assistant.thread.v1'
const GREETED = 'medi-cine.lumi-hello'
const LOADING_REPLY = 'Đang tìm phim và suất chiếu phù hợp…'

const EXAMPLE_PROMPTS = [
  'Phim đang chiếu nào hay tối nay?',
  'Gợi ý phim hành động hoặc khoa học viễn tưởng',
  'Phim nhẹ nhàng phù hợp đi xem cuối tuần',
  'Phim phù hợp xem cùng gia đình',
] as const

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
  showCatalogueFallback: boolean
}

type ChatMessage =
  | {
      id: string
      role: 'user'
      text: string
    }
  | {
      id: string
      role: 'assistant'
      message: string
      recommendations: HydratedRecommendation[]
      error?: AssistantErrorState
    }

function isDiscoveryRoute(pathname: string): boolean {
  return pathname === '/' || pathname === '/movies' || /^\/movies\/[^/]+$/.test(pathname)
}

/** Lumi's mood follows the conversation: looking, found something, nothing found, something went wrong. */
function moodOf(messages: ChatMessage[], loading: boolean): LumiMood {
  if (loading) return 'think'
  const last = messages.at(-1)
  if (last?.role !== 'assistant') return 'idle'
  if (last.error) return 'oops'
  return last.recommendations.length > 0 ? 'happy' : 'calm'
}

/** Lumi speaks up once per tab session. */
function isFirstMeeting(): boolean {
  try {
    return sessionStorage.getItem(GREETED) === null
  } catch {
    return false
  }
}

function createMessageId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function loadStoredMessages(): ChatMessage[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const valid: ChatMessage[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      if (typeof record.id !== 'string') continue
      if (record.role === 'user' && typeof record.text === 'string') {
        valid.push({ id: record.id, role: 'user', text: record.text })
      } else if (
        record.role === 'assistant' &&
        typeof record.message === 'string' &&
        Array.isArray(record.recommendations)
      ) {
        valid.push(item as ChatMessage)
      }
    }
    return valid.slice(-MAX_STORED_MESSAGES)
  } catch {
    return []
  }
}

function saveStoredMessages(messages: ChatMessage[]) {
  if (typeof window === 'undefined') return
  try {
    if (messages.length === 0) {
      window.sessionStorage.removeItem(STORAGE_KEY)
    } else {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-MAX_STORED_MESSAGES)))
    }
  } catch {
    /* Ignore quota / private-mode storage errors so chat remains usable in memory. */
  }
}

function mapAssistantError(err: unknown): AssistantErrorState {
  if (err instanceof ApiHttpError) {
    switch (err.body.code) {
      case 'ASSISTANT_QUERY_UNSUPPORTED':
        return {
          tone: 'warning',
          title: 'Trợ lý chỉ hỗ trợ gợi ý phim và suất chiếu',
          detail:
            'Trợ lý không thể giữ ghế, đặt vé, thanh toán hay huỷ vé. Bạn hãy chọn phim rồi vào trang suất chiếu để tự chọn ghế.',
          showCatalogueFallback: false,
        }
      case 'VALIDATION_ERROR':
      case 'LIMIT_EXCEEDED':
        return {
          tone: 'warning',
          title: 'Câu hỏi chưa hợp lệ',
          detail: 'Rút gọn câu hỏi (tối đa 1.000 ký tự) và hỏi về thể loại, độ tuổi hoặc giờ xem phim.',
          showCatalogueFallback: false,
        }
      case 'RATE_LIMITED': {
        const wait = formatRetryWait(err.retryAfterSeconds)
        return {
          tone: 'info',
          title: 'Bạn đang hỏi quá nhanh',
          detail: wait
            ? `Thử lại sau khoảng ${wait}, hoặc xem danh mục phim trong lúc chờ.`
            : 'Thử lại sau ít phút, hoặc xem danh mục phim trong lúc chờ.',
          showCatalogueFallback: true,
        }
      }
      case 'FEATURE_DISABLED':
      case 'AI_UNAVAILABLE':
        return {
          tone: 'info',
          title: 'Trợ lý gợi ý phim đang tạm nghỉ',
          detail: 'Bạn vẫn có thể tìm kiếm và lọc toàn bộ danh mục phim bình thường.',
          showCatalogueFallback: true,
        }
      default:
        return {
          tone: 'info',
          title: 'Trợ lý AI tạm thời chưa phản hồi',
          detail: 'Danh mục phim và đặt vé vẫn hoạt động bình thường. Bạn có thể tự tìm phim trong danh mục.',
          showCatalogueFallback: true,
        }
    }
  }

  return {
    tone: 'info',
    title: 'Không thể kết nối trợ lý AI',
    detail: 'Bạn vẫn có thể xem danh sách phim và chọn suất chiếu trực tiếp trong danh mục.',
    showCatalogueFallback: true,
  }
}

/**
 * Floating AI movie discovery chat widget (UC17).
 * - Hidden unless `GET /api/v1/capabilities` reports `aiEnabled: true`.
 * - Shown only on customer discovery screens (`/`, `/movies`, `/movies/:movieId`)
 *   so seat selection, checkout and payment flows stay unobstructed.
 * - Keeps multi-turn message history in client session storage while calling the
 *   public stateless `POST /api/v1/assistant/queries` contract with `token: null`.
 */
export default function AssistantChatWidget() {
  const { aiEnabled } = useCapabilities()
  const { pathname } = useLocation()
  const visible = aiEnabled && isDiscoveryRoute(pathname)

  const panelId = useId()
  const headingId = useId()
  const inputId = "assistant-question"

  const [open, setOpen] = useState(false)
  const [showSamplePrompts, setShowSamplePrompts] = useState(false)
  const [query, setQuery] = useState('')
  const [inputHint, setInputHint] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>(loadStoredMessages)

  const [hello, setHello] = useState(isFirstMeeting)
  const mood = moodOf(messages, loading)

  const abortRef = useRef<AbortController | null>(null)
  const launcherRef = useRef<HTMLButtonElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const movieCacheRef = useRef<Map<string, Movie>>(new Map())
  const showtimeCacheRef = useRef<Map<string, Showtime>>(new Map())

  // Collapse the chat panel automatically when leaving discovery routes.
  const [wasVisible, setWasVisible] = useState(visible)
  if (visible !== wasVisible) {
    setWasVisible(visible)
    if (!visible) {
      setOpen(false)
      setShowSamplePrompts(false)
    }
  }

  useEffect(() => {
    saveStoredMessages(messages)
  }, [messages])

  useEffect(() => {
    if (!visible) return
    try {
      sessionStorage.setItem(GREETED, '1')
    } catch {
      // Storage blocked: isFirstMeeting() already said no.
    }
  }, [visible])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  // Focus the composer when opening; support Escape to close and restore focus to the launcher.
  useEffect(() => {
    if (!open || !visible) return
    inputRef.current?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      setShowSamplePrompts(false)
      launcherRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, visible])

  // Keep the latest reply visible when messages arrive or the panel opens.
  useEffect(() => {
    if (!open || !visible) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    endRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'end' })
  }, [open, visible, messages, loading])

  const submitQuery = useCallback(async (rawQuery: string) => {
    const trimmed = rawQuery.trim()
    if (!trimmed) {
      setInputHint('Hãy nhập thể loại, tâm trạng hoặc khung giờ bạn muốn xem phim.')
      inputRef.current?.focus()
      return
    }

    setInputHint(null)
    setShowSamplePrompts(false)
    setQuery('')

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const userMessage: ChatMessage = {
      id: createMessageId(),
      role: 'user',
      text: trimmed,
    }
    setMessages((prev) => [...prev, userMessage].slice(-MAX_STORED_MESSAGES))
    setLoading(true)

    try {
      const res = await askAssistantApi({ query: trimmed }, controller.signal)
      if (controller.signal.aborted) return

      // Hydrate grounded IDs with authoritative public catalogue data (SC-U17-B03).
      const enriched = await Promise.all(
        res.recommendations.map(async (rec): Promise<HydratedRecommendation> => {
          const cachedMovie = movieCacheRef.current.get(rec.movieId) ?? null
          const cachedShowtime = rec.showtimeId ? (showtimeCacheRef.current.get(rec.showtimeId) ?? null) : null

          const [movie, showtime] = await Promise.all([
            cachedMovie
              ? Promise.resolve(cachedMovie)
              : getMovieApi(rec.movieId, controller.signal)
                  .then((m) => {
                    movieCacheRef.current.set(rec.movieId, m)
                    return m
                  })
                  .catch(() => null),
            rec.showtimeId
              ? cachedShowtime
                ? Promise.resolve(cachedShowtime)
                : getShowtimeApi(rec.showtimeId, controller.signal)
                    .then((s) => {
                      showtimeCacheRef.current.set(rec.showtimeId as string, s)
                      return s
                    })
                    .catch(() => null)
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
      const assistantMessage: ChatMessage = {
        id: createMessageId(),
        role: 'assistant',
        message: res.message,
        recommendations: enriched,
      }
      setMessages((prev) => [...prev, assistantMessage].slice(-MAX_STORED_MESSAGES))
    } catch (err) {
      if (controller.signal.aborted) return
      const assistantError: ChatMessage = {
        id: createMessageId(),
        role: 'assistant',
        message: '',
        recommendations: [],
        error: mapAssistantError(err),
      }
      setMessages((prev) => [...prev, assistantError].slice(-MAX_STORED_MESSAGES))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [])

  if (!visible) return null

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (loading) return
    void submitQuery(query)
  }

  const handleClearThread = () => {
    abortRef.current?.abort()
    setLoading(false)
    setMessages([])
    setInputHint(null)
    setShowSamplePrompts(false)
    inputRef.current?.focus()
  }

  const handleClose = () => {
    setOpen(false)
    setShowSamplePrompts(false)
    launcherRef.current?.focus()
  }

  const handleDiscoveryLinkClick = () => {
    // On narrow screens, collapse the floating panel so the target movie screen is immediately readable.
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      setOpen(false)
      setShowSamplePrompts(false)
    }
  }

  const onCatalogue = pathname === '/movies'

  return (
    <div className="fixed right-4 bottom-4 z-40 sm:right-6 sm:bottom-6">
      {open && (
        <section
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={headingId}
          className="animate-panel-in fixed inset-x-3 bottom-20 flex max-h-[min(36rem,calc(100svh-6.5rem))] flex-col overflow-hidden rounded-panel border border-seat-line bg-wall shadow-float inset-shadow-edge sm:inset-x-auto sm:right-6 sm:bottom-21 sm:max-h-[min(36rem,calc(100svh-7.5rem))] sm:w-[25rem]"
        >
          <header className="flex items-start justify-between gap-3 border-b border-aisle px-4 py-3.5">
            <Lumi mood={mood} className="-my-2 -mr-1 -ml-3 w-22" />
            <div className="min-w-0 flex-1 self-center">
              <h2 id={headingId} className="text-step-0 font-bold text-screen">
                Trợ lý gợi ý phim
              </h2>
              <p className="mt-0.5 text-caption text-dust">Lumi chỉ gợi ý phim và suất chiếu công khai</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {messages.length > 0 && (
                <button
                  type="button"
                  id="assistant-clear"
                  onClick={handleClearThread}
                  className="rounded-control px-2 py-1.5 text-caption font-medium text-dust underline decoration-seat-line underline-offset-4 hover:text-screen"
                >
                  Xoá hội thoại
                </button>
              )}
              <button
                type="button"
                id="assistant-close"
                onClick={handleClose}
                aria-label="Đóng trợ lý gợi ý phim"
                className="grid size-9 place-items-center rounded-control border border-transparent text-dust transition-colors duration-150 hover:border-seat-line hover:text-screen"
              >
                <svg viewBox="0 0 20 20" aria-hidden="true" className="size-4">
                  <path
                    d="M5 5l10 10M15 5L5 15"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          </header>

          <div
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            className="flex-1 space-y-3.5 overflow-y-auto px-4 py-4"
          >
            <div className="max-w-[92%] rounded-control border border-aisle bg-house px-3.5 py-3 text-caption text-screen sm:text-step-0">
              Xin chào, mình là Lumi! Bạn muốn tìm phim theo thể loại, khung giờ hay tâm trạng nào? Mình hỗ trợ gợi ý bằng tiếng Việt
              hoặc tiếng Anh và không giữ ghế hay đặt vé tự động.
            </div>

            {messages.length === 0 && (
              <div className="space-y-2" aria-label="Câu hỏi mẫu">
                <p className="text-caption text-dust">Câu hỏi mẫu</p>
                <div className="flex flex-wrap gap-2">
                  {EXAMPLE_PROMPTS.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      disabled={loading}
                      onClick={() => void submitQuery(sample)}
                      className="rounded-control border border-seat-line bg-house px-3 py-2 text-left text-caption text-screen transition-colors duration-150 hover:border-lamp disabled:opacity-50"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-control border border-seat-line bg-aisle px-3.5 py-2.5 text-caption text-screen [overflow-wrap:anywhere] sm:text-step-0">
                    {msg.text}
                  </div>
                </div>
              ) : (
                <div key={msg.id} className="space-y-2.5">
                  {msg.error ? (
                    <Notice
                      tone={msg.error.tone}
                      title={msg.error.title}
                      action={
                        msg.error.showCatalogueFallback && !onCatalogue ? (
                          <LinkButton
                            to="/movies"
                            variant="secondary"
                            size="sm"
                            onClick={handleDiscoveryLinkClick}
                          >
                            Xem danh mục phim
                          </LinkButton>
                        ) : undefined
                      }
                    >
                      {msg.error.detail}
                    </Notice>
                  ) : (
                    <>
                      <div className="max-w-[94%] rounded-control border border-aisle bg-house px-3.5 py-3 text-caption text-screen [overflow-wrap:anywhere] sm:text-step-0">
                        {msg.message}
                      </div>

                      {msg.recommendations.length === 0 ? (
                        <Notice
                          tone="info"
                          title="Chưa có phim khớp với yêu cầu"
                          action={
                            !onCatalogue ? (
                              <LinkButton
                                to="/movies"
                                variant="secondary"
                                size="sm"
                                onClick={handleDiscoveryLinkClick}
                              >
                                Xem danh mục phim
                              </LinkButton>
                            ) : undefined
                          }
                        >
                          Bạn có thể thử câu hỏi khác hoặc duyệt danh mục phim đang chiếu của rạp.
                        </Notice>
                      ) : (
                        <ul className="divide-y divide-aisle border-y border-aisle" aria-label="Phim được gợi ý">
                          {msg.recommendations.map((rec) => {
                            // Never show the raw id: an unloaded movie still links to its detail page.
                            const movieTitle = rec.movie?.title ?? 'Chưa tải được tên phim'
                            return (
                              <li
                                key={`${msg.id}-${rec.movieId}-${rec.showtimeId ?? 'movie'}`}
                                className="py-3.5"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <h3 className="font-semibold text-screen">{movieTitle}</h3>
                                  {rec.movie?.ageRating && (
                                    <AgeBadge rating={rec.movie.ageRating} className="shrink-0" />
                                  )}
                                </div>

                                {rec.movie && (
                                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-dust">
                                    {rec.movie.genres.length > 0 && (
                                      <span>{rec.movie.genres.slice(0, 2).join(', ')}</span>
                                    )}
                                    <span className="tabular">{formatDuration(rec.movie.durationMinutes)}</span>
                                  </div>
                                )}

                                <p className="mt-2 text-caption text-pretty text-screen [overflow-wrap:anywhere]">{rec.reason}</p>

                                {rec.showtime && (
                                  <p className="mt-2 flex flex-wrap items-center gap-x-2 text-caption text-dust">
                                    <span>Suất gợi ý:</span>
                                    {/* Lamp Rule: amber for the time only. */}
                                    <span className="tabular font-semibold text-lamp">{formatTime(rec.showtime.startsAt)}</span>
                                    <span className="text-screen">{formatWeekdayDay(rec.showtime.startsAt)}</span>
                                    <span>{rec.showtime.format}</span>
                                  </p>
                                )}

                                <div className="mt-3 flex flex-wrap gap-2">
                                  {/* One primary button per panel (Gửi); per-movie links stay secondary. */}
                                  {rec.showtimeId && (
                                    <LinkButton
                                      to={`/showtimes/${encodeURIComponent(rec.showtimeId)}/seats`}
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => setOpen(false)}
                                    >
                                      Chọn ghế suất này
                                    </LinkButton>
                                  )}
                                  <LinkButton
                                    to={`/movies/${encodeURIComponent(rec.movieId)}`}
                                    variant={rec.showtimeId ? 'ghost' : 'secondary'}
                                    size="sm"
                                    onClick={handleDiscoveryLinkClick}
                                  >
                                    Xem chi tiết phim
                                  </LinkButton>
                                </div>
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    </>
                  )}
                </div>
              ),
            )}

            {loading && (
              <div
                aria-hidden="true"
                className="w-4/5 space-y-2 rounded-control border border-aisle bg-house px-3.5 py-3 text-caption text-dust"
              >
                <p>{LOADING_REPLY}</p>
                <LoadingSkeleton label={LOADING_REPLY} layout="text" rows={2} />
              </div>
            )}

            <div ref={endRef} />
          </div>
          {/* Announce loading outside the log so it isn't also read as a new chat message. */}
          <div role="status" className="sr-only">{loading ? LOADING_REPLY : null}</div>

          <footer className="border-t border-aisle px-3.5 py-3">
            {messages.length > 0 && (
              <div className="mb-2.5">
                <button
                  type="button"
                  aria-expanded={showSamplePrompts}
                  onClick={() => setShowSamplePrompts((prev) => !prev)}
                  className="text-caption font-medium text-dust underline decoration-seat-line underline-offset-4 hover:text-screen"
                >
                  {showSamplePrompts ? 'Ẩn câu hỏi mẫu' : 'Chọn câu hỏi mẫu'}
                </button>
                {showSamplePrompts && (
                  <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Câu hỏi mẫu">
                    {EXAMPLE_PROMPTS.map((sample) => (
                      <button
                        key={sample}
                        type="button"
                        disabled={loading}
                        onClick={() => void submitQuery(sample)}
                        className="rounded-control border border-seat-line bg-house px-2.5 py-1.5 text-left text-caption text-screen transition-colors duration-150 hover:border-lamp disabled:opacity-50"
                      >
                        {sample}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate>
              <label htmlFor={inputId} className="block text-caption font-semibold text-screen">
                Câu hỏi về phim hoặc suất chiếu
              </label>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  ref={inputRef}
                  id={inputId}
                  name="query"
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    if (inputHint) setInputHint(null)
                  }}
                  maxLength={MAX_QUERY_LENGTH}
                  autoComplete="off"
                  placeholder="Ví dụ: phim hài tối nay"
                  aria-invalid={inputHint ? true : undefined}
                  aria-describedby={inputHint ? `${inputId}-error` : undefined}
                  className={`h-11 min-w-0 flex-1 rounded-control border bg-house px-3 text-step-0 text-screen placeholder:text-dust ${inputHint ? 'border-velvet' : 'border-seat-line'}`}
                />
                <Button id="assistant-send" type="submit" size="sm" busy={loading} busyLabel="Đang gửi" className="h-11 shrink-0 px-4">
                  Gửi
                </Button>
              </div>
              {inputHint && (
                // role="alert": focus is already in the input, so the new error must announce itself.
                <p id={`${inputId}-error`} role="alert" className="mt-1.5 text-caption text-velvet">
                  {inputHint}
                </p>
              )}
            </form>
          </footer>
        </section>
      )}

      <button
        ref={launcherRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={open ? 'Đóng trợ lý gợi ý phim' : 'Mở trợ lý gợi ý phim'}
        id="assistant-toggle"
        onClick={() => {
          setHello(false)
          setOpen((prev) => !prev)
        }}
        className={`group relative inline-flex items-center justify-center font-semibold transition-transform duration-150 ease-(--ease-enter) active:scale-[.985] ${
          open
            ? 'size-13 rounded-full border border-seat-line bg-wall text-screen shadow-float hover:border-lamp'
            : 'flex-col rounded-panel'
        }`}
      >
        {open ? (
          <svg viewBox="0 0 20 20" aria-hidden="true" className="size-5">
            <path
              d="M5 5l10 10M15 5L5 15"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <>
            {hello && (
              <span aria-hidden="true" className="lumi-hello pointer-events-none absolute right-full bottom-16 mr-3 w-46 rounded-panel rounded-br-none bg-screen px-3.5 py-2.5 text-left text-caption font-semibold text-house shadow-float max-sm:hidden">
                Bạn muốn xem phim thế nào? Kể Lumi nghe.
              </span>
            )}
            <Lumi mood={hello ? 'wave' : mood} className="lumi-lean -mx-4 w-22 sm:-mx-6 sm:w-33" />
            <span className="-mt-1 hidden rounded-full bg-lamp px-3 py-1 text-caption text-house sm:block">Gợi ý phim</span>
          </>
        )}
      </button>
    </div>
  )
}
