import { useState, type CSSProperties, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { NotificationBell } from '../notifications/NotificationBell'
import { Icon, Logo } from '../ui'
import { isChristmasSeason } from '../../lib/season'
import { useSession } from '../../lib/session'
import { AccountMenu } from './AccountMenu'
import { Garland } from './Garland'
import { SideMenu } from './SideMenu'

/**
 * Customer header (brief §4, D37): menu and search, the logo in the middle, then snacks,
 * "Đặt vé" and the account menu. The catalogue links are in the side menu only. It stays on
 * screen from 640 px, except while booking, where the seat map needs the height.
 */
export function SiteHeader({ unreadRevision, sticky }: { unreadRevision: number; sticky: boolean }) {
  const { session, status } = useSession()
  const { pathname } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const season = isChristmasSeason()
  const role = session?.user.role
  const onCatalogue = pathname === '/movies'

  const link = (active: boolean) =>
    `py-2 ${active ? 'text-screen underline decoration-lamp decoration-2 underline-offset-8' : 'text-dust hover:text-screen'}`

  return (
    <header className={`z-30 border-b border-aisle bg-linear-to-b from-house from-60% to-house/90 ${sticky ? 'relative sm:sticky sm:top-0' : 'relative'}`}>
      {season && <Garland />}
      <nav
        aria-label="Điều hướng chính"
        className={`relative mx-auto grid h-(--header-h) max-w-[90rem] grid-cols-[1fr_auto_1fr] items-center gap-x-3 whitespace-nowrap px-3 sm:gap-x-5 sm:px-6 ${season ? 'pt-10 sm:pt-11' : ''}`}
      >
        <div className="flex min-w-0 items-center gap-x-5">
          <button
            type="button"
            id="header-menu"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            aria-controls="site-menu"
            onClick={() => setMenuOpen(true)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-control font-semibold hover:text-lamp sm:h-10.5 sm:min-h-0 sm:border sm:border-seat-line sm:bg-wall sm:px-4 sm:hover:border-lamp"
          >
            <Icon name="menu" className="size-6" />
            <span className="sr-only sm:not-sr-only">Menu</span>
          </button>
          {!onCatalogue && <HeaderSearch />}
        </div>
        <Link to="/" className="display-wide inline-flex shrink-0 items-center py-2.5 text-step-0 font-extrabold tracking-tight sm:text-step-1">
          <Logo markClassName="h-6 sm:h-7 max-[22.5rem]:hidden" />
        </Link>

        <div className="flex min-w-0 items-center justify-end gap-x-3 sm:gap-x-5">
          {role !== 'STAFF' && role !== 'ADMIN' && <SnacksLink />}
          {role !== 'STAFF' && role !== 'ADMIN' && (
            <Link
              id="header-book"
              to="/movies"
              className="sweep hidden h-10.5 items-center gap-2 rounded-control bg-lamp px-4 font-semibold text-house sm:inline-flex"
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
          {session ? (
            <div className="flex items-center gap-1 sm:gap-2">
              {role === 'CUSTOMER' && status === 'authenticated' && <NotificationBell key={session.user.id} revision={unreadRevision} />}
              <AccountMenu />
            </div>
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

const KERNELS = [
  { x: '-34px', y: '-30px', r: '-80deg' },
  { x: '-12px', y: '-40px', r: '60deg' },
  { x: '12px', y: '-34px', r: '120deg' },
  { x: '33px', y: '-28px', r: '-50deg' },
]

/** To the snack counter's place on Home. Snacks are not sold on the web (D37). */
function SnacksLink() {
  return (
    <Link
      id="header-snacks"
      to="/#bap-nuoc"
      className="group relative isolate hidden h-10.5 items-center gap-2 rounded-control bg-pine px-4 font-semibold transition-colors duration-200 hover:bg-berry hover:text-white xl:inline-flex"
    >
      <span aria-hidden="true" className="popcorn">
        {KERNELS.map(({ x, y, r }, i) => (
          <svg key={x} viewBox="0 0 20 20" style={{ '--x': x, '--y': y, '--r': r, '--i': i } as CSSProperties}>
            <path d="M10 3c3-3 8 0 6 4 4 1 3 7-1 7-1 4-7 4-8 0-5 1-7-5-3-7-2-4 3-7 6-4z" fill={i % 2 ? '#ffe9b0' : '#fff3d0'} />
            <path d="M8 9c1-2 4-2 4 0" stroke="#d99a2b" strokeWidth="1.5" fill="none" />
          </svg>
        ))}
      </span>
      <Icon name="popcorn" />
      Bắp nước
    </Link>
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
    <form role="search" onSubmit={onSubmit} className="hidden min-w-0 lg:block">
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
