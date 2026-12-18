import { useCreateShortcut } from '../../hooks/useCreateShortcut'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  createMovieApi,
  getAdminMovieApi,
  listAdminMoviesApi,
  updateMovieApi,
} from '../../api/adminMovies'
import { ApiHttpError } from '../../api/client'
import MovieTrailer from '../movie-detail/MovieTrailer'
import { MovieArtwork, GenreInput } from './MovieFormFields'
import AgeBadge from '../../components/movie/AgeBadge'
import { FormErrorSummary } from '../../components/ui/StateViews'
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
  FormDialog,
  Panel,
  Select,
  StatusBadge,
  Textarea,
  type Column,
} from '../../components/ui'
import { apiErrorSentence, getApiErrorMessage } from '../../lib/apiErrorMessages'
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
  directorsText: string
  castText: string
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
  synopsis?: string
  directorsText?: string
  castText?: string
  status?: string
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
  validation?: boolean
}

function emptyForm(defaultAgeRating: string): MovieFormValues {
  return {
    title: '',
    synopsis: '',
    directorsText: '',
    castText: '',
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
    directorsText: (movie.directors ?? []).join(', '),
    castText: (movie.cast ?? []).join(', '),
    genresText: movie.genres.length ? movie.genres.join(',') + ',' : '',
    durationMinutes: movie.durationMinutes === null ? '' : String(movie.durationMinutes),
    supportedFormats: movie.supportedFormats.slice(),
    ageRating: movie.ageRating,
    status: movie.status,
    posterUrl: movie.posterUrl ?? '',
    backdropUrl: movie.backdropUrl ?? '',
    trailerUrl: movie.trailerUrl ?? '',
  }
}

