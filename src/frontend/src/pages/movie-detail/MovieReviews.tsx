import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { getMovieApi } from '../../api/discovery'
import { getReviewEligibilityApi, listMovieReviewsApi, submitMovieReviewApi } from '../../api/reviews'
import { Button, EmptyState, ErrorState, Field, LinkButton, LoadingSkeleton, Notice, Textarea } from '../../components/ui'
import { apiErrorSentence, getApiErrorMessage } from '../../lib/apiErrorMessages'
import { formatRating, formatShortDate } from '../../lib/format'
import { useSession } from '../../lib/session'
import type { MovieDetails, Review, ReviewEligibilityReason } from '../../types/api'

/*
 * UC14 on the movie details page (FE_PLAN F3-01): the average score, the public reviews
 * (display name only, §14.3.3) and, for an eligible customer, the rating form. The server
 * decides eligibility and recomputes the average (D4); the page only shows what it returns.
 */

const PAGE_SIZE = 10
const MAX_TEXT = 2000
const RATING_WORDS = ['Rất tệ', 'Tệ', 'Bình thường', 'Hay', 'Rất hay'] as const

export interface ReviewSummary {
  averageRating: number | null
  reviewCount: number
}

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: Review[]; nextCursor: string | null; more: 'idle' | 'loading' | 'error' }

type EligibilityState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; reason: ReviewEligibilityReason }

/** "4,5 trên 5 điểm" for screen readers; the stars themselves are decoration. */
function ratingSentence(rating: number) {
  return `${Number.isInteger(rating) ? rating : formatRating(rating)} trên 5 điểm`
}

/** Five stars filled up to `value` (fractions allowed). Hidden from assistive tech: callers say the score in words. */
export function RatingStars({ value, className = 'size-4' }: { value: number; className?: string }) {
  const percent = Math.max(0, Math.min(100, (value / 5) * 100))
  return (
    <span aria-hidden="true" className="relative inline-flex shrink-0">
      <span className="flex text-seat-line">
        {Array.from({ length: 5 }, (_, i) => <Star key={i} className={className} />)}
      </span>
      <span className="absolute inset-y-0 left-0 flex overflow-hidden text-screen" style={{ width: `${percent}%` }}>
        {Array.from({ length: 5 }, (_, i) => <Star key={i} className={`${className} shrink-0`} filled />)}
      </span>
    </span>
  )
}

function Star({ className, filled = false }: { className: string; filled?: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round">
      <path d="M10 2.2 12.4 7.1l5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8L10 2.2Z" />
    </svg>
  )
}

