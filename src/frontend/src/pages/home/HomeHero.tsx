import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type TouchEvent } from 'react'
import { Link } from 'react-router'
import AgeBadge from '../../components/movie/AgeBadge'
import MoviePoster from '../../components/movie/MoviePoster'
import { Icon, LinkButton, type IconName } from '../../components/ui'
import { dateKey, formatDuration, formatReleaseDate, formatTime, formatWeekdayDay } from '../../lib/format'
import { bells } from '../../components/season/bells'
import { HeroSleigh } from '../../components/season/HeroSleigh'
import { Snow } from '../../components/season/Snow'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { isChristmasSeason } from '../../lib/season'
import { heroSlides, type HeroSlide } from './heroSlides'
import { HERO_FACE_RIGHT, HERO_KEEP_LEFT } from '../../content/picks'
import { HERO_HEIGHT, HERO_WRAP } from './layout'
import type { HomeData } from './useHomeData'

/** Showtimes printed on a slide; the film's page has them all. */
const SLOTS = 5
/** How long a switch may wait for its picture before going ahead without it. */
const DECODE_LIMIT_MS = 1500
/** The small buttons under the list of slides; they do nothing with reduced motion, so they go away. */
const CONTROL = 'inline-flex min-h-11 shrink-0 items-center justify-center rounded-control bg-house/80 px-3 hover:bg-raised motion-reduce:hidden lg:min-h-10 lg:w-full lg:px-0'
const TILT = [-2.2, 1.4, -0.8, 2.4, 1.7, -1.6, 2.1, -1.2]

interface Layer {
  key: number
  slide: HeroSlide
}

const SHADE = { hot: 'hero-shade-hot', film: 'hero-shade', campaign: 'hero-shade-campaign' }
const pictureOf = (slide: HeroSlide, wide: boolean) => (slide.kind === 'campaign' && !wide ? slide.tall : slide.image)

interface Props {
  data: HomeData
  /** False when the visitor comes back to Home: the first slide is simply there. */
  enter: boolean
  stopped: boolean
  onStopped: (stopped: boolean) => void
  /** The sleigh stands on the snow; nothing else should wait for it any longer. */
  onSettled: () => void
}

/**
 * Home hero (D37): films, the event and the offer take turns every 7 seconds. It waits while
 * the pointer or keyboard focus is on it, "Dừng tự chuyển" stops it for good (WCAG 2.2.2),
 * and with reduced motion it only changes when asked.
 */
