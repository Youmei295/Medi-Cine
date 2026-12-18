import { Suspense, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { Button, Icon, Logo, type IconName } from '../components/ui'
import { Garland } from '../components/layout/Garland'
import { SkyBackdrop } from '../components/layout/SkyBackdrop'
import { isChristmasSeason } from '../lib/season'
import { useRouteAnnouncer } from '../hooks/useRouteAnnouncer'
import { useSession } from '../lib/session'
import type { Role } from '../types/api'

interface NavItem {
  to: string
  label: string
  icon: IconName
  end?: boolean
}

interface NavGroup {
  heading: string
  /** Roles that see the group. Hiding is a courtesy; the server checks every call (ADR-01). */
  roles: Role[]
  items: NavItem[]
}

// Sentence case, Vietnamese only (DESIGN.md named rules, decision D10).
const NAV_GROUPS: NavGroup[] = [
  {
    heading: 'Tác nghiệp tại rạp',
    roles: ['STAFF', 'ADMIN'],
    items: [{ to: '/staff/check-in', label: 'Soát vé', icon: 'scan' }],
  },
  {
    heading: 'Quản trị hệ thống',
    roles: ['ADMIN'],
    items: [
      { to: '/admin', label: 'Tổng quan', icon: 'overview', end: true },
      { to: '/admin/movies', label: 'Phim', icon: 'film' },
      { to: '/admin/rooms', label: 'Phòng chiếu và ghế', icon: 'room' },
      { to: '/admin/showtimes', label: 'Lịch chiếu', icon: 'calendar' },
      { to: '/admin/pricing', label: 'Giá vé', icon: 'price' },
      { to: '/admin/promotions', label: 'Khuyến mãi', icon: 'promotion' },
      { to: '/admin/reports', label: 'Báo cáo', icon: 'report' },
    ],
  },
]

const ROLE_LABEL: Record<Role, string> = {
  ADMIN: 'Quản trị viên',
  STAFF: 'Nhân viên soát vé',
  CUSTOMER: 'Khách hàng',
}

/**
 * Shared shell for the Staff and Admin screens (SAD §4.2, FE-03): sidebar for
 * switching between sections, header with the signed-in user and logout.
 *
 * Only mounted by RequireRole after `getSession` confirmed the role, so it can
 * read the session without a loading state. Layout uses plain CSS grid and
 * flexbox, no experimental features, so it renders the same in current Chrome,
 * Edge and Firefox. `wall` surfaces (sidebar, header) frame a `house` content
 * area, so pages can place their own panels on it without a panel holding a panel.
 */
export default function AdminLayout() {
  const { session, signOut } = useSession()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { mainRef, announcement } = useRouteAnnouncer(pathname)
  const role: Role = session?.user.role ?? 'STAFF'
  const staffOnly = role === 'STAFF'
  const groups = NAV_GROUPS.filter((group) => group.roles.includes(role))
  const season = isChristmasSeason()
  const area = pathname.startsWith('/admin') ? 'Quản trị hệ thống' : 'Tác nghiệp tại rạp'

  const [signingOut, setSigningOut] = useState(false)

  async function handleSignOut() {
    setSigningOut(true)
    try {
      await signOut()
      navigate('/login', { replace: true })
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <div className={`min-h-screen text-screen ${staffOnly ? '' : 'lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]'}`}>
      <SkyBackdrop snow={0.35} />
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-lamp focus:px-4 focus:py-2 focus:text-house"
      >
        Bỏ qua điều hướng
      </a>

      {!staffOnly && <aside className={`relative border-b border-aisle bg-wall lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto lg:border-b-0 lg:border-r ${season ? 'pt-10' : ''}`}>
        {season && <Garland />}
        <div className="flex items-center gap-3 px-4 pt-3 lg:flex-col lg:items-start lg:gap-2 lg:px-5 lg:pb-2 lg:pt-6">
          <Link to={role === 'ADMIN' ? '/admin' : '/staff/check-in'} className="display-wide inline-flex items-center py-2 text-step-1 font-extrabold tracking-tight">
            <Logo markClassName="h-6 [--logo-back:var(--color-wall)]" />
          </Link>
          <span className="rounded-control border border-seat-line px-2.5 py-0.5 text-caption text-screen">{ROLE_LABEL[role]}</span>
        </div>

        <nav aria-label="Điều hướng nội bộ" className="flex gap-x-6 overflow-x-auto px-2 pb-1 pt-2 lg:block lg:overflow-visible lg:px-3 lg:pb-6">
          {groups.map((group) => (
            <section key={group.heading} aria-label={group.heading} className="flex shrink-0 items-center gap-1 lg:mt-5 lg:block">
              <h2 className="sr-only lg:not-sr-only lg:px-2 lg:pb-1 lg:text-caption lg:text-dust">{group.heading}</h2>
              <ul className="flex gap-1 lg:block">
                {group.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) =>
                        `flex items-center gap-3 whitespace-nowrap rounded-control px-3 py-2.5 transition-colors duration-150 ${
                          isActive
                            ? 'bg-raised font-semibold text-screen'
                            : 'text-dust hover:bg-raised/60 hover:text-screen'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon name={item.icon} className={`size-[1.125rem] ${isActive ? 'text-lamp' : ''}`} />
                          <span className={isActive ? 'underline decoration-lamp decoration-2 underline-offset-8' : ''}>{item.label}</span>
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </aside>}

      <div className="flex min-w-0 flex-col">
        <header className={`relative border-b border-aisle bg-wall ${season ? (staffOnly ? 'pt-10' : 'lg:pt-10') : ''}`}>
          {/* One garland across the top: on wide screens the header continues the sidebar's (15rem). */}
          {season && <div className={staffOnly ? '' : 'max-lg:hidden'}><Garland offset={staffOnly ? 0 : 240} /></div>}
          <div className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
            {staffOnly ? (
              <Link to="/" className="display-wide text-step-1 font-extrabold tracking-tight"><Logo markClassName="h-6 [--logo-back:var(--color-wall)]" /></Link>
            ) : <p className="text-dust">{area}</p>}
            {staffOnly && <span className="hidden text-caption text-dust sm:inline">{ROLE_LABEL[role]}</span>}
            <span className="ml-auto" />
            <Link to="/" className="hidden text-dust underline decoration-seat-line underline-offset-4 hover:text-screen sm:inline">
              Trang khách hàng
            </Link>
            {session && (
              <span className="hidden max-w-56 truncate text-dust md:inline" title={session.user.displayName}>
                {session.user.displayName}
              </span>
            )}
            <Button
              variant="secondary"
              size="sm"
              id="workspace-logout"
              busy={signingOut}
              busyLabel="Đang đăng xuất…"
              onClick={() => void handleSignOut()}
            >
              Đăng xuất
            </Button>
          </div>
        </header>

        {/* tabIndex -1: focus lands here after a page change; no ring on the whole area. */}
        <main id="admin-main" ref={mainRef} tabIndex={-1} className={`relative isolate min-w-0 flex-1 px-4 focus:outline-none sm:px-6 ${pathname.startsWith('/staff') ? 'mx-auto w-full max-w-[90rem] py-4' : 'py-6 lg:py-8'}`}>
          <Suspense fallback={<div aria-busy="true" aria-label="Đang tải trang" className="min-h-[50vh]" />}>
            <Outlet />
          </Suspense>
        </main>
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>
      </div>
    </div>
  )
}
