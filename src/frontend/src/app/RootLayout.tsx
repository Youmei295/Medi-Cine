import { Suspense, useCallback, useState, type FormEvent } from 'react'
import { Link, Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router'
import AssistantChatWidget from '../components/assistant/AssistantChatWidget'
import { NotificationBell } from '../components/notifications/NotificationBell'
import { AmbientGlow, BrandMark } from '../components/ui'
import { useSession } from '../lib/session'
import { useRouteAnnouncer } from '../hooks/useRouteAnnouncer'

// Site header per brief §4: logo, Đang chiếu, Sắp chiếu, search field, login / account.
// Phones (< 640 px) get one "Phim" link instead of the two tabs. The search
// field and the account name show from 1024 px (at 768 px with a signed-in user
// they overflowed the bar); the search is hidden on the catalogue, which has its own.
export default function RootLayout() {
  const { session, status, signOut } = useSession()
  const [unreadRevision, setUnreadRevision] = useState(0)
  const refreshUnreadNotifications = useCallback(() => setUnreadRevision((n) => n + 1), [])
  const { pathname, search } = useLocation()
  const onCatalogue = pathname === '/movies'
  const comingSoon = onCatalogue && new URLSearchParams(search).get('status') === 'coming-soon'

  const { mainRef, announcement } = useRouteAnnouncer(pathname)

  const link = (active: boolean) =>
    active ? 'text-screen underline decoration-lamp decoration-2 underline-offset-8' : 'text-dust hover:text-screen'

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-lamp focus:px-4 focus:py-2 focus:text-house">
        Bỏ qua điều hướng
      </a>
      <header className="border-b border-aisle">
        <nav aria-label="Điều hướng chính" className="mx-auto flex min-h-18 max-w-content flex-wrap items-center gap-x-2 whitespace-nowrap px-4 sm:h-18 sm:flex-nowrap sm:gap-8 sm:px-6">
          {/* py-3: the wordmark is 18 px tall; the padding gives it a 42 px tap target. */}
          <Link to="/" className="display-wide inline-flex shrink-0 items-center gap-2.5 py-3 text-step-0 font-extrabold tracking-tight sm:text-step-1">
            {/* The mark only from 640 px: the phone header has no room to spare. */}
            <BrandMark className="hidden size-7 sm:block" />
            MEDI-CINE
          </Link>
          <Link id="header-movies" to="/movies" aria-current={onCatalogue ? 'page' : undefined} className={`sm:hidden ${link(onCatalogue)}`}>
            Phim
          </Link>
          <Link
            id="header-now-showing"
            to="/movies"
            aria-current={onCatalogue && !comingSoon ? 'page' : undefined}
            className={`hidden sm:inline ${link(onCatalogue && !comingSoon)}`}
          >
            Đang chiếu
          </Link>
          <Link
            id="header-coming-soon"
            to="/movies?status=coming-soon"
            aria-current={comingSoon ? 'page' : undefined}
            className={`hidden sm:inline ${link(comingSoon)}`}
          >
            Sắp chiếu
          </Link>
          {/* One right-hand group: a separate spacer element would add one more gap on phones. */}
          <div className="ml-auto flex max-w-full items-center gap-4 sm:gap-8">
            {!onCatalogue && <HeaderSearch />}
            {session ? (
              <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-1 text-dust sm:flex-nowrap sm:gap-4">
                {session.user.role === 'ADMIN' && (
                  <Link id="header-admin" to="/admin" className={link(pathname.startsWith('/admin'))}>
                    Quản trị
                  </Link>
                )}
                {session.user.role === 'CUSTOMER' && (
                  <Link
                    id="header-bookings"
                    to="/bookings"
                    aria-current={pathname === '/bookings' ? 'page' : undefined}
                    className={link(pathname === '/bookings')}
                  >
                    Vé của tôi
                  </Link>
                )}
                {session.user.role === 'STAFF' && (
                  <Link id="header-staff" to="/staff/check-in" className={link(pathname.startsWith('/staff'))}>
                    Soát vé
                  </Link>
                )}
                {status === 'authenticated' && session.user.role === 'CUSTOMER' && (
                  <NotificationBell key={session.user.id} revision={unreadRevision} />
                )}
                {session.user.role === 'CUSTOMER' ? (
                  <>
                    {/* Wide screens: the name opens the account page (UC06). Narrower ones have no
                        room for the name and "Đăng xuất": "Tài khoản" opens the page, which signs out. */}
                    <Link
                      id="header-profile-desktop"
                      to="/profile"
                      title={`Tài khoản: ${session.user.displayName}`}
                      aria-current={pathname === '/profile' ? 'page' : undefined}
                      className={`hidden max-w-44 truncate lg:inline ${link(pathname === '/profile')}`}
                    >
                      {session.user.displayName}
                    </Link>
                    <Link
                      id="header-profile-compact"
                      to="/profile"
                      aria-label="Tài khoản"
                      aria-current={pathname === '/profile' ? 'page' : undefined}
                      className={`inline-flex h-11 min-w-11 items-center justify-center rounded-control lg:hidden ${link(pathname === '/profile')}`}
                    >
                      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 sm:hidden" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                        <circle cx="12" cy="8" r="3.5" />
                        <path d="M5.5 20v-1a6.5 6.5 0 0 1 13 0v1" />
                      </svg>
                      <span className="hidden sm:inline">Tài khoản</span>
                    </Link>
                  </>
                ) : (
                  <span title={session.user.displayName} className="hidden max-w-44 truncate lg:inline">
                    {session.user.displayName}
                  </span>
                )}
                <button
                  id="header-logout"
                  type="button"
                  onClick={() => void signOut()}
                  className={`hover:text-screen ${session.user.role === 'CUSTOMER' ? 'hidden lg:inline' : ''}`}
                >
                  Đăng xuất
                </button>
              </span>
            ) : (
              <Link id="header-login" to="/login" aria-current={pathname === '/login' ? 'page' : undefined} className={link(pathname === '/login')}>
                Đăng nhập
              </Link>
            )}
          </div>
        </nav>
      </header>
      {/* tabIndex -1: focus lands here after a page change; no ring on the whole page. */}
      <main id="main" ref={mainRef} tabIndex={-1} className="relative isolate focus:outline-none">
        {/* Soft teal light at the top of every page; movie pages add the film's own colour over it (D36). */}
        <AmbientGlow className="h-[26rem]" />
        {/* While a page's chunk loads (first visit only), hold the space so the layout does not jump. */}
        <Suspense fallback={
          <div role="status" aria-label="Đang tải trang" className="min-h-[60vh]">
            <span className="sr-only">Đang tải trang</span>
          </div>
        }>
          <Outlet context={{ refreshUnreadNotifications }} />
        </Suspense>
      </main>
      <AssistantChatWidget />
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <ScrollRestoration />
    </>
  )
}

/** Sends the text to the catalogue (?q=…), which runs the search (UC01). */
function HeaderSearch() {
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const id = 'header-search'

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    const q = text.trim()
    navigate(q ? `/movies?q=${encodeURIComponent(q)}` : '/movies')
    setText('')
  }

  return (
    <form role="search" onSubmit={onSubmit} className="hidden lg:block">
      <label htmlFor={id} className="sr-only">
        Tìm phim theo tên
      </label>
      <input
        id={id}
        name="search"
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Tìm phim…"
        autoComplete="off"
        maxLength={200} // listMovies `search` maxLength (openapi)
        className="h-10 w-56 rounded-control border border-seat-line bg-wall px-3 text-screen placeholder:text-dust"
      />
    </form>
  )
}
