import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'
import MovieRail from '../components/movie/MovieRail'
import PosterTile from '../components/movie/PosterTile'
import { EventCard, OfferCard } from '../components/offers/OfferCards'
import { OfferPopup } from '../components/offers/OfferPopup'
import { currentEvents, currentOffers } from '../content/campaigns'
import { HomeHero } from './home/HomeHero'
import { HERO_HEIGHT, HERO_WRAP as WRAP } from './home/layout'
import { MonthlyPicks } from './home/MonthlyPicks'
import { Services } from './home/Services'
import { useHomeData } from './home/useHomeData'
import { usePageTitle } from '../lib/pageTitle'

/*
 * Screen 0 — Home (UC01), rebuilt for the Christmas season (D37, replaces D25's manual hero):
 *   - hero = month's releases, films of the day, event and offer, taking turns (HomeHero)
 *   - now showing / coming soon = poster rails, 5 per view, < > buttons, draggable
 *   - offers and the event; the pop-up comes first, once per session, then Santa flies
 *   - the team's picks of the month and the services at the cinema (/#dich-vu, /#bap-nuoc)
 * "Dừng tự chuyển" in the hero stops everything on the page that moves by itself.
 */

// The entrance plays once per page load, not on every return to Home.
let heroHasEntered = false

export default function HomePage() {
  const [state, retry] = useHomeData()
  usePageTitle(state.status === 'error' ? 'Không tải được lịch chiếu' : 'Đặt vé xem phim')
  const data = state.status === 'ready' ? state.data : null
  const [stopped, setStopped] = useState(false)
  // A visitor sent straight to one section is not met by the sleigh or the pop-up.
  const { hash } = useLocation()
  const [enter] = useState(() => !heroHasEntered && !hash)
  // Closing the pop-up is the click browsers ask for before they play a sound, so Santa waits for it.
  const [popupDone, setPopupDone] = useState(false)
  const onPopupDone = useCallback(() => setPopupDone(true), [])
  useEffect(() => {
    if (data && popupDone) heroHasEntered = true
  }, [data, popupDone])
  // The sections above grow when the films arrive; go to the asked one again once they are in place.
  const loaded = data !== null
  useLayoutEffect(() => {
    if (loaded && hash) document.getElementById(hash.slice(1))?.scrollIntoView()
  }, [loaded, hash])

  if (state.status === 'error') return <LoadError onRetry={retry} />

  return (
    <>
      {!data ? (
        <HeroSkeleton />
      ) : data.showing.length === 0 ? (
        <NoShowtimes />
      ) : (
        <HomeHero data={data} enter={enter} stopped={stopped} onStopped={setStopped} wait={enter && !popupDone} />
      )}

      <div className={`${WRAP} space-y-16 py-16 sm:space-y-24 sm:py-24`}>
        {data ? (
          <>
            <MovieRail
              id="now-h"
              title="Phim đang chiếu"
              tone="moss"
              drift={!stopped}
              more={{ to: '/movies', label: data.nowShowing.length > 0 ? `Xem tất cả ${data.nowShowing.length} phim` : 'Xem danh mục phim' }}
              count={data.nowShowing.length}
              empty="Hiện chưa có phim đang chiếu."
            >
              {data.nowShowing.map((movie) => (
                <li key={movie.id}>
                  <PosterTile movie={movie} />
                </li>
              ))}
            </MovieRail>
            <MovieRail
              id="soon-h"
              title="Phim sắp chiếu"
              drift={!stopped}
              more={{ to: '/movies?status=coming-soon', label: data.comingSoon.length > 0 ? `Xem tất cả ${data.comingSoon.length} phim` : 'Xem danh mục phim' }}
              count={data.comingSoon.length}
              empty="Chưa có phim sắp chiếu."
            >
              {data.comingSoon.map((movie) => (
                <li key={movie.id}>
                  <PosterTile movie={movie} comingSoon />
                </li>
              ))}
            </MovieRail>
          </>
        ) : (
          <RailSkeleton />
        )}
        <OffersSection />
        {data && <MonthlyPicks nowShowing={data.nowShowing} />}
        <Services />
      </div>
      <OfferPopup ready={!hash && data !== null} onDone={onPopupDone} />
    </>
  )
}

