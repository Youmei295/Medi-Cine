import type { IconName } from '../../components/ui'
import { currentEvents, currentOffers } from '../../content/campaigns'
import { HERO_FILMS } from '../../content/picks'
import { dateKey } from '../../lib/format'
import { isChristmasSeason } from '../../lib/season'
import type { MovieDetails } from '../../types/api'
import type { HomeData, MovieOfDay } from './useHomeData'

/** One turn of the hero (D37): the month's releases, a film of the day, an event or an offer. */
export type HeroSlide = { id: string; title: string; image: string | null } & (
  | { kind: 'hot'; month: number; movies: MovieDetails[]; released: number }
  | { kind: 'film'; film: MovieOfDay }
  | {
      kind: 'campaign'
      /** Upright picture for narrow screens, and the small one in the list of slides. */
      tall: string
      thumb: string
      label: string
      icon: IconName
      facts: { icon: IconName; text: string }[]
      text: string
      link: { to: string; label: string }
    }
)

const STAMPS = 8

/** Films released this month, newest first; the server's catalogue decides, nothing is picked by hand. */
function monthlySlide(data: HomeData, now: Date): HeroSlide | null {
  const key = dateKey(now).slice(0, 7)
  const month = Number(key.slice(5))
  const released = data.nowShowing.filter((movie) => movie.releaseDate?.startsWith(key))
  const movies = released.filter((movie) => movie.posterUrl).slice(0, STAMPS)
  if (!isChristmasSeason(now) || movies.length < STAMPS / 2) return null
  return { id: 'hot', kind: 'hot', title: `Phim hot tháng ${month}`, month, image: '/art/hero-bokeh.webp', movies, released: released.length }
}

/**
 * The hero's running order: month, film, event, film, film, offer. The films are the team's
 * picks that still play on the day shown on Home, then the newest others, those with a still first. What has ended
 * or is missing is left out, so outside the season only films remain.
 */
export function heroSlides(data: HomeData, now = new Date()): HeroSlide[] {
  const hasStill = (film: MovieOfDay) => Boolean(film.movie.backdropUrl)
  const picked = HERO_FILMS.flatMap((id) => data.showing.find((film) => film.movie.id === id) ?? [])
  const others = data.showing.filter((film) => !picked.includes(film))
  const films = [...picked, ...others.filter(hasStill), ...others.filter((film) => !hasStill(film))]
    .slice(0, 3)
    .map((film): HeroSlide => ({ id: film.movie.id, kind: 'film', title: film.movie.title, image: film.movie.backdropUrl ?? null, film }))

  const [event] = currentEvents(now.getTime())
  const [offer] = currentOffers(now.getTime())
  const eventSlide: HeroSlide | undefined = event && {
    id: event.id,
    kind: 'campaign',
    label: 'Sự kiện',
    icon: 'calendar',
    title: event.title,
    image: event.pictures.wide,
    tall: event.pictures.tall,
    thumb: event.pictures.thumb,
    facts: [{ icon: 'clock', text: event.period }],
    text: event.summary,
    link: event.link,
  }
  const offerSlide: HeroSlide | undefined = offer && {
    id: offer.id,
    kind: 'campaign',
    label: 'Ưu đãi',
    icon: 'ticket',
    // The amount and its ₫ stay on one line.
    title: `Giảm ${offer.discount.replace(' ', '\u00a0')}${offer.popup ? ` ${offer.popup.line}` : `: ${offer.title}`}`,
    image: offer.heroImage ?? offer.image,
    tall: offer.image,
    thumb: offer.image,
    facts: [
      { icon: 'calendar', text: offer.period },
      { icon: 'ticket', text: `Mã ${offer.code}` },
    ],
    text: offer.summary,
    link: { to: '/offers', label: 'Xem ưu đãi' },
  }
  return [monthlySlide(data, now), films[0], eventSlide, films[1], films[2], offerSlide].filter((slide): slide is HeroSlide => Boolean(slide))
}