/** Comma-separated names, trimmed, without blanks or repeats. */
function parseList(raw: string): string[] {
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
  if (!title) errors.title = 'Nhập tên phim.'
  else if (title.length > 200) errors.title = 'Tên phim không vượt quá 200 ký tự.'

  const genres = parseList(values.genresText)
  if (genres.length === 0) errors.genresText = 'Chọn hoặc nhập ít nhất một thể loại.'
  else if (genres.length > 10) errors.genresText = 'Tối đa 10 thể loại cho mỗi phim.'
  else if (genres.some((g) => g.length > 60)) errors.genresText = 'Mỗi thể loại không vượt quá 60 ký tự.'

  const directors = parseList(values.directorsText)
  if (directors.length > 10) errors.directorsText = 'Tối đa 10 đạo diễn cho mỗi phim.'
  else if (directors.some((name) => name.length > 120)) errors.directorsText = 'Mỗi tên không vượt quá 120 ký tự. Ngăn cách các tên bằng dấu phẩy.'
  const cast = parseList(values.castText)
  if (cast.length > 30) errors.castText = 'Tối đa 30 diễn viên cho mỗi phim.'
  else if (cast.some((name) => name.length > 120)) errors.castText = 'Mỗi tên không vượt quá 120 ký tự. Ngăn cách các tên bằng dấu phẩy.'

  // The length may stay open until it is announced, but never for a movie that is showing.
  const duration = values.durationMinutes.trim() === '' ? null : Number(values.durationMinutes)
  if (duration === null) {
    if (values.status === 'NOW_SHOWING') errors.durationMinutes = 'Nhập thời lượng. Chỉ phim chưa chiếu mới được để trống.'
  } else if (!Number.isInteger(duration) || duration < 1 || duration > 600) {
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
      directors,
      cast,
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

const MOVIE_ERROR_COPY = {
  MOVIE_DUPLICATE: ['Phim đã tồn tại trong danh mục', 'Đã có phim trùng tên, thời lượng và độ tuổi. Kiểm tra danh sách hoặc sửa thông tin phim.'],
  DURATION_SCHEDULE_CONFLICT: ['Thời lượng mới xung đột lịch chiếu', 'Điều chỉnh lịch chiếu trước khi tăng thời lượng phim.'],
  VERSION_CONFLICT: ['Phim vừa được người khác cập nhật', 'Tải lại để xem bản mới rồi sửa tiếp.'],
} as const

const MOVIE_FIELD_ERRORS = {
  title: ['title', 'Kiểm tra tên phim.'],
  synopsis: ['synopsis', 'Kiểm tra phần tóm tắt phim.'],
  directors: ['directorsText', 'Kiểm tra tên đạo diễn.'],
  cast: ['castText', 'Kiểm tra tên diễn viên.'],
  genres: ['genresText', 'Kiểm tra danh sách thể loại.'],
  durationMinutes: ['durationMinutes', 'Nhập thời lượng từ 1 đến 600 phút. Phim đang chiếu hoặc đã có suất không được để trống.'],
  supportedFormats: ['supportedFormats', 'Chọn định dạng chiếu được hỗ trợ.'],
  ageRating: ['ageRating', 'Chọn phân loại độ tuổi hợp lệ.'],
  status: ['status', 'Chọn trạng thái phim hợp lệ.'],
  posterUrl: ['posterUrl', 'Kiểm tra đường dẫn ảnh poster.'],
  backdropUrl: ['backdropUrl', 'Kiểm tra đường dẫn ảnh nền.'],
  trailerUrl: ['trailerUrl', 'Kiểm tra đường dẫn trailer.'],
} as const satisfies Record<string, readonly [keyof FormErrors, string]>

function movieValidationErrors(err: ApiHttpError): FormErrors {
  const errors: FormErrors = {}
  for (const { field } of err.body.details) {
    const name = field.split(/[.[]/, 1)[0]
    if (!Object.hasOwn(MOVIE_FIELD_ERRORS, name)) continue
    const [key, message] = MOVIE_FIELD_ERRORS[name as keyof typeof MOVIE_FIELD_ERRORS]
    errors[key] = message
  }
  return errors
}

function describeMovieMutationError(err: unknown): SubmitError {
  const copy = getApiErrorMessage(err, {
    overrides: MOVIE_ERROR_COPY,
    fallback: ['Không thể lưu phim', 'Kiểm tra kết nối rồi thử lại.'],
  }) ?? { title: 'Không thể lưu phim', message: 'Thử lưu lại thông tin phim.' }
  if (err instanceof ApiHttpError) {
    return {
      ...copy,
      code: err.body.code,
      currentVersion: err.body.context?.currentVersion,
      validation: err.status === 422,
    }
  }
  return { ...copy, code: 'UNKNOWN_ERROR' }
}

function describeMovieReadError(err: unknown, title: string): string {
  const copy = getApiErrorMessage(err, { fallback: [title, 'Kiểm tra kết nối rồi thử lại.'] })
  return copy ? apiErrorSentence(copy) : 'Thử tải lại thông tin phim.'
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
        const message = describeMovieReadError(err, 'Chưa tải được danh sách phim')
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
        setLoadMoreError(describeMovieReadError(err, 'Chưa tải được trang phim tiếp theo'))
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

  useCreateShortcut(true, openCreate)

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
        message: describeMovieReadError(err, 'Chưa tải được thông tin phim'),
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
    setSubmitError(null)
    if (!parsed) return

    setSubmitting(true)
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
                message: 'Phim đã có trong danh mục.',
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
                message: 'Có phim khác cùng tên trong danh mục. Kiểm tra hai phim để tránh nhầm lẫn.',
              }
            : {
                tone: 'success',
                title: `Đã cập nhật phim “${updated.title}”`,
                message: 'Thông tin vừa sửa đã được lưu.',
              },
        )
      }
    } catch (err: unknown) {
      setSubmitError(describeMovieMutationError(err))
      if (err instanceof ApiHttpError && err.status === 422) setFormErrors(movieValidationErrors(err))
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
          .catch(() => undefined) // The existing conflict notice remains visible if this refresh also fails.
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
            <p className="wrap-anywhere text-pretty font-semibold text-screen">{movie.title.trim() || 'Phim chưa có tên'}</p>
            <p className="mt-0.5 wrap-anywhere text-caption text-dust">{movie.genres.join(', ') || 'Chưa gắn thể loại'}</p>
            {movie.titleReviewRequired && (
              <p className="mt-1 text-caption font-semibold text-screen">Cần rà soát trùng tên</p>
            )}
          </div>
        ),
      },
      {
        key: 'ageRating',
        nowrap: true,
        header: 'Độ tuổi',
        render: (movie) => <AgeBadge rating={movie.ageRating} />,
      },
      {
        key: 'duration',
        nowrap: true,
        header: 'Thời lượng',
        tabular: true,
        render: (movie) => <span>{formatDuration(movie.durationMinutes)}</span>,
      },
      {
        key: 'formats',
        nowrap: true,
        header: 'Định dạng',
        render: (movie) => <span>{movie.supportedFormats.join(', ')}</span>,
      },
      {
        key: 'status',
        nowrap: true,
        header: 'Trạng thái',
        render: (movie) => <StatusBadge status={movie.status} />,
      },
      {
        key: 'actions',
        nowrap: true,
        header: 'Thao tác',
        align: 'right',
        render: (movie) => (
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              busy={loadingMovieId === movie.id}
              busyLabel="Đang mở…"
              data-row-action="edit"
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

  const searchFilterId = 'admin-movies-search'
  const statusFilterId = 'admin-movies-status'
  const genreFilterId = 'admin-movies-genre'
  const titleId = 'admin-movie-title'
  const synopsisId = 'admin-movie-synopsis'
  const directorsId = 'admin-movie-directors'
  const castId = 'admin-movie-cast'
  const genresId = 'admin-movie-genres'
  const durationId = 'admin-movie-duration'
  const ageId = 'admin-movie-age'
  const statusId = 'admin-movie-status'
  const posterId = 'admin-movie-poster'
  const backdropId = 'admin-movie-backdrop'
  const trailerId = 'admin-movie-trailer'
  const formatsId = 'admin-movie-formats'
  const errorLinks = useMemo(() => {
    const ids: Record<keyof FormErrors, string> = {
      title: titleId, synopsis: synopsisId, directorsText: directorsId, castText: castId, genresText: genresId, durationMinutes: durationId,
      supportedFormats: formatsId, ageRating: ageId, status: statusId,
      posterUrl: posterId, backdropUrl: backdropId, trailerUrl: trailerId,
    }
    return (Object.keys(formErrors) as (keyof FormErrors)[]).flatMap((key) => {
      const message = formErrors[key]
      return message ? [{ id: ids[key], message }] : []
    })
  }, [formErrors, titleId, synopsisId, directorsId, castId, genresId, durationId, formatsId, ageId, statusId, posterId, backdropId, trailerId])

  return (
    <div className="grid grid-cols-1 gap-6">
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
          <Button id="admin-movie-create" onClick={openCreate}>Thêm phim mới</Button>
        </div>
      </div>

      {feedback && (
        <Notice tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Notice>
      )}

      {editorMode && (
        <FormDialog
          title={editorMode === 'create' ? 'Thêm phim mới' : `Chỉnh sửa phim: ${editorMode.title}`}
          width="large" closeId="admin-movie-close"
          cancelId="admin-movie-cancel"
          submitId="admin-movie-save"
          submitLabel={editorMode === 'create' ? 'Tạo phim' : 'Lưu thay đổi'}
          busy={submitting || loadingMovieId !== null}
          onClose={() => setEditorMode(null)}
          onSubmit={handleSubmit}
        >
          {submitError && !submitError.validation && (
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

          <section className="grid gap-3">
            <h3 className="text-step-0 font-semibold text-screen">Thông tin phim</h3>
            {(errorLinks.length > 0 || submitError?.validation) && (
              <FormErrorSummary errors={errorLinks} message={errorLinks.length === 0 ? submitError?.message : undefined} />
            )}
            <div className="grid gap-4 md:grid-cols-[1.08fr_1fr]">
              <Field id={titleId} label="Tên phim" required error={formErrors.title}>
                <Input name="title"
                  value={formValues.title}
                  maxLength={200}
                  placeholder="Ví dụ: Hành trình phương Nam"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, title: e.target.value }))}
                />
              </Field>

              <Field id={genresId} label="Thể loại" required error={formErrors.genresText}>
                <GenreInput
                  options={allGenres}
                  value={formValues.genresText}
                  onUpdate={(genresText) => setFormValues((prev) => ({ ...prev, genresText }))}
                />
              </Field>
            </div>

            <div className="grid gap-4 min-[380px]:grid-cols-2 lg:grid-cols-[1fr_1fr_1.1fr_auto]">
              <Field
                id={durationId}
                label="Thời lượng (phút)"
                required={formValues.status === 'NOW_SHOWING'}
                hint={formValues.status === 'NOW_SHOWING' ? undefined : 'Để trống nếu chưa công bố.'}
                error={formErrors.durationMinutes}
              >
                <Input name="durationMinutes"
                  type="number"
                  min={1}
                  max={600}
                  step={1}
                  value={formValues.durationMinutes}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, durationMinutes: e.target.value }))}
                />
              </Field>

              <Field id={ageId} label="Phân loại độ tuổi" required error={formErrors.ageRating}>
                <Select name="ageRating"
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

              <div className="max-sm:col-span-full">
                <Field id={statusId} label="Trạng thái" required error={formErrors.status}>
                  <Select name="status"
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
              <fieldset className="max-sm:col-span-full"
                id={formatsId}
                tabIndex={-1}
                aria-invalid={formErrors.supportedFormats ? true : undefined}
                aria-describedby={formErrors.supportedFormats ? `${formatsId}-error` : undefined}
              >
                <legend className="font-semibold text-screen">
                  Định dạng hỗ trợ
                  <span aria-hidden="true" className="ml-1 text-velvet">
                    *
                  </span>
                </legend>
                <div className="mt-1.5 flex flex-wrap gap-3">
                  {ALL_FORMATS.map((format) => {
                    const selected = formValues.supportedFormats.includes(format)
                    return (
                      <button
                        key={format}
                        type="button"
                        aria-pressed={selected}
                        id={`admin-movie-format-${format.toLowerCase()}`}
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
                  <p id={`${formatsId}-error`} className="mt-1.5 text-caption text-velvet">{formErrors.supportedFormats}</p>
                )}
              </fieldset>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <Field id={directorsId} label="Đạo diễn" hint="Ngăn cách bằng dấu phẩy." error={formErrors.directorsText}>
                <Input name="directors"
                  value={formValues.directorsText}
                  placeholder="Ví dụ: Victor Vũ"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, directorsText: e.target.value }))}
                />
              </Field>
              <Field id={castId} label="Diễn viên" hint="Ngăn cách bằng dấu phẩy." error={formErrors.castText}>
                <Input name="cast"
                  value={formValues.castText}
                  placeholder="Ví dụ: Hồng Đào, Steven Nguyễn"
                  onChange={(e) => setFormValues((prev) => ({ ...prev, castText: e.target.value }))}
                />
              </Field>
            </div>
            <Field id={synopsisId} label="Tóm tắt phim" error={formErrors.synopsis}>
              <Textarea name="synopsis" className="block" rows={2} placeholder="Nhập nội dung tóm tắt phim…"
                value={formValues.synopsis}
                onChange={(e) => setFormValues((prev) => ({ ...prev, synopsis: e.target.value }))}
              />
            </Field>
          </section>

          <section className="border-t border-aisle pt-3">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-1">
              <h3 className="text-step-0 font-semibold text-screen">Hình ảnh và trailer</h3>
              <span className="text-caption text-dust">Không bắt buộc · Dùng liên kết HTTPS</span>
            </div>
            <div className="grid items-start gap-4 md:grid-cols-[10rem_minmax(0,1fr)_15rem]">
              <div className="grid min-w-0 gap-2 md:col-start-2 md:row-start-1">
                <Field id={posterId} label="Đường dẫn ảnh poster" error={formErrors.posterUrl}>
                  <Input name="posterUrl" type="url" value={formValues.posterUrl}
                    placeholder="https://example.com/poster.jpg"
                    onChange={(e) => setFormValues((prev) => ({ ...prev, posterUrl: e.target.value }))} />
                </Field>
                <Field id={backdropId} label="Đường dẫn ảnh nền" error={formErrors.backdropUrl}>
                  <Input name="backdropUrl" inputMode="url" value={formValues.backdropUrl}
                    placeholder="https://… hoặc /backdrops/…"
                    onChange={(e) => setFormValues((prev) => ({ ...prev, backdropUrl: e.target.value }))} />
                </Field>
                <Field id={trailerId} label="Đường dẫn trailer" error={formErrors.trailerUrl}>
                  <Input name="trailerUrl" type="url" value={formValues.trailerUrl}
                    placeholder="https://www.youtube.com/watch?v=…"
                    onChange={(e) => setFormValues((prev) => ({ ...prev, trailerUrl: e.target.value }))} />
                </Field>
              </div>
              <div className="grid grid-cols-[1fr_1.6fr] items-start gap-3 md:contents">
                <div className="md:col-start-1 md:row-start-1">
                  <MovieArtwork label="Poster" poster url={isValidHttpsUrl(formValues.posterUrl) ? formValues.posterUrl.trim() : ''} />
                </div>
                <div className="grid gap-3 md:col-start-3 md:row-start-1 md:h-full md:content-between">
                  <MovieArtwork label="Ảnh nền" url={isValidHttpsUrl(formValues.backdropUrl) || BUNDLED_BACKDROP.test(formValues.backdropUrl.trim()) ? formValues.backdropUrl.trim() : ''} />
                  {formValues.trailerUrl.trim() && isValidHttpsUrl(formValues.trailerUrl) ? (
                    <MovieTrailer preview title={formValues.title} trailerUrl={formValues.trailerUrl.trim()} />
                  ) : (
                    <Button variant="secondary" disabled>Xem thử trailer</Button>
                  )}
                </div>
              </div>
            </div>
          </section>
        </FormDialog>
      )}

      <Panel compact>
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_14rem_14rem_auto] md:items-end">
          <Field id={searchFilterId} label="Tìm theo tên phim">
            <Input name="search"
              type="search"
              value={searchText}
              placeholder="Nhập tên phim…"
              onChange={(e) => setSearchText(e.target.value)}
            />
          </Field>

          <Field id={statusFilterId} label="Trạng thái">
            <Select name="status"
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
            <Select name="genre" value={genreFilter} onChange={(e) => setGenreFilter(e.target.value)}>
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
          illustration={hasFilters ? 'search' : 'film'}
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
              <Button id="admin-movie-create-empty" onClick={openCreate}>Thêm phim mới</Button>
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
            dataRowKey={(m) => m.title.trim()}
            caption="Danh sách phim trong hệ thống quản trị"
          />
          {loadMoreError && (
            <div className="mt-4 max-w-prose">
              <Notice tone="error" title="Không tải thêm được phim">
                {loadMoreError}
              </Notice>
            </div>
          )}
          <CursorPagination buttonId="admin-movies-load-more" hasMore={nextCursor !== null} loading={loadingMore} onLoadMore={handleLoadMore} />
        </div>
      )}

      <ConfirmDialog
        confirmId="admin-movie-deactivate-confirm"
        cancelId="admin-movie-deactivate-cancel"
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
