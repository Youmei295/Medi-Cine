import { Suspense } from 'react'
import { Link, NavLink, Outlet, useNavigate } from 'react-router'
import { Button } from '../components/ui'
import { useSession } from '../lib/session'
import type { Role } from '../types/api'

interface NavItem {
  to: string
  label: string
  roles: Role[]
  end?: boolean
}

const NAV_ITEMS: NavItem[] = [
  { to: '/staff/check-in', label: 'Soát vé (Check-in)', roles: ['STAFF', 'ADMIN'] },
  { to: '/admin', label: 'Tổng quan', roles: ['ADMIN'], end: true },
  { to: '/admin/movies', label: 'Phim', roles: ['ADMIN'] },
  { to: '/admin/rooms', label: 'Phòng chiếu & ghế', roles: ['ADMIN'] },
  { to: '/admin/showtimes', label: 'Lịch chiếu', roles: ['ADMIN'] },
  { to: '/admin/pricing', label: 'Giá vé', roles: ['ADMIN'] },
  { to: '/admin/promotions', label: 'Khuyến mãi', roles: ['ADMIN'] },
  { to: '/admin/reports', label: 'Báo cáo', roles: ['ADMIN'] },
]

const ROLE_LABEL: Record<Role, string> = {
  ADMIN: 'Quản trị viên',
  STAFF: 'Nhân viên soát vé',
  CUSTOMER: 'Khách hàng',
}

/**
 * Shared shell for Staff & Admin screens (SAD §4.2), using the exact "Phòng chiếu" tokens
 * so customer, staff and admin screens feel like one cohesive product.
 */
export default function AdminLayout() {
  const { session, signOut } = useSession()
  const navigate = useNavigate()
  const role: Role = session?.user.role ?? 'STAFF'
  const visibleItems = NAV_ITEMS.filter((item) => item.roles.includes(role))

  async function handleSignOut() {
    await signOut()
    navigate('/login', { replace: true })
  }

  return (
    <div className="min-h-screen bg-house text-screen">
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-lamp focus:px-4 focus:py-2 focus:text-house"
      >
        Bỏ qua điều hướng
      </a>

      <header className="border-b border-aisle bg-wall">
        <div className="mx-auto flex h-16 max-w-content items-center gap-4 px-4 sm:px-6">
          <Link to={role === 'ADMIN' ? '/admin' : '/staff/check-in'} className="display-wide py-2 text-step-0 font-extrabold sm:text-step-1">
            MEDI-CINE
          </Link>
          <span className="rounded-control border border-seat-line px-2.5 py-0.5 text-caption text-dust">
            {ROLE_LABEL[role]}
          </span>
          <span className="ml-auto" />
          <Link to="/" className="hidden text-caption text-dust underline decoration-seat-line underline-offset-4 hover:text-screen sm:inline">
            Trang khách hàng
          </Link>
          {session && (
            <span className="hidden max-w-44 truncate text-caption text-dust md:inline" title={session.user.displayName}>
              {session.user.displayName}
            </span>
          )}
          <Button variant="secondary" size="sm" onClick={handleSignOut}>
            Đăng xuất
          </Button>
        </div>
      </header>

      <div className="mx-auto grid max-w-content gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:py-8">
        <aside aria-label="Điều hướng quản trị">
          <nav className="flex gap-2 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible lg:pb-0">
            {visibleItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `whitespace-nowrap rounded-control border px-3.5 py-2.5 font-semibold transition-colors duration-150 ${
                    isActive
                      ? 'border-lamp bg-wall text-screen'
                      : 'border-transparent text-dust hover:border-aisle hover:bg-wall/60 hover:text-screen'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
        </aside>

        <main id="admin-main" tabIndex={-1} className="min-w-0 focus:outline-none">
          <Suspense fallback={<div aria-busy="true" aria-label="Đang tải trang" className="min-h-[50vh] rounded-panel bg-wall" />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  )
}