export function HomeHero({ data, enter, stopped, onStopped, onSettled }: Props) {
  const slides = useMemo(() => heroSlides(data), [data])
  // swap = number of switches so far; 0 means the page-load entrance still owns the hero.
  const [view, setView] = useState({ index: 0, swap: 0 })
  const [layers, setLayers] = useState<Layer[]>(() => [{ key: 0, slide: slides[0] }])
  const latest = useRef(0)
  // The slide asked for last; the one on screen follows once its picture is ready.
  const picked = useRef(0)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const season = isChristmasSeason()
  const wide = useMediaQuery('(min-width: 64rem)')
  const [ringing, setRinging] = useState(bells.on)

  useEffect(() => {
    if (!season) onSettled()
  }, [season, onSettled])

  // Warm the cache, so a switch rarely waits on the network.
  useEffect(() => {
    for (const slide of slides) {
      const image = pictureOf(slide, wide)
      if (image) new Image().src = image
    }
  }, [slides, wide])

  const slide = slides[view.index]
  const animate = enter || view.swap > 0

  // Switch once the new picture is decoded, so it never wipes in over an empty frame; a newer pick wins.
  async function show(index: number) {
    if (index === picked.current) return
    picked.current = index
    const ticket = ++latest.current
    if (index === view.index) return // Back to the one on screen: only drop the pending change.
    const image = pictureOf(slides[index], wide)
    if (image) {
      const picture = new Image()
      picture.src = image
      await Promise.race([picture.decode().catch(() => undefined), new Promise((resolve) => window.setTimeout(resolve, DECODE_LIMIT_MS))])
    }
    if (ticket !== latest.current) return
    setView((prev) => ({ index, swap: prev.swap + 1 }))
    setLayers((prev) => [...prev.slice(-1), { key: ticket, slide: slides[index] }])
  }
  const step = (by: 1 | -1) => (picked.current + by + slides.length) % slides.length
  // When the top picture has landed, the one under it is hidden: drop it.
  const landed = (key: number) => setLayers((prev) => (prev[prev.length - 1]?.key === key ? prev.slice(-1) : prev))

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const by = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
    if (!by) return
    event.preventDefault()
    const next = step(by)
    event.currentTarget.querySelectorAll('button')[next]?.focus()
    void show(next)
  }
  function onTouchEnd(event: TouchEvent) {
    const from = touch.current
    touch.current = null
    if (!from || slides.length < 2) return
    const dx = event.changedTouches[0].clientX - from.x
    const dy = event.changedTouches[0].clientY - from.y
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) void show(step(dx < 0 ? 1 : -1))
  }

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Phim và sự kiện nổi bật"
      data-stopped={stopped || undefined}
      onTouchStart={(event) => { touch.current = { x: event.touches[0].clientX, y: event.touches[0].clientY } }}
      onTouchEnd={onTouchEnd}
      className={`relative isolate flex overflow-hidden ${HERO_HEIGHT}`}
    >
      <div aria-hidden="true" className="hero-stage absolute inset-0 -z-20">
        {layers.map((layer) => {
          const image = pictureOf(layer.slide, wide)
          return (
          <div
            key={layer.key}
            onAnimationEnd={(event) => { if (event.target === event.currentTarget) landed(layer.key) }}
            className={`absolute inset-0 overflow-hidden bg-house ${layer.key === 0 ? '' : 'hero-wipe'}`}
          >
            {image ? (
              <img
                src={image}
                alt=""
                width={1600}
                height={900}
                fetchPriority={layer.key === 0 ? 'high' : 'auto'}
                onError={(event) => { event.currentTarget.style.visibility = 'hidden' }}
                className={`w-full object-cover ${layer.slide.kind === 'campaign' ? 'h-[60%] object-[50%_36%] lg:h-full' : `h-full object-[60%_30%] ${HERO_FACE_RIGHT.has(layer.slide.id) ? 'lg:ml-[17%]' : HERO_KEEP_LEFT.has(layer.slide.id) ? 'lg:max-xl:object-[0%_30%]' : ''}`} ${animate ? 'hero-settle' : ''}`}
              />
            ) : (
              <div className="size-full bg-wall" />
            )}
            <div className={`absolute inset-0 ${SHADE[layer.slide.kind]}`} />
          </div>
          )
        })}
      </div>
      {season && (
        <>
          <Snow className="-z-10" />
          <div aria-hidden="true" className="hero-ridge pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-26 lg:h-37.5" />
          <HeroSleigh fly={enter} onLand={onSettled} />
        </>
      )}

      <div
        className={`hero-zone ${HERO_WRAP} grid grid-cols-[minmax(0,1fr)] content-end gap-6 pt-10 lg:content-center lg:grid-cols-[minmax(0,1fr)_4rem] lg:items-center lg:gap-8 lg:pt-0 ${season ? 'pb-28' : 'pb-10'}`}
      >
        {/* Read out when the visitor changes slides, silent while they change by themselves. */}
        <div key={view.swap} aria-live={stopped ? 'polite' : 'off'} className="min-w-0">
          {slide.kind === 'hot' && <HotSlide slide={slide} animate={animate} />}
          {slide.kind === 'film' && <FilmSlide slide={slide} isToday={data.isToday} animate={animate} />}
          {slide.kind === 'campaign' && <CampaignSlide slide={slide} animate={animate} />}
        </div>

        {slides.length > 1 && (
          // Pictures only: the big title already names the slide. On wide screens the list steps out of the
          // column, or it would stand in front of the picture's subject.
          <div className="flex min-w-0 items-center gap-1 lg:translate-x-[max(0px,calc(37vw-32.25rem))] lg:flex-col lg:max-[86rem]:mb-10">
            <ul aria-label="Chọn phim hoặc sự kiện" onKeyDown={onKeyDown} className="flex min-w-0 flex-1 gap-1.5 lg:flex-col lg:gap-1">
              {slides.map((item, index) => {
                const current = index === view.index
                return (
                  <li key={item.id} className="min-w-0 max-lg:flex-1">
                    <button
                      type="button"
                      data-hero-slide={item.id}
                      aria-current={current || undefined}
                      title={item.title}
                      onClick={() => void show(index)}
                      className={`relative flex w-full items-center gap-3 overflow-hidden text-left transition-colors duration-200 max-lg:h-11 lg:rounded-control lg:px-2.5 lg:py-1.5 lg:hover:bg-raised ${current ? 'lg:bg-raised' : 'lg:bg-house/75'}`}
                    >
                      <SlideThumb slide={item} />
                      <span className="sr-only">{item.title}</span>
                      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px] bg-screen/30 lg:hidden" />
                      {current && <span aria-hidden="true" className="hero-clock" onAnimationEnd={() => { if (!stopped) void show(step(1)) }} />}
                    </button>
                  </li>
                )
              })}
            </ul>
            {/* Up to 1376 px wide the assistant stands under the list, so the buttons go to its left. */}
            <div className="flex gap-1 lg:w-full lg:flex-col lg:max-[86rem]:absolute lg:max-[86rem]:top-full lg:max-[86rem]:mt-6 lg:max-[86rem]:right-[calc(100%+2rem)] lg:max-[86rem]:w-auto lg:max-[86rem]:flex-row lg:max-[86rem]:*:w-12">
              {season && (
                <button
                  type="button"
                  id="hero-bells"
                  aria-pressed={ringing}
                  aria-label="Tiếng chuông xe tuần lộc"
                  onClick={() => setRinging(bells.toggle())}
                  title={ringing ? 'Tắt tiếng chuông' : 'Bật tiếng chuông'}
                  className={CONTROL}
                >
                  <Icon name={ringing ? 'bell' : 'bell-off'} className="size-4.5" />
                </button>
              )}
              <button
                type="button"
                id="hero-stop"
                aria-pressed={stopped}
                aria-label="Dừng tự chuyển"
                onClick={() => onStopped(!stopped)}
                title={stopped ? 'Chạy tự chuyển' : 'Dừng tự chuyển'}
                className={CONTROL}
              >
                <Icon name={stopped ? 'play' : 'pause'} className="size-4.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

/** Small picture in the list of slides: a poster, the month in neon, or the campaign's picture. Wide screens only. */
function SlideThumb({ slide }: { slide: HeroSlide }) {
  const [failed, setFailed] = useState(false)
  // In a low window the whole list still has to fit under the header.
  const box = 'h-14 w-10 shrink-0 rounded-[5px] max-lg:hidden [@media(max-height:47rem)]:h-11 [@media(max-height:47rem)]:w-8'
  if (slide.kind === 'hot') {
    return (
      <span
        aria-hidden="true"
        className={`${box} display-wide tabular grid place-items-center overflow-hidden bg-pine bg-[url(/art/hero-bokeh.webp)] bg-size-[auto_260%] bg-position-[62%_40%] text-[1.55rem] font-extrabold leading-none text-[#fff6e0] [text-shadow:0_0_3px_#ffb43c,0_0_8px_#ff9a1f,0_0_14px_#ff8a00]`}
      >
        {slide.month}
      </span>
    )
  }
  const poster = slide.kind === 'film' ? slide.film.movie.posterUrl : slide.thumb
  if (poster && !failed) return <img src={poster} alt="" width={40} height={56} onError={() => setFailed(true)} className={`${box} bg-wall object-cover`} />
  return (
    <span aria-hidden="true" className={`${box} grid place-items-center bg-pine`}>
      <Icon name={slide.kind === 'campaign' ? slide.icon : 'film'} />
    </span>
  )
}

const order = (n: number): CSSProperties => ({ animationDelay: `${360 + n * 80}ms` })
const fade = (animate: boolean) => (animate ? 'animate-enter-fade' : '')

function Title({ text, animate }: { text: string; animate: boolean }) {
  return (
    <h1 id="hero-h" className="display-wide mt-3 max-w-[18ch] wrap-anywhere text-step-4 font-extrabold max-[320px]:text-step-3 sm:text-step-5">
      {text.split(' ').map((word, index) => (
        <span key={index}>
          {index > 0 && ' '}
          <span className={`hero-word ${animate ? 'hero-word-in' : ''}`}>
            <span style={{ '--i': index } as CSSProperties}>{word}</span>
          </span>
        </span>
      ))}
    </h1>
  )
}

function Kind({ tone, icon, children }: { tone: 'moss' | 'sky'; icon: IconName; children: string }) {
  return (
    <p className={`flex items-center gap-2 font-semibold ${tone === 'moss' ? 'text-moss' : 'text-sky'}`}>
      <Icon name={icon} className="size-4.5" />
      {children}
    </p>
  )
}

function FilmSlide({ slide, isToday, animate }: { slide: Extract<HeroSlide, { kind: 'film' }>; isToday: boolean; animate: boolean }) {
  const { movie, showtimes } = slide.film
  const day = isToday ? 'hôm nay' : formatWeekdayDay(showtimes[0].startsAt)
  return (
    <>
      <div className={fade(animate)}>
        {isToday ? (
          <Kind tone="moss" icon="film">Đang chiếu</Kind>
        ) : (
          <p className="text-pretty text-dust">Chưa còn suất hôm nay. Suất gần nhất: <span className="whitespace-nowrap">{day}</span></p>
        )}
      </div>
      <Title text={movie.title} animate={animate} />
      <div style={order(1)} className={`mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 ${fade(animate)}`}>
        <AgeBadge rating={movie.ageRating} />
        <span className="tabular">{formatDuration(movie.durationMinutes)}</span>
        <span>{movie.genres.join(', ')}</span>
        {movie.releaseDate && <span className="max-sm:hidden">Khởi chiếu {formatReleaseDate(movie.releaseDate)}</span>}
      </div>
      {movie.synopsis && <p style={order(2)} className={`mt-3 line-clamp-2 max-w-[52ch] ${fade(animate)}`}>{movie.synopsis}</p>}
      <div style={order(3)} className={`mt-5 ${fade(animate)}`}>
        <div className="flex items-baseline gap-3">
          <h2 className="font-semibold">Suất chiếu {day}</h2>
          <span className="tabular text-caption text-dust">
            {showtimes.length > SLOTS ? `${SLOTS} trong ${showtimes.length} suất` : `${showtimes.length} suất`}
          </span>
        </div>
        <ul className="mt-2.5 flex flex-wrap gap-2.5">
          {showtimes.slice(0, SLOTS).map((showtime, index) => (
            <li key={showtime.id} className={index > 2 ? 'max-sm:hidden' : ''}>
              <Link
                data-showtime-time={formatTime(showtime.startsAt)}
                data-showtime-date={dateKey(showtime.startsAt)}
                data-showtime-format={showtime.format}
                to={`/showtimes/${showtime.id}/seats`}
                aria-label={`Chọn ghế suất ${formatTime(showtime.startsAt)}, ${formatWeekdayDay(showtime.startsAt)}, định dạng ${showtime.format}`}
                className="flex min-w-24 flex-col rounded-control border border-seat-line bg-house/90 px-4 py-2 transition-[transform,border-color] duration-150 ease-(--ease-enter) hover:-translate-y-px hover:border-lamp active:translate-y-px active:scale-[.985]"
              >
                <span className="tabular text-step-1 font-bold leading-tight">{formatTime(showtime.startsAt)}</span>
                <span className="text-caption text-dust">{showtime.format}</span>
              </Link>
            </li>
          ))}
        </ul>
        <LinkButton id="home-movie-details" to={`/movies/${movie.id}`} className="sweep mt-5">
          <Icon name="ticket" />
          Đặt vé
          <span className="sr-only"> {movie.title}, chọn trong mọi ngày chiếu</span>
        </LinkButton>
      </div>
    </>
  )
}

function CampaignSlide({ slide, animate }: { slide: Extract<HeroSlide, { kind: 'campaign' }>; animate: boolean }) {
  return (
    // Narrower than a film's words: the sign in the picture starts right after them.
    <div className="lg:max-w-[44%] xl:max-w-[26rem] 2xl:max-w-[34rem]">
      <div className={fade(animate)}>
        <Kind tone="sky" icon={slide.icon}>{slide.label}</Kind>
      </div>
      <Title text={slide.title} animate={animate} />
      <ul style={order(1)} className={`mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 ${fade(animate)}`}>
        {slide.facts.map((fact) => (
          <li key={fact.text} className="flex items-center gap-2">
            <Icon name={fact.icon} className="size-4.5" />
            {fact.text}
          </li>
        ))}
      </ul>
      <p style={order(2)} className={`mt-3 max-w-[46ch] text-pretty ${fade(animate)}`}>{slide.text}</p>
      <div style={order(3)} className={`mt-6 ${fade(animate)}`}>
        <LinkButton to={slide.link.to} className="sweep">
          <Icon name={slide.icon} />
          {slide.link.label}
        </LinkButton>
      </div>
    </div>
  )
}

/** The month's releases as eight stamps beside a neon sign; words and posters are live HTML. */
function HotSlide({ slide, animate }: { slide: Extract<HeroSlide, { kind: 'hot' }>; animate: boolean }) {
  return (
    <div className="grid items-center gap-5 lg:grid-cols-[minmax(0,4.1fr)_minmax(0,6.4fr)] lg:gap-10">
      <div>
        <h1 id="hero-h" className="display-wide text-[clamp(2.75rem,5.5vw,4.9rem)] font-extrabold leading-none">
          <span className="neon block pb-[0.12em]">Phim hot</span> <span className="neon neon-teal block">tháng {slide.month}</span>
        </h1>
        <p style={order(4)} className={`mt-4 max-w-[34ch] text-pretty ${fade(animate)}`}>
          {slide.released} phim đang chiếu ra mắt trong tháng này. Chọn một áp phích để xem lịch và đặt vé.
        </p>
        <div style={order(5)} className={`mt-5 ${fade(animate)}`}>
          <LinkButton to="/movies" className="sweep">
            <Icon name="ticket" />
            Chọn phim
          </LinkButton>
        </div>
      </div>
      <ul className="grid grid-cols-4 gap-x-2 gap-y-2.5 max-lg:max-w-96 lg:gap-x-3.5 lg:gap-y-4">
        {slide.movies.map((movie, index) => (
          <li key={movie.id}>
            <Link
              to={`/movies/${movie.id}`}
              aria-label={movie.title}
              title={movie.title}
              className="stamp block"
              style={{ '--i': index, '--r': `${TILT[index]}deg` } as CSSProperties}
            >
              <MoviePoster title={movie.title} src={movie.posterUrl} eager className="rounded-none! shadow-none!" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
