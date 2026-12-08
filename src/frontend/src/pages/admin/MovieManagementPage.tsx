import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import {
  createMovieApi,
  getAdminMovieApi,
  listAdminMoviesApi,
  updateMovieApi,
} from '../../api/adminMovies'
import { ApiHttpError } from '../../api/client'
import AgeBadge from '../../components/movie/AgeBadge'
import {
  Button,
  ConfirmDialog,
  CursorPagination,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingSkeleton,
  Notice,
  Panel,
  Select,
  StatusBadge,
  Textarea,
  type Column,
} from '../../components/ui'
import { useCapabilities } from '../../lib/capabilities'
import { formatDuration } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Movie, MovieDetails, MovieInput, MovieStatus, MovieUpdate, ScreenFormat } from '../../types/api'

const PAGE_SIZE = 20
const ALL_FORMATS: ScreenFormat[] = ['2D', '3D', 'IMAX']

const MOVIE_STATUS_OPTIONS: { value: MovieStatus; label: string }[] = [
  { value: 'NOW_SHOWING', label: 'Đang chiếu' },
  { value: 'COMING_SOON', label: 'Sắp chiếu' },
  { value: 'INACTIVE', label: 'Ngưng hoạt động' },
]

interface MovieFormValues {
  title: string
  synopsis: string
  genresText: string
  durationMinutes: string
  supportedFormats: ScreenFormat[]
  ageRating: string
  status: MovieStatus
  posterUrl: string
  backdropUrl: string
  trailerUrl: string
}

interface FormErrors {
  title?: string
  genresText?: string
  durationMinutes?: string
  supportedFormats?: string
  ageRating?: string
  posterUrl?: string
  backdropUrl?: string
  trailerUrl?: string
}

interface SubmitError {
  code: string
  title: string
  message: string
  currentVersion?: number
}

function emptyForm(defaultAgeRating: string): MovieFormValues {
  return {
    title: '',
    synopsis: '',
    genresText: '',
    durationMinutes: '120',
    supportedFormats: ['2D'],
    ageRating: defaultAgeRating,
    status: 'NOW_SHOWING',
    posterUrl: '',
    backdropUrl: '',
    trailerUrl: '',
  }
}

function movieToForm(movie: MovieDetails): MovieFormValues {
  return {
    title: movie.title,
    synopsis: movie.synopsis ?? '',
    genresText: movie.genres.join(', '),
    durationMinutes: String(movie.durationMinutes),
    supportedFormats: movie.supportedFormats.slice(),
    ageRating: movie.ageRating,
    status: movie.status,
    posterUrl: movie.posterUrl ?? '',
    backdropUrl: movie.backdropUrl ?? '',
    trailerUrl: movie.trailerUrl ?? '',
  }
}

function parseGenres(raw: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      result.push(trimmed)
    }
  }
  return result
}

function isValidHttpsUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  if (!trimmed.startsWith('https://') || trimmed.length > 2048) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

const BUNDLED_BACKDROP = /^\/backdrops\/[A-Za-z0-9][A-Za-z0-9_-]*[.](?:avif|jpe?g|png|webp)$/