export default function MovieReviews({
  movie,
  summary,
  onSummaryChange,
}: {
  movie: MovieDetails
  summary: ReviewSummary
  onSummaryChange: (summary: ReviewSummary) => void
}) {
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [listAttempt, setListAttempt] = useState(0)
  const submittedReview = useRef<Review | null>(null)
  const moreRequest = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    listMovieReviewsApi(movie.id, { limit: PAGE_SIZE }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return
        const review = submittedReview.current
        const items = review ? [review, ...page.items.filter((item) => item.id !== review.id)] : page.items
        setList({ status: 'ready', items, nextCursor: page.nextCursor, more: 'idle' })
      })
      .catch((err: unknown) => {
        const copy = getApiErrorMessage(err, { fallback: ['Không tải được đánh giá', 'Kiểm tra kết nối rồi thử lại.'] })
        if (copy && !submittedReview.current) setList({ status: 'error', message: copy.message })
      })
    return () => {
      controller.abort()
      moreRequest.current?.abort()
      moreRequest.current = null
    }
  }, [movie.id, listAttempt])

  const loadMore = async () => {
    if (list.status !== 'ready' || !list.nextCursor || moreRequest.current) return
    const controller = new AbortController()
    moreRequest.current = controller
    setList({ ...list, more: 'loading' })
    try {
      const page = await listMovieReviewsApi(movie.id, { limit: PAGE_SIZE, cursor: list.nextCursor }, controller.signal)
      if (controller.signal.aborted) return
      setList((prev) => {
        if (prev.status !== 'ready') return prev
        const known = new Set(prev.items.map((r) => r.id))
        return { status: 'ready', items: [...prev.items, ...page.items.filter((r) => !known.has(r.id))], nextCursor: page.nextCursor, more: 'idle' }
      })
    } catch {
      if (!controller.signal.aborted) {
        setList((prev) => (prev.status === 'ready' ? { ...prev, more: 'error' } : prev))
      }
    } finally {
      if (moreRequest.current === controller) moreRequest.current = null
    }
  }

  // A new review goes to the top at once (§14.2.1 step 7); the server copy is what is shown.
  const refreshSummary = useCallback(() => {
    getMovieApi(movie.id)
      .then((fresh) => onSummaryChange({ averageRating: fresh.averageRating, reviewCount: fresh.reviewCount }))
      .catch(() => undefined) // the list already shows the review; the average refreshes on the next visit
  }, [movie.id, onSummaryChange])

  const showSubmitted = useCallback((review: Review) => {
    submittedReview.current = review
    setList((prev) => (prev.status === 'ready'
      ? { ...prev, items: [review, ...prev.items.filter((item) => item.id !== review.id)] }
      : { status: 'ready', items: [review], nextCursor: null, more: 'idle' }))
    refreshSummary()
  }, [refreshSummary])

  const reloadList = useCallback(() => {
    setList({ status: 'loading' })
    setListAttempt((n) => n + 1)
  }, [])

  const showDuplicate = useCallback(() => {
    reloadList()
    refreshSummary()
  }, [refreshSummary, reloadList])

  return (
    <section aria-labelledby="reviews-h" className="mx-auto w-full max-w-content px-4 pb-24 pt-4 sm:px-6">
      <h2 id="reviews-h" className="display-wide heading-rule text-step-3 font-bold sm:text-step-4">
        Đánh giá của khán giả
      </h2>

      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[22rem_minmax(0,1fr)] lg:gap-14">
        <div className="min-w-0 space-y-6">
          <SummaryBlock summary={summary} />
          <WriteReviewForAccount movie={movie} onSubmitted={showSubmitted} onDuplicate={showDuplicate} />
        </div>

        <div className="min-w-0">
          {list.status === 'loading' && <LoadingSkeleton label="Đang tải đánh giá" layout="text" rows={4} />}
          {list.status === 'error' && (
            <ErrorState headingLevel={3} title="Không tải được đánh giá" description={list.message} onRetry={reloadList} />
          )}
          {list.status === 'ready' && list.items.length === 0 && (
            <EmptyState
              illustration="reviews"
              headingLevel={3}
              title="Chưa có đánh giá nào"
              description="Khách đã xem phim tại rạp có thể là người đầu tiên chấm điểm."
            />
          )}
          {list.status === 'ready' && list.items.length > 0 && (
            <>
              <ul aria-label={`Đánh giá phim ${movie.title}`} className="divide-y divide-aisle border-y border-aisle">
                {list.items.map((review) => <ReviewItem key={review.id} review={review} />)}
              </ul>
              {list.nextCursor && (
                <div className="mt-5 space-y-3">
                  {list.more === 'error' && (
                    <p role="alert" className="text-caption text-velvet">Không tải thêm được đánh giá. Thử lại.</p>
                  )}
                  <Button id="reviews-load-more" variant="secondary" busy={list.more === 'loading'} busyLabel="Đang tải" onClick={() => void loadMore()}>
                    Xem thêm đánh giá
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  )
}

function SummaryBlock({ summary }: { summary: ReviewSummary }) {
  const { averageRating, reviewCount } = summary
  if (averageRating === null || reviewCount === 0) {
    return <p className="text-dust">Phim chưa có điểm đánh giá.</p>
  }
  return (
    <div className="flex items-center gap-4">
      <p className="tabular text-step-5 font-bold leading-none">
        {formatRating(averageRating)}
        <span className="sr-only"> trên 5 điểm</span>
      </p>
      <div>
        <RatingStars value={averageRating} className="size-5" />
        <p className="mt-1 text-caption text-dust">
          Trung bình từ <span className="tabular">{reviewCount}</span> lượt đánh giá
        </p>
      </div>
    </div>
  )
}

function ReviewItem({ review }: { review: Review }) {
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 wrap-anywhere font-semibold text-screen">{review.displayName}</p>
        <p className="tabular text-caption text-dust">{formatShortDate(review.createdAt)}</p>
      </div>
      <p className="mt-1.5 flex items-center gap-2 text-caption text-screen">
        <RatingStars value={review.rating} />
        <span>
          <span className="sr-only">{ratingSentence(review.rating)}, </span>
          <span aria-hidden="true">{review.rating}/5, </span>
          {RATING_WORDS[review.rating - 1] ?? ''}
        </span>
      </p>
      {review.text.trim() && (
        <p className="mt-2.5 max-w-prose whitespace-pre-line wrap-anywhere text-pretty text-screen">{review.text}</p>
      )}
    </li>
  )
}

/** Remounts the write area per account, so one customer's eligibility never shows for another. */
function WriteReviewForAccount(props: { movie: MovieDetails; onSubmitted: (review: Review) => void; onDuplicate: () => void }) {
  const { session } = useSession()
  return <WriteReview key={session?.user.id ?? 'guest'} {...props} />
}

/** The write area: login prompt, eligibility answer or the form (§14.2.1 steps 1–3, alt flows 1, 3, 4). */
function WriteReview({
  movie,
  onSubmitted,
  onDuplicate,
}: {
  movie: MovieDetails
  onSubmitted: (review: Review) => void
  onDuplicate: () => void
}) {
  const { session, status, retrySession, verifySession } = useSession()
  const { pathname, search } = useLocation()
  const isCustomer = status === 'authenticated' && session?.user.role === 'CUSTOMER'
  const [eligibility, setEligibility] = useState<EligibilityState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [submitted, setSubmitted] = useState(false)
  const confirmationRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (submitted) confirmationRef.current?.focus()
  }, [submitted])

  useEffect(() => {
    if (!isCustomer) return
    const controller = new AbortController()
    getReviewEligibilityApi(movie.id, controller.signal)
      .then((res) => setEligibility({ status: 'ready', reason: res.eligible ? 'ELIGIBLE' : res.reason }))
      .catch((err: unknown) => {
        if (err instanceof ApiHttpError && err.status === 401) void verifySession(true)
        const copy = getApiErrorMessage(err, { fallback: ['Chưa kiểm tra được quyền đánh giá', 'Kiểm tra kết nối rồi thử lại.'] })
        if (copy) setEligibility({ status: 'error', message: apiErrorSentence(copy) })
      })
    return () => controller.abort()
  }, [isCustomer, movie.id, attempt, verifySession])

  if (status === 'checking') return <LoadingSkeleton label="Đang kiểm tra đăng nhập" layout="text" rows={2} />

  if (status === 'error') {
    return (
      <Notice tone="warning" title="Chưa kiểm tra được đăng nhập" action={<Button variant="secondary" size="sm" onClick={() => void retrySession()}>Thử lại</Button>}>
        Kiểm tra kết nối để gửi đánh giá. Danh sách đánh giá vẫn xem được.
      </Notice>
    )
  }

  if (!session) {
    return (
      <div className="rounded-panel border border-aisle bg-wall p-5">
        <p className="font-semibold text-screen">Bạn đã xem phim này?</p>
        <p className="mt-1 text-caption text-dust">Đăng nhập bằng tài khoản đã đặt vé để chấm điểm và viết nhận xét.</p>
        <LinkButton to={`/login?redirect=${encodeURIComponent(pathname + search)}`} variant="secondary" size="sm" className="mt-4">
          Đăng nhập để đánh giá
        </LinkButton>
      </div>
    )
  }

  if (!isCustomer) {
    return <p className="text-caption text-dust">Chỉ tài khoản khách hàng mới gửi được đánh giá.</p>
  }

  if (submitted) {
    return (
      <div ref={confirmationRef} tabIndex={-1} aria-label="Đã gửi đánh giá của bạn" className="rounded-control">
        <Notice tone="success" title="Đã gửi đánh giá của bạn">
          Đánh giá đã hiện ở đầu danh sách. Mỗi tài khoản đánh giá một phim một lần.
        </Notice>
      </div>
    )
  }

  if (eligibility.status === 'loading') return <LoadingSkeleton label="Đang kiểm tra quyền đánh giá" layout="text" rows={2} />

  if (eligibility.status === 'error') {
    return (
      <Notice tone="error" title="Chưa kiểm tra được quyền đánh giá" action={<Button variant="secondary" size="sm" onClick={() => { setEligibility({ status: 'loading' }); setAttempt((n) => n + 1) }}>Thử lại</Button>}>
        {eligibility.message}
      </Notice>
    )
  }

  if (eligibility.reason === 'ALREADY_REVIEWED') {
    return (
      <Notice tone="info" title="Bạn đã đánh giá phim này">
        Mỗi tài khoản đánh giá một phim một lần. Đánh giá của bạn nằm trong danh sách.
      </Notice>
    )
  }

  if (eligibility.reason === 'NO_USED_TICKET') {
    return (
      <Notice tone="info" title="Bạn chưa thể đánh giá phim này">
        Cần một đơn đã thanh toán và vé đã được soát khi vào rạp xem phim này. Sau buổi chiếu, quay lại đây để chấm điểm.
      </Notice>
    )
  }

  return (
    <ReviewForm
      movie={movie}
      onSubmitted={(review) => {
        setSubmitted(true)
        onSubmitted(review)
      }}
      onRejected={(reason) => {
        setEligibility({ status: 'ready', reason })
        if (reason === 'ALREADY_REVIEWED') onDuplicate()
      }}
    />
  )
}