/** This month's event and codes; the section goes away when the last one ends. */
function OffersSection() {
  const offers = currentOffers()
  const [event] = currentEvents()
  if (offers.length === 0 && !event) return null
  return (
    <section aria-labelledby="offers-h" className="band band-bokeh">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2 id="offers-h" className="display-wide heading-rule text-step-3 font-bold sm:text-step-4">
          Ưu đãi và sự kiện
        </h2>
        <Link id="home-offers-all" to="/offers" className="text-dust underline decoration-seat-line underline-offset-4 hover:text-screen hover:decoration-lamp">
          Xem điều kiện từng mã
        </Link>
      </div>
      <div className={`mt-6 grid gap-5 ${event ? 'lg:grid-cols-[5fr_8fr]' : ''}`}>
        {event && <EventCard event={event} />}
        <ul className="grid gap-5 sm:grid-cols-2">
          {offers.map((offer) => (
            <li key={offer.id}>
              <OfferCard offer={offer} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

/** Nothing is scheduled from now on: say so plainly instead of rotating adverts. */
function NoShowtimes() {
  return (
    <section aria-labelledby="hero-h" className={`${HERO_HEIGHT} flex items-center`}>
      <div className={WRAP}>
        <h1 id="hero-h" className="display-wide text-step-4 font-extrabold sm:text-step-6">
          Chưa có suất chiếu mới
        </h1>
        <p className="mt-4 max-w-prose text-dust">Các suất chiếu sắp tới sẽ hiện ở đây ngay khi rạp mở bán.</p>
        <Link to="/movies" className="mt-8 inline-block text-screen underline decoration-lamp underline-offset-4">
          Xem tất cả phim
        </Link>
      </div>
    </section>
  )
}

/** The schedule could not be loaded (brief §6): say so, offer a retry, never stay on the skeleton. */
function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <section aria-labelledby="hero-h" className={`${HERO_HEIGHT} flex items-center`}>
      <div role="alert" className={WRAP}>
        <h1 id="hero-h" className="display-wide text-step-4 font-extrabold sm:text-step-6">
          Không tải được lịch chiếu
        </h1>
        <p className="mt-4 max-w-prose text-pretty text-dust">
          Máy chủ của rạp chưa phản hồi nên chưa hiện được phim và suất chiếu. Kiểm tra kết nối mạng rồi thử lại.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-8 rounded-control bg-lamp px-5 py-3 font-semibold text-house transition-transform duration-150 ease-(--ease-enter) active:scale-[.985]"
        >
          Thử lại
        </button>
      </div>
    </section>
  )
}

function HeroSkeleton() {
  return (
    <section role="status" aria-label="Đang tải phim chiếu hôm nay" className={`${HERO_HEIGHT} flex bg-wall/40`}>
      <span className="sr-only">Đang tải phim chiếu hôm nay</span>
      <div aria-hidden="true" className={`${WRAP} flex flex-col justify-end gap-4 pb-12 sm:pb-16`}>
        <div className="h-5 w-56 rounded-sm bg-wall" />
        <div className="h-14 w-2/3 rounded-sm bg-wall" />
        <div className="mt-6 flex gap-3">
          <div className="h-16 w-28 rounded-control bg-wall" />
          <div className="h-16 w-28 rounded-control bg-wall" />
        </div>
      </div>
    </section>
  )
}

function RailSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="h-10 w-72 rounded-sm bg-wall" />
      <div className="mt-8 grid grid-cols-2 gap-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className={i >= 2 ? 'hidden sm:block' : ''}>
            <div className="aspect-[2/3] rounded-poster bg-wall" />
            <div className="mt-3 h-5 w-3/4 rounded-sm bg-wall" />
          </div>
        ))}
      </div>
    </div>
  )
}
