import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { hasStarted, popupOffer } from '../../content/campaigns'
import { copyText } from '../../lib/clipboard'
import { isChristmasSeason } from '../../lib/season'
import { Garland } from '../layout/Garland'
import { bells } from '../season/bells'
import { Icon } from '../ui'

const SEEN = 'medi-cine.offer-popup'
/** Let the page settle first, so the coupon arrives over Home and not over a blank screen. */
const DELAY_MS = 1400

/** True once per tab session. `?popup=off` (or `on`) decides it for screenshots and automated tests. */
function mayOpen(): boolean {
  try {
    const forced = new URLSearchParams(window.location.search).get('popup')
    if (forced === 'on') return true
    if (forced === 'off') sessionStorage.setItem(SEEN, '1')
    return sessionStorage.getItem(SEEN) === null
  } catch {
    return false // Storage blocked: it would come back on every visit, so never show it.
  }
}

/**
 * The current offer as a printed coupon under the fir garland, shown once per session when Home opens (D37), before
 * Santa flies: `onDone` tells that it has been closed, or that there is nothing to show.
 * A native modal dialog: focus moves in, Esc and the backdrop close it, focus goes back.
 */
export function OfferPopup({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const navigate = useNavigate()
  const [offer] = useState(() => popupOffer())

  // Leaving for the films with the code: Santa flies when the customer comes back to Home, or here
  // after all if a quick Back meant that Home was never left.
  const leaving = useRef(false)
  useEffect(() => {
    const onBack = () => { if (leaving.current) onDone() }
    window.addEventListener('popstate', onBack)
    return () => window.removeEventListener('popstate', onBack)
  }, [onDone])

  useEffect(() => {
    if (!offer || !mayOpen()) {
      onDone()
      return
    }
    if (!ready) return
    const timer = window.setTimeout(() => {
      // Never on top of something the customer has already opened.
      if (!ref.current || document.querySelector('dialog[open]')) {
        onDone()
        return
      }
      try {
        sessionStorage.setItem(SEEN, '1')
      } catch {
        // mayOpen() has already read it once; nothing else to do.
      }
      ref.current.showModal()
      titleRef.current?.focus() // the offer is read out first, not "Đóng"
    }, DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [offer, ready, onDone])

  if (!offer?.popup) return null
  const open = hasStarted(offer)
  const festive = isChristmasSeason()
  const close = () => {
    if (festive) bells.ready() // inside the click, as Safari wants it
    ref.current?.close()
  }

  return (
    <dialog
      ref={ref}
      id="offer-popup"
      aria-labelledby="offer-popup-title"
      onClose={() => { if (!leaving.current) onDone() }}
      onClick={(event) => event.target === event.currentTarget && close()}
      className="offer-popup m-auto max-h-[94dvh] w-[min(50rem,calc(100%-2rem))] overflow-y-auto bg-transparent p-0 text-screen"
    >
      {festive && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-18">
          <Garland offset={110} />
        </div>
      )}
      <div className={`coupon relative ${festive ? 'mt-6' : ''} grid rounded-panel sm:grid-cols-[1fr_1.06fr]`}>
        <button
          type="button"
          id="offer-popup-close"
          aria-label="Đóng"
          onClick={close}
          className={`absolute right-3 z-10 grid ${festive ? 'top-14' : 'top-3'} size-11 place-items-center rounded-full bg-house/80 hover:bg-house`}
        >
          <Icon name="close" />
        </button>
        <img src={offer.popup.image} alt="" width={1000} height={1200} className="h-60 w-full object-cover object-[50%_56%] sm:absolute sm:inset-y-0 sm:left-0 sm:h-full sm:w-[48.5%]" />
        <div className="flex flex-col items-start px-6 pb-4 pt-5 sm:col-start-2 sm:px-9 sm:min-h-[31rem] sm:justify-center sm:pb-6 sm:pt-16">
          <p className="font-semibold text-lamp">{offer.period}</p>
          <h2 ref={titleRef} id="offer-popup-title" tabIndex={-1} className="display-wide mt-2 text-balance text-step-3 font-extrabold leading-tight focus:outline-none">
            Giảm {offer.discount} {offer.popup.line}
          </h2>
          <p className="mt-2.5 text-screen">{offer.summary} Nhập mã ở bước xác nhận đặt vé, mỗi đơn một mã.</p>
          <p className="display-wide my-5 w-full select-all rounded-control border-2 border-dashed border-screen/70 py-2.5 text-center text-step-2 font-bold tracking-wider">
            {offer.code}
          </p>
          <button
            type="button"
            id="offer-popup-take"
            onClick={() => {
              leaving.current = true
              close()
              if (open) void copyText(offer.code)
              navigate(open ? '/movies' : '/offers')
            }}
            className="sweep inline-flex min-h-12 w-full items-center justify-center rounded-control bg-lamp px-5 font-bold text-house"
          >
            {open ? 'Chép mã và chọn phim' : 'Xem các ưu đãi tháng 12'}
          </button>
          <button type="button" onClick={close} className="mx-auto mt-1 min-h-11 px-4 text-dust underline underline-offset-4 hover:text-screen">
            Để sau
          </button>
        </div>
      </div>
    </dialog>
  )
}