function validateForm(values: MovieFormValues, allowedAgeRatings: string[]): { errors: FormErrors; parsed?: MovieInput } {
  const errors: FormErrors = {}
  const title = values.title.trim()
  if (!title) errors.title = 'Vui lòng nhập tên phim.'
  else if (title.length > 200) errors.title = 'Tên phim không vượt quá 200 ký tự.'

  const genres = parseGenres(values.genresText)
  if (genres.length === 0) errors.genresText = 'Nhập ít nhất một thể loại (phân cách bằng dấu phẩy).'
  else if (genres.length > 10) errors.genresText = 'Tối đa 10 thể loại cho mỗi phim.'
  else if (genres.some((g) => g.length > 60)) errors.genresText = 'Mỗi thể loại không vượt quá 60 ký tự.'

  const duration = Number(values.durationMinutes)
  if (!Number.isInteger(duration) || duration < 1 || duration > 600) {
    errors.durationMinutes = 'Thời lượng phải là số nguyên từ 1 đến 600 phút.'
  }

  if (values.supportedFormats.length === 0) {
    errors.supportedFormats = 'Chọn ít nhất một định dạng chiếu.'
  }

  if (!values.ageRating || (allowedAgeRatings.length > 0 && !allowedAgeRatings.includes(values.ageRating))) {
    errors.ageRating = 'Chọn phân loại độ tuổi hợp lệ.'
  }

  if (!isValidHttpsUrl(values.posterUrl)) {
    errors.posterUrl = 'Đường dẫn poster phải bắt đầu bằng https:// (tối đa 2048 ký tự).'
  }
  const backdropUrl = values.backdropUrl.trim()
  const bundledBackdrop = backdropUrl.length <= 2048 && BUNDLED_BACKDROP.test(backdropUrl)
  if (!isValidHttpsUrl(backdropUrl) && !bundledBackdrop) {
    errors.backdropUrl = 'Nhập URL HTTPS hoặc đường dẫn ảnh có sẵn trong /backdrops/ (tối đa 2048 ký tự).'
  }
  if (!isValidHttpsUrl(values.trailerUrl)) {
    errors.trailerUrl = 'Đường dẫn trailer phải bắt đầu bằng https:// (tối đa 2048 ký tự).'
  }

  if (Object.keys(errors).length > 0) return { errors }

  return {
    errors,
    parsed: {
      title,
      synopsis: values.synopsis.trim() || null,
      genres,
      durationMinutes: duration,
      supportedFormats: values.supportedFormats,
      ageRating: values.ageRating,
      status: values.status,
      posterUrl: values.posterUrl.trim() || null,
      backdropUrl: backdropUrl || null,
      trailerUrl: values.trailerUrl.trim() || null,
    },
  }
}

function describeMovieMutationError(err: unknown): SubmitError {
  if (err instanceof ApiHttpError) {
    const code = err.body.code
    if (err.status === 409 && code === 'MOVIE_DUPLICATE') {
      return {
        code,
        title: 'Phim đã tồn tại trong danh mục (409 MOVIE_DUPLICATE)',
        message: 'Đã có phim trùng tên, thời lượng và độ tuổi. Hãy kiểm tra lại danh sách hoặc điều chỉnh thông tin phim.',
      }
    }
    if (err.status === 409 && code === 'DURATION_SCHEDULE_CONFLICT') {
      return {
        code,
        title: 'Thời lượng mới xung đột lịch chiếu (409 DURATION_SCHEDULE_CONFLICT)',
        message:
          'Không thể tăng thời lượng vì làm các suất chiếu sắp tới của phim này chồng lấn suất khác (tính cả thời gian dọn phòng). Hãy điều chỉnh lịch chiếu trước.',
      }
    }
    if (err.status === 409 && code === 'VERSION_CONFLICT') {
      const currentVersion = err.body.context?.currentVersion
      return {
        code,
        title: 'Xung đột phiên bản dữ liệu (409 VERSION_CONFLICT)',
        message:
          currentVersion !== undefined
            ? `Phim vừa được quản trị viên khác cập nhật lên phiên bản v${currentVersion}. Tải lại dữ liệu mới nhất trước khi lưu thay đổi.`
            : 'Phim vừa được cập nhật ở nơi khác. Tải lại dữ liệu mới nhất trước khi lưu thay đổi.',
        currentVersion,
      }
    }
    if (err.status === 422) {
      const detailText = err.body.details.map((d) => `${d.field}: ${d.reason}`).join('; ')
      return {
        code,
        title: 'Dữ liệu phim chưa hợp lệ',
        message: detailText || err.body.message,
      }
    }
    return {
      code,
      title: `Không thể lưu phim (${err.status} ${code})`,
      message: err.body.message,
    }
  }
  return {
    code: 'UNKNOWN_ERROR',
    title: 'Không thể lưu phim',
    message: 'Không kết nối được tới máy chủ. Kiểm tra kết nối mạng rồi thử lại.',
  }
}

/**
 * FE-09 (UC07) — Quản lý danh mục phim cho quản trị viên (/admin/movies).
 * Kết nối listAdminMovies, createMovie, getAdminMovie, updateMovie.
 */
