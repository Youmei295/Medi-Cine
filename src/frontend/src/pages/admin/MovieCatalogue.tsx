import { useRef, useState } from 'react'
import { Link } from 'react-router'
import AgeBadge from '../../components/movie/AgeBadge'
import { Button, EmptyState, FormDialog, StatusBadge } from '../../components/ui'
import { formatReleaseDate } from '../../lib/format'
import type { Movie, MovieDetails, MovieStatus } from '../../types/api'

const PAGE_SIZE = 10
const paths = {
  edit: 'M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  plus: 'M12 5v14M5 12h14',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  film: 'M3 4h18v16H3zM7 4v16m10-16v16M3 9h4m10 0h4M3 15h4m10 0h4M7 12h10',
  prev: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
}

export function CatalogueIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={name === 'more' ? 3.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}

function Poster({ src, large = false }: { src: string | null; large?: boolean }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className={`grid aspect-[2/3] shrink-0 place-items-center overflow-hidden rounded-poster bg-aisle text-dust ${large ? 'w-24' : 'w-9'}`}>
      {src && !failed ? (
        <img src={src} alt="" className="size-full object-cover" loading="lazy" onError={() => setFailed(true)} />
      ) : <CatalogueIcon name="film" />}
    </span>
  )
}

function Formats({ movie }: { movie: Movie }) {
  return (
    <div className="flex flex-wrap gap-1">
      {movie.supportedFormats.map((format) => (
        <span key={format} className="rounded bg-aisle px-1.5 py-0.5 text-xs font-semibold text-screen">{format}</span>
      ))}
    </div>
  )
}

export function MovieSummary({ movie, onClose }: { movie: MovieDetails; onClose: () => void }) {
  return (
    <FormDialog title="Chi tiết phim" readOnly onClose={onClose}>
      <div className="flex items-start gap-4">
        <Poster src={movie.posterUrl} large />
        <div className="min-w-0 space-y-2 text-sm text-dust">
          <h3 className="wrap-anywhere text-step-1 font-bold text-screen">{movie.title}</h3>
          <div className="flex flex-wrap items-center gap-2">
            <AgeBadge rating={movie.ageRating} /><span>{movie.durationMinutes} phút</span>
            <StatusBadge status={movie.status} />
          </div>
          <p>{movie.genres.join(', ') || 'Chưa gắn thể loại'}</p>
          <Formats movie={movie} />
          {movie.releaseDate && <p>Khởi chiếu {formatReleaseDate(movie.releaseDate)}</p>}
        </div>
      </div>
      <p className="wrap-anywhere whitespace-pre-line">{movie.synopsis || 'Chưa có tóm tắt phim.'}</p>
    </FormDialog>
  )
}

interface CatalogueProps {
  movies: Movie[]
  genres: string[]
  statuses: { value: MovieStatus; label: string }[]
  loadingId: string | null
  onOpen: (movie: Movie, mode: 'details' | 'edit') => void
  onDeactivate: (movie: Movie) => void
}

const iconButton = 'inline-grid size-9 place-items-center rounded-control text-dust hover:bg-aisle hover:text-screen disabled:opacity-50'
const menuItem = 'block w-full rounded-control px-3 py-2.5 text-left text-sm hover:bg-aisle focus-visible:bg-aisle'