function ReviewForm({
  movie,
  onSubmitted,
  onRejected,
}: {
  movie: MovieDetails
  onSubmitted: (review: Review) => void
  onRejected: (reason: Exclude<ReviewEligibilityReason, 'ELIGIBLE'>) => void
}) {
  const { verifySession } = useSession()
  const [rating, setRating] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [ratingError, setRatingError] = useState<string>()
  const [textError, setTextError] = useState<string>()
  const [formError, setFormError] = useState<{ title: string; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  // One key per payload: an exact retry reuses it, any edit starts a new request (API_GUIDE idempotency).
  const keyRef = useRef<string | null>(null)
  const firstStarRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const ids = { ratingError: useId(), text: "reviews-text" }

  const edit = () => {
    keyRef.current = null
    setFormError(null)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (sending.current) return
    if (rating === null) {
      setRatingError('Chọn số sao từ 1 đến 5.')
      firstStarRef.current?.focus()
      return
    }
    if (text.length > MAX_TEXT) {
      setTextError(`Rút gọn nhận xét còn tối đa ${MAX_TEXT.toLocaleString('vi-VN')} ký tự.`)
      textRef.current?.focus()
      return
    }
    keyRef.current ??= generateIdempotencyKey('review')
    sending.current = true
    setBusy(true)
    setFormError(null)
    try {
      const trimmed = text.trim()
      const review = await submitMovieReviewApi(movie.id, trimmed ? { rating, text: trimmed } : { rating }, keyRef.current)
      keyRef.current = null
      onSubmitted(review)
    } catch (err: unknown) {
      const code = err instanceof ApiHttpError ? err.body.code : undefined
      if (code === 'REVIEW_ALREADY_EXISTS') return onRejected('ALREADY_REVIEWED')
      if (code === 'REVIEW_INELIGIBLE') return onRejected('NO_USED_TICKET')
      if (err instanceof ApiHttpError && err.status === 422) {
        const fields = new Set(err.body.details.map(({ field }) => field))
        if (fields.has('rating')) setRatingError('Chọn số sao từ 1 đến 5.')
        if (fields.has('text')) setTextError(`Nhận xét tối đa ${MAX_TEXT.toLocaleString('vi-VN')} ký tự.`)
        if (fields.has('rating')) firstStarRef.current?.focus()
        else if (fields.has('text')) textRef.current?.focus()
      }
      if (err instanceof ApiHttpError && err.status === 401) void verifySession(true)
      const copy = getApiErrorMessage(err, { fallback: ['Chưa gửi được đánh giá', 'Kiểm tra kết nối rồi gửi lại.'] })
      if (copy) setFormError(copy)
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const ratingDescribedBy = ratingError ? ids.ratingError : undefined

  return (
    <form onSubmit={submit} noValidate className="space-y-5 rounded-panel border border-aisle bg-wall p-5">
      <fieldset aria-describedby={ratingDescribedBy}>
        <legend className="font-semibold text-screen">
          Điểm của bạn <span aria-hidden="true" className="text-velvet">*</span>
        </legend>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex">
            {RATING_WORDS.map((word, i) => {
              const value = i + 1
              const lit = rating !== null && value <= rating
              return (
                <label
                  key={value}
                  className="group relative grid size-11 cursor-pointer place-items-center rounded-control has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-lamp"
                >
                  <input
                    ref={i === 0 ? firstStarRef : undefined}
                    type="radio"
                    id={`reviews-rating-${value}`}
                    name="rating"
                    value={value}
                    checked={rating === value}
                    required
                    aria-invalid={ratingError ? true : undefined}
                    aria-describedby={ratingDescribedBy}
                    onChange={() => {
                      setRating(value)
                      setRatingError(undefined)
                      edit()
                    }}
                    className="peer sr-only"
                  />
                  <span className="sr-only">{`${value} sao, ${word}`}</span>
                  {/* Lamp Rule: the chosen stars are a selection. */}
                  <Star className={`size-7 transition-colors duration-150 ${lit ? 'text-lamp' : 'text-seat-line group-hover:text-dust'}`} filled={lit} />
                </label>
              )
            })}
          </div>
          <p aria-hidden="true" className="text-caption text-dust">
            {rating === null ? 'Chưa chọn' : `${rating}/5, ${RATING_WORDS[rating - 1]}`}
          </p>
        </div>
        {ratingError && (
          <p id={ids.ratingError} className="mt-1.5 text-caption text-velvet">{ratingError}</p>
        )}
      </fieldset>

      <Field
        id={ids.text}
        label="Nhận xét (không bắt buộc)"
        hint={`${text.length.toLocaleString('vi-VN')}/${MAX_TEXT.toLocaleString('vi-VN')} ký tự`}
        error={textError}
      >
        <Textarea
          name="text"
          ref={textRef}
          rows={4}
          value={text}
          maxLength={MAX_TEXT}
          placeholder="Điều bạn thích hoặc chưa thích ở phim"
          onChange={(e) => {
            setText(e.target.value)
            setTextError(undefined)
            edit()
          }}
        />
      </Field>

      {formError && <Notice title={formError.title}>{formError.message}</Notice>}

      <Button id="reviews-submit" type="submit" busy={busy} busyLabel="Đang gửi">Gửi đánh giá</Button>
    </form>
  )
}
