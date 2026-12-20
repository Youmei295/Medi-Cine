import { Link } from 'react-router'
import type { MovieDetails } from '../../types/api'
import { formatDuration, formatReleaseDate } from '../../lib/format'
import { Icon } from '../ui'
import AgeBadge from './AgeBadge'
import MoviePoster from './MoviePoster'

/**
 * Poster tile (brief §4 screens 0–1): the poster is the tile, no card box.
 * Hover and keyboard focus (D37): the poster dims and the action rises over it.
 * Now showing shows duration; coming soon shows the release date or its announcement status.
 */
export default function PosterTile({ movie, comingSoon = false, detailsSearch = '' }: { movie: MovieDetails; comingSoon?: boolean; detailsSearch?: string }) {
  return (
    <Link
      to={{ pathname: `/movies/${movie.id}`, search: detailsSearch }}
      data-movie-title={movie.title}
      className="group block rounded-poster outline-offset-2"
    >
      <div className="relative overflow-hidden rounded-poster">
        <MoviePoster title={movie.title} src={movie.posterUrl} className="poster-soften" />
        <span aria-hidden="true" className="poster-veil">
          <span className="inline-flex items-center gap-2 rounded-control bg-lamp px-4 py-2.5 font-bold text-house">
            <Icon name={comingSoon ? 'calendar' : 'ticket'} />
            {comingSoon ? 'Chi tiết' : 'Đặt vé'}
          </span>
        </span>
      </div>
      <h3 title={movie.title} className="mt-3 line-clamp-2 font-semibold leading-snug [text-wrap:balance] sm:text-step-1">
        {movie.title}
      </h3>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-dust">
        <AgeBadge rating={movie.ageRating} />
        {comingSoon ? (
          <span className="tabular text-screen">
            {movie.releaseDate ? `Khởi chiếu ${formatReleaseDate(movie.releaseDate)}` : 'Khởi chiếu chưa công bố'}
          </span>
        ) : (
          <span className="tabular">{formatDuration(movie.durationMinutes)}</span>
        )}
      </div>
      <p className="mt-1 line-clamp-1 text-caption text-dust" title={movie.genres.join(', ')}>
        {movie.genres.join(', ')}
      </p>
    </Link>
  )
}
