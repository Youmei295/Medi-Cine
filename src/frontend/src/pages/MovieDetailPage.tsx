import { useState } from 'react'
import { Link, useParams } from 'react-router'
import type { MovieDetails } from '../types/api'
import { formatDuration, formatRating, formatReleaseDate } from '../lib/format'
import { ageRatingAudience, isKnownRating } from '../lib/ageRating'
import { AmbientGlow } from '../components/ui/AmbientGlow'
import { Icon } from '../components/ui/Icon'
import MoviePoster from '../components/movie/MoviePoster'
import MovieReviews, { RatingStars, type ReviewSummary } from './movie-detail/MovieReviews'
import MovieShowtimes from './movie-detail/MovieShowtimes'
import MovieTrailer from './movie-detail/MovieTrailer'
import { useMovieDetail, type ShowtimeOption } from './movie-detail/useMovieDetail'
import { usePageTitle } from '../lib/pageTitle'

/*
 * Screen 2 — Movie details + showtimes (UC01, brief §4 screen 2).
 * Top: the movie's still behind a house scrim ("house lights"), poster, title,
 * labelled facts with the age rating written out, synopsis, credits, trailer.
 * Below: showtimes (MovieShowtimes), then reviews.
 */

const WRAP = 'mx-auto w-full max-w-content px-4 sm:px-6'
const PILL = 'inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 text-caption font-medium'
export default function MovieDetailPage() {
  const { movieId = '' } = useParams()
  const [state, retry] = useMovieDetail(movieId)
  usePageTitle(
    state.status === 'ready'
      ? state.movie.title
      : state.status === 'error'
        ? state.notFound
          ? 'Không tìm thấy phim'
          : 'Không tải được thông tin phim'
        : null,
  )

  if (state.status === 'loading') return <DetailSkeleton />
  if (state.status === 'error') return <LoadError notFound={state.notFound} onRetry={retry} />

  return <MovieDetailReady key={state.movie.id} movie={state.movie} showtimes={state.showtimes} today={state.today} />
}

function MovieDetailReady({ movie, showtimes, today }: { movie: MovieDetails; showtimes: ShowtimeOption[]; today: string }) {
  // The header and the reviews section show the same server average; a new review refreshes it.
  const [summary, setSummary] = useState<ReviewSummary>({ averageRating: movie.averageRating, reviewCount: movie.reviewCount })
  return (
    <div className="relative isolate">
      <MovieHeader movie={movie} summary={summary} />
      <MovieShowtimes movie={movie} options={showtimes} today={today} />
      <MovieReviews movie={movie} summary={summary} onSummaryChange={setSummary} />
    </div>
  )
}

