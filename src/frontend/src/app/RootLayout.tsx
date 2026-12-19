import { Suspense, useCallback, useState } from 'react'
import { Outlet, ScrollRestoration, useLocation } from 'react-router'
import AssistantChatWidget from '../components/assistant/AssistantChatWidget'
import { SiteFooter } from '../components/layout/SiteFooter'
import { SiteHeader } from '../components/layout/SiteHeader'
import { MusicButton } from '../components/season/MusicButton'
import { SkyBackdrop } from '../components/layout/SkyBackdrop'
import { isChristmasSeason } from '../lib/season'
import { useRouteAnnouncer } from '../hooks/useRouteAnnouncer'

// Customer pages: one sky behind everything (D37), the site header and footer, and the page in between.
export default function RootLayout() {
  const [unreadRevision, setUnreadRevision] = useState(0)
  const refreshUnreadNotifications = useCallback(() => setUnreadRevision((n) => n + 1), [])
  const { pathname } = useLocation()
  // Choosing seats and paying: the page needs the whole height and no way to wander off.
  const booking = pathname.startsWith('/showtimes/') || pathname === '/checkout'

  const { mainRef, announcement } = useRouteAnnouncer(pathname)

  return (
    <div className={`flex min-h-dvh flex-col ${isChristmasSeason() ? '[--header-h:6rem] sm:[--header-h:7rem]' : '[--header-h:4.5rem]'}`}>
      <SkyBackdrop snow={booking ? 0.45 : 1} />
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-lamp focus:px-4 focus:py-2 focus:text-house">
        Bỏ qua điều hướng
      </a>
      <SiteHeader unreadRevision={unreadRevision} sticky={!booking} />
      {/* tabIndex -1: focus lands here after a page change; no ring on the whole page. */}
      <main id="main" ref={mainRef} tabIndex={-1} className="relative isolate flex-1 overflow-x-clip focus:outline-none">
        {/* While a page's chunk loads (first visit only), hold the space so the layout does not jump. */}
        <Suspense fallback={
          <div role="status" aria-label="Đang tải trang" className="min-h-[60vh]">
            <span className="sr-only">Đang tải trang</span>
          </div>
        }>
          <Outlet context={{ refreshUnreadNotifications }} />
        </Suspense>
      </main>
      {!booking && <SiteFooter />}
      <AssistantChatWidget />
      {/* Opposite the assistant. While booking it stands above the bottom bar of small screens. */}
      <MusicButton className={`fixed left-4 z-30 border border-seat-line bg-wall/90 shadow-float sm:left-6 ${booking ? 'bottom-24 lg:bottom-6' : 'bottom-4 sm:bottom-6'}`} />
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <ScrollRestoration />
    </div>
  )
}
