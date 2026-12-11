import { useRef, useState } from 'react'

const LINK_STYLE = 'text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp'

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

export default function MovieTrailer({ title, trailerUrl }: { title: string; trailerUrl: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [showPlayer, setShowPlayer] = useState(false)

  const url = URL.canParse(trailerUrl) ? new URL(trailerUrl) : null
  if (url?.protocol !== 'https:') return null

  const videoId = getYouTubeVideoId(url)
  if (!videoId) {
    return (
      <a href={url.href} target="_blank" rel="noreferrer" className={`mt-5 inline-block ${LINK_STYLE}`}>
        Xem trailer (mở trang mới)
      </a>
    )
  }

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          dialogRef.current?.showModal()
          setShowPlayer(true)
        }}
        className={`mt-5 ${LINK_STYLE}`}
      >
        Xem trailer
      </button>

      <dialog
        ref={dialogRef}
        aria-label={`Trailer ${title}`}
        onClose={() => setShowPlayer(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
        className="m-auto aspect-video w-[calc(100%_-_2rem)] max-w-[min(72rem,calc((100dvh_-_2rem)*16/9))] overflow-hidden rounded-panel border-0 bg-black p-0 backdrop:bg-house/80"
      >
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
      </dialog>
    </>
  )
}
