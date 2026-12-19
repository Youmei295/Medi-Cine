import { useEffect, useRef, useState } from 'react'
import { music } from '../../components/season/music'
import { Icon } from '../../components/ui/Icon'

const BUTTON_STYLE = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-seat-line text-center font-semibold text-screen transition-[transform,border-color] duration-150 ease-(--ease-enter) hover:border-lamp active:scale-[.985]'

function getYouTubeVideoId(url: URL) {
  let videoId: string | null = null
  if (url.hostname === 'youtu.be') {
    videoId = url.pathname.slice(1)
  } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) && url.pathname === '/watch') {
    videoId = url.searchParams.get('v')
  } else if (['youtube.com', 'www.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(url.hostname)) {
    videoId = /^\/(?:embed|shorts)\/([^/]+)$/.exec(url.pathname)?.[1] ?? null
  }
  return videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : null
}

export default function MovieTrailer({ title, trailerUrl, preview }: { title: string; trailerUrl: string; preview?: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [showPlayer, setShowPlayer] = useState(false)

  // The trailer has the sound to itself.
  useEffect(() => {
    if (!showPlayer) return
    music.hold('trailer')
    return () => music.release('trailer')
  }, [showPlayer])

  const url = URL.canParse(trailerUrl) ? new URL(trailerUrl) : null
  if (url?.protocol !== 'https:') return null

  const style = `${BUTTON_STYLE} ${preview ? 'px-3' : 'mt-6 bg-house/60 px-5'}`
  const videoId = getYouTubeVideoId(url)
  if (!videoId) {
    return (
      <a id="movie-trailer-open" href={url.href} target="_blank" rel="noreferrer" className={style}>
        <Icon name="play" />
        {preview ? 'Xem thử trailer (mở trang mới)' : 'Xem trailer (mở trang mới)'}
      </a>
    )
  }

  return (
    <>
      <button
        id="movie-trailer-open"
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          dialogRef.current?.showModal()
          setShowPlayer(true)
        }}
        className={style}
      >
        <Icon name="play" />
        {preview ? 'Xem thử trailer' : 'Xem trailer'}
      </button>

      <dialog
        ref={dialogRef}
        aria-label={`Trailer ${title}`}
        onCancel={(event) => event.stopPropagation()}
        onClose={() => setShowPlayer(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
        // 5.5rem = the 2rem margin plus the close row above the player.
        className="m-auto w-[calc(100%_-_2rem)] max-w-[min(72rem,calc((100dvh_-_5.5rem)*16/9))] overflow-visible border-0 bg-transparent p-0 text-screen backdrop:bg-house/80"
      >
        {/* A visible close control: touch screens have no Escape key, and the backdrop is easy to miss. */}
        <div className="flex justify-end pb-2">
          <button
            id="movie-trailer-close"
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="inline-flex min-h-11 items-center gap-2 rounded-control border border-seat-line bg-house px-4 font-semibold text-screen transition-colors duration-150 hover:border-lamp"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true" className="size-4">
              <path d="M5 5l10 10M15 5L5 15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            Đóng
          </button>
        </div>
        {/* house, not pure black: the frame shows while the video loads and matches the page. */}
        <div className="relative aspect-video overflow-hidden rounded-panel bg-house">
          {showPlayer && (
            <iframe
              className="absolute inset-0 h-full w-full border-0"
              src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&playsinline=1`}
              title={`Trình phát trailer ${title}`}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="autoplay; encrypted-media; picture-in-picture"
              allowFullScreen
            />
          )}
        </div>
      </dialog>
    </>
  )
}