function Actions({ movie, loadingId, onOpen, onDeactivate }: Pick<CatalogueProps, 'loadingId' | 'onOpen' | 'onDeactivate'> & { movie: Movie }) {
  const [position, setPosition] = useState<'above' | 'below' | null>(null)
  const open = position !== null
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setPosition(null)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <div className="relative flex justify-end gap-1"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setPosition(null) }}
      onKeyDown={(e) => { if (open && e.key === 'Escape') close() }}>
      <button type="button" className={iconButton} title="Chỉnh sửa" aria-label={`Chỉnh sửa ${movie.title}`}
        data-row-action="edit" disabled={loadingId !== null} aria-busy={loadingId === movie.id}
        onClick={() => { setPosition(null); onOpen(movie, 'edit') }}>
        <CatalogueIcon name={loadingId === movie.id ? 'refresh' : 'edit'} />
      </button>
      <button type="button" ref={trigger} className={iconButton} title="Thao tác khác"
        aria-label={`Thao tác khác cho ${movie.title}`} aria-expanded={open}
        data-row-action="more" disabled={loadingId !== null}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          const { bottom, top } = e.currentTarget.getBoundingClientRect()
          const above = window.innerHeight - bottom < 150 && top > 150
          setPosition(open ? null : above ? 'above' : 'below')
        }}>
        <CatalogueIcon name="more" />
      </button>
      {open && (
        <div className={`absolute right-0 z-10 w-44 rounded-control border border-seat-line bg-wall p-1 shadow-lg ${position === 'above' ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
          <button type="button" className={menuItem} disabled={loadingId !== null}
            onClick={() => { close(); onOpen(movie, 'details') }}>Xem chi tiết</button>
          <Link to="/admin/showtimes" state={{ movieId: movie.id }} className={menuItem}>Xem lịch chiếu</Link>
          {movie.status !== 'INACTIVE' && (
            <button type="button" className={`${menuItem} text-velvet`}
              onClick={() => { close(); onDeactivate(movie) }}>Vô hiệu hoá</button>
          )}
        </div>
      )}
    </div>
  )
}

export function MovieCatalogue({ movies, genres, statuses, ...actions }: CatalogueProps) {
  const [query, setQuery] = useState('')
  const [genre, setGenre] = useState('')
  const [status, setStatus] = useState<MovieStatus | 'ALL'>('ALL')
  const [page, setPage] = useState(1)
  const table = useRef<HTMLTableElement>(null)
  function goToPage(next: number) {
    setPage(next)
    if (table.current && table.current.getBoundingClientRect().top < 0) {
      table.current.scrollIntoView({ block: 'start' })
    }
  }
  const term = query.trim().toLocaleLowerCase('vi')
  const matches = movies.filter((movie) =>
    (!term || movie.title.toLocaleLowerCase('vi').includes(term)) &&
    (!genre || movie.genres.some((g) => g.toLowerCase() === genre.toLowerCase())))
  const filtered = status === 'ALL' ? matches : matches.filter((movie) => movie.status === status)
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const current = Math.min(page, pages)
  const start = (current - 1) * PAGE_SIZE
  const controls = [{ value: 'ALL' as const, label: 'Tất cả' }, ...statuses]
  function reset() {
    setQuery('')
    setGenre('')
    setStatus('ALL')
    setPage(1)
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
        <div id="admin-movies-status" role="group" aria-label="Trạng thái"
          className="flex w-full flex-wrap justify-between gap-x-2 text-xs whitespace-nowrap min-[400px]:text-sm sm:w-auto sm:gap-x-5">
          {controls.map(({ value, label }) => {
            const total = value === 'ALL' ? matches.length : matches.filter((movie) => movie.status === value).length
            return (
              <button key={value} type="button" name="status" value={value} aria-pressed={status === value}
                onClick={() => { setStatus(value); setPage(1) }}
                className={`flex items-center gap-1 border-b-2 py-2.5 max-[360px]:flex-col sm:gap-1.5 font-semibold focus-visible:-outline-offset-2 ${status === value
                  ? 'border-lamp text-lamp' : 'border-transparent text-dust hover:text-screen'}`}>
                {value === 'INACTIVE' ? (
                  <><span className="max-sm:sr-only">{label}</span><span aria-hidden="true" className="sm:hidden">Đã ngưng</span></>
                ) : label}
                <span className="text-xs tabular-nums">{total}</span>
              </button>
            )
          })}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 xl:w-auto">
          <label className="relative min-w-0 flex-1 max-[380px]:basis-full xl:w-60">
            <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-dust"><CatalogueIcon name="search" /></span>
            <input aria-label="Tìm theo tên phim" type="search" placeholder="Tìm tên phim…" id="admin-movies-search" name="search"
              className="h-10 w-full rounded-control border border-seat-line bg-house pr-3 pl-10 text-sm placeholder:text-dust"
              value={query} onChange={(e) => { setQuery(e.target.value); setPage(1) }} />
          </label>
          <select id="admin-movies-genre" name="genre" aria-label="Thể loại"
            className="h-10 w-full min-[380px]:w-44 rounded-control border border-seat-line bg-house px-3 text-sm"
            value={genre} onChange={(e) => { setGenre(e.target.value); setPage(1) }}>
            <option value="">Tất cả thể loại</option>
            {genres.map((g) => <option key={g}>{g}</option>)}
          </select>
        </div>
      </div>

      {!filtered.length ? (
        <EmptyState title="Không tìm thấy phim khớp bộ lọc" description="Thử tên phim, thể loại hoặc trạng thái khác."
          action={<Button variant="secondary" onClick={reset}>Xoá bộ lọc</Button>} />
      ) : (
        <div className="rounded-panel border border-aisle bg-wall">
          <table ref={table} className="w-full border-collapse text-left text-sm max-xl:block">
            <caption className="sr-only">Danh sách phim trong hệ thống quản trị</caption>
            <thead className="text-caption whitespace-nowrap text-dust max-xl:sr-only">
              <tr className="border-b border-aisle [&>th]:px-3 [&>th]:py-3">
                <th scope="col">Phim</th><th scope="col">Độ tuổi</th><th scope="col">Thời lượng</th>
                <th scope="col">Định dạng</th><th scope="col" className="hidden 2xl:table-cell">Khởi chiếu</th>
                <th scope="col">Trạng thái</th><th scope="col" className="text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-aisle max-xl:block">
              {filtered.slice(start, start + PAGE_SIZE).map((movie) => (
                <tr key={movie.id} data-row-key={movie.title.trim()}
                  className="hover:bg-house/40 max-xl:flex max-xl:flex-wrap max-xl:items-center max-xl:gap-x-3 max-xl:gap-y-2 max-xl:p-3 xl:[&>td]:px-3 xl:[&>td]:py-2">
                  <td className="max-xl:order-[-2] max-xl:min-w-0 max-xl:flex-[1_1_calc(100%-6rem)] xl:w-[34%]">
                    <div className="flex items-center gap-3">
                      <Poster key={movie.posterUrl} src={movie.posterUrl} />
                      <div className="min-w-0">
                        <p className="wrap-anywhere text-pretty font-semibold">{movie.title.trim() || 'Phim chưa có tên'}</p>
                        <p className="mt-0.5 wrap-anywhere text-caption text-dust">{movie.genres.join(', ') || 'Chưa gắn thể loại'}</p>
                        {movie.titleReviewRequired && <p className="text-caption text-lamp">Cần rà soát trùng tên</p>}
                      </div>
                    </div>
                  </td>
                  <td className="whitespace-nowrap"><AgeBadge rating={movie.ageRating} /></td>
                  <td className="whitespace-nowrap tabular-nums">{movie.durationMinutes} phút</td>
                  <td><Formats movie={movie} /></td>
                  <td className="hidden tabular-nums 2xl:table-cell">{movie.releaseDate ? formatReleaseDate(movie.releaseDate) : '—'}</td>
                  <td className="whitespace-nowrap"><StatusBadge status={movie.status} /></td>
                  <td className="max-xl:order-[-1] max-xl:ml-auto xl:w-24"><Actions movie={movie} {...actions} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-aisle px-3 py-2 text-caption text-dust">
            <span aria-live="polite">{start + 1}–{Math.min(start + PAGE_SIZE, filtered.length)} trong {filtered.length} phim</span>
            {(query || genre || status !== 'ALL') && <button type="button" onClick={reset} className="py-2 text-lamp">Xoá bộ lọc</button>}
            {pages > 1 && (
              <nav aria-label="Phân trang phim" className="flex items-center gap-2">
                <button type="button" className={iconButton} aria-label="Trang trước" disabled={current === 1}
                  onClick={() => goToPage(current - 1)}><CatalogueIcon name="prev" /></button>
                <span className="tabular-nums">{current} / {pages}</span>
                <button type="button" className={iconButton} aria-label="Trang sau" disabled={current === pages}
                  onClick={() => goToPage(current + 1)}><CatalogueIcon name="next" /></button>
              </nav>
            )}
          </div>
        </div>
      )}
    </>
  )
}