function MovieHeader({ movie, summary }: { movie: MovieDetails; summary: ReviewSummary }) {
  const directors = movie.directors ?? []
  const cast = movie.cast ?? []
  return (
    <section aria-labelledby="movie-h" className="relative">
      {/* House lights (brief §2): the still, dimmed by three house scrims. Without a still, the poster's own colours. */}
      {movie.backdropUrl ? (
        <div aria-hidden="true" className="absolute inset-x-0 top-0 -z-10 h-[30rem] overflow-hidden sm:h-[36rem]">
          <img src={movie.backdropUrl} alt="" width={1600} height={840} className="size-full object-cover" />
          <div className="absolute inset-0 bg-linear-to-r from-house via-house/80 to-house/30" />
          <div className="absolute inset-0 bg-linear-to-t from-house via-house/60 to-house/20" />
          {/* Many stills carry the title art and festival logos in their top part;
              a third scrim from the top sinks them so they do not compete with the page title. */}
          <div className="absolute inset-x-0 top-0 h-3/5 bg-linear-to-b from-house/90 via-house/50 to-transparent" />
        </div>
      ) : (
        <AmbientGlow src={movie.posterUrl} className="h-[36rem]" />
      )}

      {/* Phones: poster beside the title, the rest below. From md: the poster beside everything. */}
      <div className={`${WRAP} grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-5 pt-8 sm:pt-14 md:grid-cols-[13rem_minmax(0,1fr)] md:grid-rows-[auto_1fr] md:gap-x-10 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-x-12`}>
        <MoviePoster title={movie.title} src={movie.posterUrl} eager className="w-full self-start border border-aisle md:row-span-2" />

        <div className="min-w-0 self-center md:self-start">
          <h1 id="movie-h" className="display-wide text-balance text-step-2 font-extrabold sm:text-step-4 lg:text-step-5">
            {movie.title}
          </h1>
          {summary.averageRating !== null && summary.reviewCount > 0 && (
            <a
              href="#reviews-h"
              aria-label={`${formatRating(summary.averageRating)} trên 5 điểm, ${summary.reviewCount} đánh giá`}
              className="mt-3 inline-flex items-center gap-1.5 text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp"
            >
              <RatingStars value={summary.averageRating} />
              <span className="tabular">
                {formatRating(summary.averageRating)}, {summary.reviewCount} đánh giá
              </span>
            </a>
          )}
        </div>

        <div className="col-span-2 min-w-0 md:col-span-1">
          <ul aria-label="Thông tin phim" className="flex flex-wrap gap-2.5">
            {/* The rating is written out, not a tooltip: tooltips do not work on touch (brief §4 screen 2). */}
            <li className={`${PILL} border-transparent bg-pine`}>
              <span className="font-bold">{movie.ageRating}</span>
              {isKnownRating(movie.ageRating) && <span>{ageRatingAudience(movie.ageRating)}</span>}
            </li>
            <li className={`${PILL} border-aisle bg-raised tabular`}>
              <Icon name="clock" className="size-[1.125rem] text-dust" />
              {formatDuration(movie.durationMinutes)}
            </li>
            <li className={`${PILL} border-aisle bg-raised tabular`}>
              <Icon name="calendar" className="size-[1.125rem] text-dust" />
              {movie.releaseDate ? `Khởi chiếu ${formatReleaseDate(movie.releaseDate)}` : 'Ngày khởi chiếu đang cập nhật'}
            </li>
            <li className={`${PILL} border-aisle bg-raised`}>
              <Icon name="screen" className="size-[1.125rem] text-dust" />
              <span className="sr-only">Định dạng </span>
              {movie.supportedFormats.join(', ')}
            </li>
            {movie.genres.map((genre) => <li key={genre} className={`${PILL} border-aisle`}>{genre}</li>)}
          </ul>

          {movie.synopsis && <p className="mt-5 max-w-prose text-pretty text-screen">{movie.synopsis}</p>}

          {(directors.length > 0 || cast.length > 0) && (
            <dl className="mt-5 grid max-w-prose grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5">
              {directors.length > 0 && <Credit label="Đạo diễn" names={directors} />}
              {cast.length > 0 && <Credit label="Diễn viên" names={cast} />}
            </dl>
          )}

          {movie.trailerUrl && <MovieTrailer key={movie.id} title={movie.title} trailerUrl={movie.trailerUrl} />}
        </div>
      </div>
    </section>
  )
}

function Credit({ label, names }: { label: string; names: string[] }) {
  return (
    <>
      <dt className="text-dust">{label}</dt>
      <dd className="wrap-anywhere font-semibold">{names.join(', ')}</dd>
    </>
  )
}

/** UC01 alt 1.2.2.3: details cannot be loaded → retry or back (brief §6). */
function LoadError({ notFound, onRetry }: { notFound: boolean; onRetry: () => void }) {
  return (
    <div className={`${WRAP} py-20`}>
      <div role="alert" className="max-w-prose rounded-panel border border-aisle bg-wall p-6">
        <h1 className="text-step-2 font-semibold">
          {notFound ? 'Không tìm thấy phim này' : 'Không tải được thông tin phim'}
        </h1>
        <p className="mt-2 text-dust">
          {notFound
            ? 'Phim có thể đã ngừng chiếu hoặc đường dẫn bị sai.'
            : 'Kiểm tra kết nối mạng rồi thử lại, hoặc chọn phim khác trong danh sách.'}
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-5">
          {!notFound && (
            <button
              type="button"
              onClick={onRetry}
              className="rounded-control bg-lamp px-5 py-3 font-semibold text-house transition-transform duration-150 ease-(--ease-enter) active:scale-[.985]"
            >
              Thử lại
            </button>
          )}
          <Link to="/movies" className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
            Về danh sách phim
          </Link>
        </div>
      </div>
    </div>
  )
}

function DetailSkeleton() {
  return (
    <div role="status" aria-label="Đang tải thông tin phim" className={`${WRAP} pt-8 sm:pt-14`}>
      <span className="sr-only">Đang tải thông tin phim</span>
      <div aria-hidden="true" className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-x-10 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-x-12">
        <div className="aspect-[2/3] rounded-poster bg-wall" />
        <div className="space-y-5">
          <div className="h-12 w-3/4 rounded-sm bg-wall" />
          <div className="flex flex-wrap gap-2.5">
            {Array.from({ length: 4 }, (_, i) => <div key={i} className="h-9 w-32 rounded-full bg-wall" />)}
          </div>
          <div className="hidden h-24 max-w-prose rounded-sm bg-wall md:block" />
        </div>
      </div>
      <div aria-hidden="true" className="mt-16 h-10 w-48 rounded-sm bg-wall" />
      <div aria-hidden="true" className="mt-6 h-16 rounded-t-control bg-wall" />
      <div aria-hidden="true" className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]">
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-24 rounded-panel bg-wall" />)}
      </div>
    </div>
  )
}
