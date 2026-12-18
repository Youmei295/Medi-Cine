import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { NotificationBell } from '../notifications/NotificationBell'
import { Icon, Logo } from '../ui'
import { isChristmasSeason } from '../../lib/season'
import { useSession } from '../../lib/session'
import { Garland } from './Garland'
import { SideMenu } from './SideMenu'

/**
 * Customer header (brief §4, D37): menu, logo, catalogue links, search, "Đặt vé"
 * and the account. What does not fit a width is in the side menu. It stays on
 * screen from 640 px, except while booking, where the seat map needs the height.
 */
export function SiteHeader({ unreadRevision, sticky }: { unreadRevision: number; sticky: boolean }) {
  const { session, status, signOut } = useSession()
  const { pathname, search } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const season = isChristmasSeason()
  const role = session?.user.role
  const onCatalogue = pathname === '/movies'
  const comingSoon = onCatalogue && new URLSearchParams(search).get('status') === 'coming-soon'

  const link = (active: boolean) =>
    `py-2 ${active ? 'text-screen underline decoration-lamp decoration-2 underline-offset-8' : 'text-dust hover:text-screen'}`

  return (
    <header className={`z-30 border-b border-aisle bg-linear-to-b from-house from-60% to-house/90 ${sticky ? 'relative sm:sticky sm:top-0' : 'relative'}`}>
      {season && <Garland />}
      <nav
        aria-label="Điều hướng chính"
        className={`relative mx-auto flex h-(--header-h) max-w-[90rem] items-center gap-x-3 whitespace-nowrap px-3 sm:gap-x-5 sm:px-6 ${season ? 'pt-10 sm:pt-11' : ''}`}
      >
        <button
          type="button"
          id="header-menu"
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-controls="site-menu"
          onClick={() => setMenuOpen(true)}
          className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 font-semibold hover:text-lamp"
        >
          <Icon name="menu" className="size-6" />
          <span className="sr-only sm:not-sr-only">Menu</span>
        </button>
        <Link to="/" className="display-wide inline-flex shrink-0 items-center py-2.5 text-step-0 font-extrabold tracking-tight sm:text-step-1">
          <Logo markClassName="h-6 sm:h-7 max-[22.5rem]:hidden" />
        </Link>
        <Link
          id="header-now-showing"
          to="/movies"
          aria-current={onCatalogue && !comingSoon ? 'page' : undefined}
          className={`ml-2 hidden md:inline ${link(onCatalogue && !comingSoon)}`}
        >
          Đang chiếu
        </Link>
        <Link
          id="header-coming-soon"
          to="/movies?status=coming-soon"
          aria-current={comingSoon ? 'page' : undefined}
          className={`hidden md:inline ${link(comingSoon)}`}
        >
          Sắp chiếu
        </Link>
        <Link
          id="header-offers"
          to="/offers"
          aria-current={pathname === '/offers' ? 'page' : undefined}
          className={`hidden xl:inline ${link(pathname === '/offers')}`}
        >
          Ưu đãi
        </Link>

        <div className="ml-auto flex min-w-0 items-center gap-x-3 sm:gap-x-5">
          {!onCatalogue && <HeaderSearch wide={Boolean(session)} />}
          {role !== 'STAFF' && role !== 'ADMIN' && (
            <Link
              id="header-book"
              to="/movies"
              className={`sweep hidden h-10.5 items-center gap-2 rounded-control bg-lamp px-4 font-semibold text-house ${session ? 'xl:inline-flex' : 'sm:inline-flex'}`}
            >
              <Icon name="ticket" />
              Đặt vé
            </Link>
          )}
          {role === 'ADMIN' && (
            <Link id="header-admin" to="/admin" className={link(false)}>
              Quản trị
            </Link>
          )}
          {role === 'STAFF' && (
            <Link id="header-staff" to="/staff/check-in" className={link(false)}>
              Soát vé
            </Link>
          )}
          {role === 'CUSTOMER' && (
            <Link
              id="header-bookings"
              to="/bookings"
              aria-current={pathname === '/bookings' ? 'page' : undefined}
              className={`max-sm:hidden ${link(pathname === '/bookings')}`}
            >
              Vé của tôi
            </Link>
          )}
          {status === 'authenticated' && session && role === 'CUSTOMER' && (
            <NotificationBell key={session.user.id} revision={unreadRevision} />
          )}
          {session && role === 'CUSTOMER' && (
            <>
              {/* Wide screens: the name opens the account page (UC06). Narrower ones have no
                  room for the name and "Đăng xuất": "Tài khoản" opens the page, which signs out. */}
              <Link
                id="header-profile-desktop"
                to="/profile"
                title={`Tài khoản: ${session.user.displayName}`}
                aria-current={pathname === '/profile' ? 'page' : undefined}
                className={`hidden max-w-32 truncate lg:inline min-[90rem]:max-w-44 ${link(pathname === '/profile')}`}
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
                <Icon name="user" className="size-5 sm:hidden" />
                <span className="hidden sm:inline">Tài khoản</span>
              </Link>
            </>
          )}
          {session && role !== 'CUSTOMER' && (
            <span title={session.user.displayName} className="hidden max-w-44 truncate text-dust lg:inline">
              {session.user.displayName}
            </span>
          )}
          {session ? (
            <button
              id="header-logout"
              type="button"
              onClick={() => void signOut()}
              className={`text-dust hover:text-screen ${role === 'CUSTOMER' ? 'hidden lg:inline' : 'max-sm:hidden'}`}
            >
              Đăng xuất
            </button>
          ) : (
            <Link id="header-login" to="/login" aria-current={pathname === '/login' ? 'page' : undefined} className={link(pathname === '/login')}>
              Đăng nhập
            </Link>
          )}
        </div>
      </nav>
      <SideMenu open={menuOpen} onClose={() => setMenuOpen(false)} />
    </header>
  )
}

/** Sends the text to the catalogue (?q=…), which runs the search (UC01). */
function HeaderSearch({ wide }: { wide: boolean }) {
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
    // A signed-in header holds more, so its search field needs a wider screen.
    <form role="search" onSubmit={onSubmit} className={`hidden min-w-0 ${wide ? 'min-[84rem]:block' : 'lg:block'}`}>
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
        className="h-10.5 w-40 rounded-control border border-seat-line bg-wall px-3 text-screen placeholder:text-dust min-[90rem]:w-48"
      />
    </form>
  )
}