export default function MovieManagementPage() {
  usePageTitle('Quản lý danh mục phim')
  const { ageRatings } = useCapabilities()
  const defaultAgeRating = ageRatings[0] ?? 'P'

  const [attempt, setAttempt] = useState(0)
  const [listState, setListState] = useState<{
    attempt: number
    status: 'ready' | 'error'
    items: Movie[]
    nextCursor: string | null
    errorMessage?: string
  } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)

  // Client-side filters (backend GET /admin/movies only accepts limit + cursor).
  const [searchText, setSearchText] = useState('')
  const [statusFilter, setStatusFilter] = useState<MovieStatus | 'ALL'>('ALL')
  const [genreFilter, setGenreFilter] = useState('')

  // Editor state: null = hidden, 'create' = new movie, Movie = editing existing record.
  const [editorMode, setEditorMode] = useState<null | 'create' | Movie>(null)
  const [loadingMovieId, setLoadingMovieId] = useState<string | null>(null)
  const [formValues, setFormValues] = useState<MovieFormValues>(() => emptyForm(defaultAgeRating))
  const [formErrors, setFormErrors] = useState<FormErrors>({})
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<SubmitError | null>(null)

  // Feedback banner above list.
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'error'; title: string; message: string } | null>(
    null,
  )

  // Soft-deactivate confirm dialog.
  const [deactivateTarget, setDeactivateTarget] = useState<Movie | null>(null)
  const [deactivating, setDeactivating] = useState(false)
  const [deactivateError, setDeactivateError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    listAdminMoviesApi({ limit: PAGE_SIZE }, controller.signal)
      .then((page) => {
        if (!alive) return
        setListState({
          attempt,
          status: 'ready',
          items: page.items,
          nextCursor: page.nextCursor,
        })
        setLoadMoreError(null)
      })
      .catch((err: unknown) => {
        if (!alive) return
        const message =
          err instanceof ApiHttpError
            ? err.body.message
            : 'Máy chủ chưa phản hồi. Kiểm tra kết nối mạng rồi thử lại.'
        setListState({
          attempt,
          status: 'error',
          items: [],
          nextCursor: null,
          errorMessage: message,
        })
      })
    return () => {
      alive = false
      controller.abort()
    }
  }, [attempt])

  const currentList = listState?.attempt === attempt ? listState : null
  const isLoading = currentList === null
  const isError = currentList?.status === 'error'
  const items = useMemo(() => (currentList?.status === 'ready' ? currentList.items : []), [currentList])
  const nextCursor = currentList?.status === 'ready' ? currentList.nextCursor : null

  const upsertMovieInList = useCallback((saved: Movie) => {
    setListState((prev) => {
      if (!prev || prev.status !== 'ready') return prev
      const exists = prev.items.some((m) => m.id === saved.id)
      return {
        ...prev,
        items: exists ? prev.items.map((m) => (m.id === saved.id ? saved : m)) : [saved, ...prev.items],
      }
    })
  }, [])

  const handleLoadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    setLoadMoreError(null)
    listAdminMoviesApi({ limit: PAGE_SIZE, cursor: nextCursor })
      .then((page) => {
        setListState((prev) => {
          if (!prev || prev.status !== 'ready') return prev
          const seen = new Set(prev.items.map((m) => m.id))
          const appended = page.items.filter((m) => !seen.has(m.id))
          return {
            ...prev,
            items: [...prev.items, ...appended],
            nextCursor: page.nextCursor,
          }
        })
      })
      .catch((err: unknown) => {
        setLoadMoreError(err instanceof ApiHttpError ? err.body.message : 'Không tải thêm được trang tiếp theo.')
      })
      .finally(() => setLoadingMore(false))
  }, [nextCursor, loadingMore])

  const allGenres = useMemo(() => {
    const set = new Set<string>()
    for (const m of items) {
      for (const g of m.genres) set.add(g)
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'vi'))
  }, [items])

  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    return items.filter((m) => {
      if (statusFilter !== 'ALL' && m.status !== statusFilter) return false
      if (genreFilter && !m.genres.some((g) => g.toLowerCase() === genreFilter.toLowerCase())) return false
      if (q && !m.title.toLowerCase().includes(q)) return false
      return true
    })
  }, [items, searchText, statusFilter, genreFilter])

  const hasFilters = searchText.trim() !== '' || statusFilter !== 'ALL' || genreFilter !== ''

  const openCreate = () => {
    setFeedback(null)
    setSubmitError(null)
    setFormErrors({})
    setFormValues(emptyForm(defaultAgeRating))
    setEditorMode('create')
  }

  const openEdit = useCallback(async (movie: Movie) => {
    setFeedback(null)
    setSubmitError(null)
    setFormErrors({})
    setLoadingMovieId(movie.id)
    try {
      const fresh = await getAdminMovieApi(movie.id)
      upsertMovieInList(fresh)
      setFormValues(movieToForm(fresh))
      setEditorMode(fresh)
    } catch (err: unknown) {
      setFeedback({
        tone: 'error',
        title: 'Không tải được chi tiết phim',
        message: err instanceof ApiHttpError ? err.body.message : 'Vui lòng thử lại sau.',
      })
    } finally {
      setLoadingMovieId(null)
    }
  }, [upsertMovieInList])

  const reloadEditingMovie = async () => {
    if (!editorMode || editorMode === 'create') return
    setLoadingMovieId(editorMode.id)
    try {
      const fresh = await getAdminMovieApi(editorMode.id)
      upsertMovieInList(fresh)
      setFormValues(movieToForm(fresh))
      setEditorMode(fresh)
      setSubmitError(null)
      setFormErrors({})
    } catch (err: unknown) {
      setSubmitError(describeMovieMutationError(err))
    } finally {
      setLoadingMovieId(null)
    }
  }

  const toggleFormat = (format: ScreenFormat) => {
    setFormValues((prev) => {
      const has = prev.supportedFormats.includes(format)
      const next = has ? prev.supportedFormats.filter((f) => f !== format) : [...prev.supportedFormats, format]
      return { ...prev, supportedFormats: next }
    })
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!editorMode) return

    const { errors, parsed } = validateForm(formValues, ageRatings)
    setFormErrors(errors)
    if (!parsed) return

    setSubmitting(true)
    setSubmitError(null)
    try {
      if (editorMode === 'create') {
        const created = await createMovieApi(parsed)
        upsertMovieInList(created)
        setEditorMode(null)
        setFeedback(
          created.titleReviewRequired
            ? {
                tone: 'warning',
                title: `Đã thêm phim “${created.title}” (cần rà soát trùng tên)`,
                message:
                  'Danh mục đã có phim khác trùng tên chuẩn hoá (khác thời lượng hoặc độ tuổi). Hãy kiểm tra để tránh nhầm lẫn.',
              }
            : {
                tone: 'success',
                title: `Đã thêm phim “${created.title}”`,
                message: `Phiên bản hiện tại: v${created.version}.`,
              },
        )
      } else {
        const payload: MovieUpdate = {
          expectedVersion: editorMode.version,
          ...parsed,
        }
        const updated = await updateMovieApi(editorMode.id, payload)
        upsertMovieInList(updated)
        setEditorMode(null)
        setFeedback(
          updated.titleReviewRequired
            ? {
                tone: 'warning',
                title: `Đã cập nhật phim “${updated.title}” (cần rà soát trùng tên)`,
                message: `Đã lưu lên phiên bản v${updated.version}. Có phim khác cùng tên chuẩn hoá trong danh mục.`,
              }
            : {
                tone: 'success',
                title: `Đã cập nhật phim “${updated.title}”`,
                message: `Phiên bản mới: v${updated.version}.`,
              },
        )
      }
    } catch (err: unknown) {
      setSubmitError(describeMovieMutationError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmDeactivate = async () => {
    if (!deactivateTarget) return
    setDeactivating(true)
    setDeactivateError(null)
    try {
      const updated = await updateMovieApi(deactivateTarget.id, {
        expectedVersion: deactivateTarget.version,
        status: 'INACTIVE',
      })
      upsertMovieInList(updated)
      if (editorMode && editorMode !== 'create' && editorMode.id === updated.id) {
        setEditorMode(updated)
        setFormValues(movieToForm(updated))
      }
      setDeactivateTarget(null)
      setFeedback({
        tone: 'success',
        title: `Đã vô hiệu hoá phim “${updated.title}”`,
        message: 'Phim đã chuyển sang trạng thái Ngưng hoạt động và không còn hiển thị cho khách hàng.',
      })
    } catch (err: unknown) {
      const described = describeMovieMutationError(err)
      setDeactivateError(described.message)
      if (err instanceof ApiHttpError && err.status === 409 && err.body.code === 'VERSION_CONFLICT') {
        // Refresh the target record in background so the next attempt has the latest version.
        getAdminMovieApi(deactivateTarget.id)
          .then((fresh) => {
            upsertMovieInList(fresh)
            setDeactivateTarget(fresh)
          })
          .catch(() => undefined)
      }
    } finally {
      setDeactivating(false)
    }
  }

  const columns: Column<Movie>[] = useMemo(
    () => [
      {
        key: 'title',
        header: 'Phim',
        render: (movie) => (
          <div>
            <p className="font-semibold text-screen">{movie.title}</p>
            <p className="mt-0.5 text-caption text-dust">{movie.genres.join(', ') || 'Chưa gắn thể loại'}</p>
            {movie.titleReviewRequired && (
              <p className="mt-1 text-caption font-semibold text-lamp">Cần rà soát trùng tên</p>
            )}
          </div>
        ),
      },
      {
        key: 'ageRating',
        header: 'Độ tuổi',
        render: (movie) => <AgeBadge rating={movie.ageRating} />,
      },
      {
        key: 'duration',
        header: 'Thời lượng',
        tabular: true,
        render: (movie) => <span>{formatDuration(movie.durationMinutes)}</span>,
      },
      {
        key: 'formats',
        header: 'Định dạng',
        render: (movie) => <span>{movie.supportedFormats.join(', ')}</span>,
      },
      {
        key: 'status',
        header: 'Trạng thái',
        render: (movie) => <StatusBadge status={movie.status} />,
      },
      {
        key: 'version',
        header: 'Phiên bản',
        align: 'right',
        tabular: true,
        render: (movie) => <span className="text-dust">v{movie.version}</span>,
      },
      {
        key: 'actions',
        header: 'Thao tác',
        align: 'right',
        render: (movie) => (
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              busy={loadingMovieId === movie.id}
              busyLabel="Đang mở…"
              onClick={() => void openEdit(movie)}
            >
              Chỉnh sửa
            </Button>
            {movie.status !== 'INACTIVE' && (
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setDeactivateError(null)
                  setDeactivateTarget(movie)
                }}
              >
                Vô hiệu hoá
              </Button>
            )}
          </div>
        ),
      },
    ],
    [loadingMovieId, openEdit],
  )

  const searchFilterId = useId()
  const statusFilterId = useId()
  const genreFilterId = useId()
  const titleId = useId()
  const synopsisId = useId()
  const genresId = useId()
  const durationId = useId()
  const ageId = useId()
  const statusId = useId()
  const posterId = useId()
  const backdropId = useId()
  const trailerId = useId()

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="display-wide text-step-3 font-bold">Quản lý danh mục phim</h1>
          <p className="mt-1 text-dust">
            Thêm mới, cập nhật thông tin phim và vô hiệu hoá phim không còn chiếu (giữ nguyên dữ liệu lịch sử).
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Làm mới
          </Button>
          <Button onClick={openCreate}>Thêm phim mới</Button>
        </div>
      </div>

      {feedback && (
        <Notice tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Notice>
      )}

      {editorMode && (
        <Panel>
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-aisle pb-4">
            <div>
              <h2 className="display-wide text-step-2 font-bold">
                {editorMode === 'create' ? 'Thêm phim mới' : `Chỉnh sửa phim: ${editorMode.title}`}
              </h2>
              <p className="mt-1 text-caption text-dust">
                {editorMode === 'create'
                  ? 'Điền thông tin phim theo chuẩn phân loại của rạp.'
                  : `Đang chỉnh sửa dựa trên phiên bản v${editorMode.version} (expectedVersion sẽ được gửi khi lưu).`}
              </p>
            </div>
            <Button variant="ghost" size="sm" disabled={submitting} onClick={() => setEditorMode(null)}>
              Đóng biểu mẫu
            </Button>
          </div>

          {submitError && (
            <div className="mt-4 grid gap-3">
              <Notice tone="error" title={submitError.title}>
                {submitError.message}
              </Notice>
              {submitError.code === 'VERSION_CONFLICT' && editorMode !== 'create' && (
                <div>
                  <Button
                    variant="secondary"
                    size="sm"
                    busy={loadingMovieId === editorMode.id}
                    busyLabel="Đang tải lại…"
                    onClick={() => void reloadEditingMovie()}
                  >
                    Tải lại dữ liệu mới nhất
                  </Button>
                </div>
              )}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-5 grid gap-5">
            <div className="grid gap-5 md:grid-cols-2">
              <Field id={titleId} label="Tên phim" required error={formErrors.title}>
                <Input
                  value={formValues.title}
                  maxLength={200}
                  placeholder="Ví dụ: Hành trình phương Nam"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, title: e.target.value }))}
                />
              </Field>

              <Field
                id={genresId}
                label="Thể loại"
                required
                hint="Phân cách các thể loại bằng dấu phẩy (1 đến 10 thể loại)."
                error={formErrors.genresText}
              >
                <Input
                  value={formValues.genresText}
                  placeholder="Ví dụ: Hành động, Tâm lý"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, genresText: e.target.value }))}
                />
              </Field>
            </div>

            <Field id={synopsisId} label="Tóm tắt phim" hint="Có thể để trống.">
              <Textarea
                value={formValues.synopsis}
                onChange={(e) => setFormValues((prev) => ({ ...prev, synopsis: e.target.value }))}
              />
            </Field>

            <div className="grid gap-5 md:grid-cols-3">
              <Field
                id={durationId}
                label="Thời lượng (phút)"
                required
                hint="Số nguyên từ 1 đến 600 phút."
                error={formErrors.durationMinutes}
              >
                <Input
                  type="number"
                  min={1}
                  max={600}
                  step={1}
                  value={formValues.durationMinutes}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, durationMinutes: e.target.value }))}
                />
              </Field>

              <Field id={ageId} label="Phân loại độ tuổi" required error={formErrors.ageRating}>
                <Select
                  value={formValues.ageRating}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, ageRating: e.target.value }))}
                >
                  {ageRatings.map((rating) => (
                    <option key={rating} value={rating}>
                      {rating}
                    </option>
                  ))}
                </Select>
              </Field>

              <Field id={statusId} label="Trạng thái" required>
                <Select
                  value={formValues.status}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, status: e.target.value as MovieStatus }))}
                >
                  {MOVIE_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            <fieldset>
              <legend className="font-semibold text-screen">
                Định dạng hỗ trợ
                <span aria-hidden="true" className="ml-1 text-velvet">
                  *
                </span>
              </legend>
              <div className="mt-2 flex flex-wrap gap-3">
                {ALL_FORMATS.map((format) => {
                  const selected = formValues.supportedFormats.includes(format)
                  return (
                    <button
                      key={format}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleFormat(format)}
                      className={`rounded-control border px-4 py-2 font-semibold transition-colors duration-150 ${
                        selected
                          ? 'border-lamp bg-lamp text-house'
                          : 'border-seat-line bg-house text-screen hover:border-lamp'
                      }`}
                    >
                      {format}
                    </button>
                  )
                })}
              </div>
              {formErrors.supportedFormats && (
                <p className="mt-1.5 text-caption text-velvet">{formErrors.supportedFormats}</p>
              )}
            </fieldset>

            <div className="grid gap-5 md:grid-cols-2">
              <Field
                id={posterId}
                label="Đường dẫn ảnh poster"
                hint="Để trống nếu chưa có; nếu nhập phải dùng https://."
                error={formErrors.posterUrl}
              >
                <Input
                  type="url"
                  value={formValues.posterUrl}
                  placeholder="https://example.com/posters/movie.jpg"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, posterUrl: e.target.value }))}
                />
              </Field>

              <Field
                id={backdropId}
                label="Đường dẫn ảnh nền"
                hint="Dùng ảnh ngang. Bạn có thể để trống."
                error={formErrors.backdropUrl}
              >
                <Input
                  type="text"
                  inputMode="url"
                  value={formValues.backdropUrl}
                  placeholder="https://example.com/backdrops/movie.jpg"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, backdropUrl: e.target.value }))}
                />
              </Field>

              <Field
                id={trailerId}
                label="Đường dẫn trailer"
                hint="Để trống nếu chưa có; nếu nhập phải dùng https://."
                error={formErrors.trailerUrl}
              >
                <Input
                  type="url"
                  value={formValues.trailerUrl}
                  placeholder="https://example.com/trailers/movie"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, trailerUrl: e.target.value }))}
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-aisle pt-4">
              <Button variant="secondary" disabled={submitting} onClick={() => setEditorMode(null)}>
                Huỷ
              </Button>
              <Button type="submit" busy={submitting} busyLabel="Đang lưu…">
                {editorMode === 'create' ? 'Tạo phim' : 'Lưu thay đổi'}
              </Button>
            </div>
          </form>
        </Panel>
      )}

      <Panel compact>
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_14rem_14rem_auto] md:items-end">
          <Field id={searchFilterId} label="Tìm theo tên phim">
            <Input
              type="search"
              value={searchText}
              placeholder="Nhập tên phim…"
              onChange={(e) => setSearchText(e.target.value)}
            />
          </Field>

          <Field id={statusFilterId} label="Trạng thái">
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as MovieStatus | 'ALL')}
            >
              <option value="ALL">Tất cả trạng thái</option>
              {MOVIE_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field id={genreFilterId} label="Thể loại">
            <Select value={genreFilter} onChange={(e) => setGenreFilter(e.target.value)}>
              <option value="">Tất cả thể loại</option>
              {allGenres.map((genre) => (
                <option key={genre} value={genre}>
                  {genre}
                </option>
              ))}
            </Select>
          </Field>

          {hasFilters && (
            <Button
              variant="secondary"
              onClick={() => {
                setSearchText('')
                setStatusFilter('ALL')
                setGenreFilter('')
              }}
            >
              Xoá bộ lọc
            </Button>
          )}
        </div>
        {hasFilters && nextCursor !== null && (
          <p className="mt-3 text-caption text-dust">
            Bộ lọc đang áp dụng trên {items.length} phim đã tải. Bấm Tải thêm phía dưới nếu cần tìm trong các trang tiếp theo.
          </p>
        )}
      </Panel>

      {isLoading ? (
        <LoadingSkeleton rows={5} label="Đang tải danh sách phim quản trị" />
      ) : isError ? (
        <ErrorState
          title="Không tải được danh mục phim"
          description={currentList.errorMessage ?? 'Không thể tải danh sách phim từ máy chủ.'}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          title={hasFilters ? 'Không tìm thấy phim khớp bộ lọc' : 'Chưa có phim nào trong danh mục'}
          description={
            hasFilters
              ? 'Thử điều chỉnh từ khoá, trạng thái hoặc tải thêm trang dữ liệu.'
              : 'Bắt đầu bằng cách thêm phim mới cho rạp.'
          }
          action={
            hasFilters ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setSearchText('')
                  setStatusFilter('ALL')
                  setGenreFilter('')
                }}
              >
                Xoá bộ lọc
              </Button>
            ) : (
              <Button onClick={openCreate}>Thêm phim mới</Button>
            )
          }
        />
      ) : (
        <div>
          <p aria-live="polite" className="mb-3 text-caption text-dust">
            {hasFilters
              ? `Hiển thị ${filteredItems.length} / ${items.length} phim đã tải`
              : nextCursor !== null
                ? `Đang hiển thị ${items.length} phim (còn thêm)`
                : `Tổng cộng ${items.length} phim`}
          </p>
          <DataTable
            columns={columns}
            rows={filteredItems}
            rowKey={(m) => m.id}
            caption="Danh sách phim trong hệ thống quản trị"
          />
          {loadMoreError && (
            <div className="mt-4 max-w-prose">
              <Notice tone="error" title="Không tải thêm được phim">
                {loadMoreError}
              </Notice>
            </div>
          )}
          <CursorPagination hasMore={nextCursor !== null} loading={loadingMore} onLoadMore={handleLoadMore} />
        </div>
      )}

      <ConfirmDialog
        open={deactivateTarget !== null}
        title="Vô hiệu hoá phim?"
        description={
          <div className="grid gap-3">
            <p>
              Phim <span className="font-semibold text-screen">{deactivateTarget?.title}</span> sẽ được chuyển sang trạng thái{' '}
              <span className="font-semibold text-screen">Ngưng hoạt động</span> thay vì xoá cứng, nhằm bảo toàn dữ liệu suất chiếu và đơn hàng lịch sử.
            </p>
            <p className="text-caption">
              Khách hàng sẽ không thể thấy phim này trong danh mục công khai và không thể xếp thêm suất chiếu mới.
            </p>
            {deactivateError && (
              <Notice tone="error" title="Không thể vô hiệu hoá">
                {deactivateError}
              </Notice>
            )}
          </div>
        }
        cancelLabel="Ở lại"
        confirmLabel="Xác nhận vô hiệu hoá"
        confirmVariant="danger"
        busy={deactivating}
        onCancel={() => {
          setDeactivateTarget(null)
          setDeactivateError(null)
        }}
        onConfirm={() => void handleConfirmDeactivate()}
      />
    </div>
  )
}
