import { useRef } from 'react'
import { Link } from 'react-router'
import MoviePoster from '../../components/movie/MoviePoster'
import { monthlyPicks } from '../../content/picks'
import { useDragScroll } from '../../hooks/useDragScroll'
import type { MovieDetails } from '../../types/api'

/**
 * The team's five films of the month (D37). Large outlined digits stand behind the posters and
 * fill from the bottom under the pointer or keyboard focus. A swipe row below 1024 px.
 */
export function MonthlyPicks({ nowShowing }: { nowShowing: MovieDetails[] }) {
  const listRef = useRef<HTMLOListElement>(null)
  useDragScroll(listRef, false)
  const picks = monthlyPicks(nowShowing)
  if (!picks) return null

  return (
    <section aria-labelledby="picks-h" className="band band-dusk">
      <h2 id="picks-h" className="display-wide heading-rule text-step-3 font-bold sm:text-step-4">
        Rạp chọn cho tháng {picks.month}
      </h2>
      <p className="mt-3 text-dust">Thứ hạng do đội ngũ MEDI-CINE chọn, không tính theo lượt đặt vé.</p>
      <ol
        ref={listRef}
        id="picks-list"
        className="relative -mx-4 mt-6 flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-px-4 px-4 pb-2 pt-4 select-none data-dragging:snap-none data-dragging:cursor-grabbing [scrollbar-width:none] sm:-mx-2 sm:scroll-px-2 sm:gap-6 sm:px-2 [&::-webkit-scrollbar]:hidden [&>li]:shrink-0 [&>li]:snap-start [&>li]:basis-[64%] sm:[&>li]:basis-[38%] lg:[&>li]:basis-[calc((100%-6rem)/5)]"
      >
        {picks.movies.map((movie, i) => (
          <li key={movie.id}>
            <Link to={`/movies/${movie.id}`} data-movie-title={movie.title} className="rank group block rounded-poster outline-offset-4">
              <div className="relative">
                <svg aria-hidden="true" viewBox="0 0 150 200" className="rank-digit">
                  <text x="0" y="192">{i + 1}</text>
                  <text x="0" y="192" className="rank-fill">{i + 1}</text>
                </svg>
                <div className="rank-poster relative ml-[42%]">
                  <MoviePoster title={movie.title} src={movie.posterUrl} />
                </div>
              </div>
              <div className="ml-[42%]">
                <h3 title={movie.title} className="mt-3 line-clamp-2 font-semibold leading-snug">{movie.title}</h3>
                <p className="mt-1 line-clamp-1 text-caption text-dust">{movie.genres[0]}</p>
              </div>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  )
}
