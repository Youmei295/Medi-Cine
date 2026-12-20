import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link, NavLink, Outlet, useBlocker, useLocation, useNavigate } from 'react-router'
import { Garland } from '../components/layout/Garland'
import { MusicButton } from '../components/season/MusicButton'
import { SkyBackdrop } from '../components/layout/SkyBackdrop'
import { Button, ConfirmDialog, Icon, Logo, LogoMark, type IconName } from '../components/ui'
import { useRouteAnnouncer } from '../hooks/useRouteAnnouncer'
import { isChristmasSeason } from '../lib/season'
import { useSession } from '../lib/session'

const groups: { heading: string; items: { to: string; label: string; icon: IconName }[] }[] = [
  { heading: '', items: [{ to: '/admin', label: 'Tổng quan', icon: 'overview' }] },
  {
    heading: 'Quản lý rạp',
    items: [
      { to: '/admin/movies', label: 'Phim', icon: 'film' },
      { to: '/admin/rooms', label: 'Phòng chiếu và ghế', icon: 'room' },
      { to: '/admin/showtimes', label: 'Lịch chiếu', icon: 'calendar' },
    ],
  },
  {
    heading: 'Kinh doanh',
    items: [
      { to: '/admin/pricing', label: 'Giá vé', icon: 'price' },
      { to: '/admin/promotions', label: 'Khuyến mãi', icon: 'promotion' },
      { to: '/admin/reports', label: 'Báo cáo', icon: 'report' },
    ],
  },
  { heading: 'Tác nghiệp', items: [{ to: '/staff/check-in', label: 'Soát vé', icon: 'scan' }] },
]

const desktop = window.matchMedia('(min-width: 64rem) and (any-hover: hover)')
function subscribe(listener: () => void) {
  desktop.addEventListener('change', listener)
  return () => desktop.removeEventListener('change', listener)
}

const preference = 'medi-cine.admin.sidebar-pinned'
const iconButton = 'grid size-10 shrink-0 place-items-center rounded-control text-dust hover:bg-raised hover:text-screen'

function Account({ compact, staff = false }: { compact: boolean; staff?: boolean }) {
  const { session, signOut } = useSession()
  const navigate = useNavigate()
  const [signingOut, setSigningOut] = useState(false)
  const name = session?.user.displayName.trim() || (staff ? 'Nhân viên' : 'Quản trị viên')
  const role = staff ? 'Nhân viên soát vé' : 'Quản trị viên'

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
    <div className={staff ? '' : 'shrink-0 mx-2 border-t border-seat-line/20 py-2'}>
      <button popoverTarget="workspace-account" aria-label={`Tài khoản của ${name}`} title={compact ? name : undefined}
        className={`flex h-14 w-full items-center gap-2.5 rounded-panel px-2 text-left hover:bg-raised ${compact ? 'justify-center' : ''}`}>
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-aisle font-bold text-screen">
          {name.split(/\s+/).at(-1)?.[0].toUpperCase()}
        </span>
        {!compact && <>
          <span className="rail-label min-w-0 flex-1 whitespace-nowrap">
            <span className="block max-w-44 truncate font-semibold">{name}</span>
            <span className="block text-caption text-dust">{role}</span>
          </span>
          <Icon name="more" className="rail-label size-5 text-dust" />
        </>}
      </button>
      <div popover="auto" id="workspace-account"
        className={`fixed inset-auto m-0 w-60 max-w-[90vw] rounded-panel border border-aisle bg-wall p-2 text-screen shadow-float ${staff ? 'right-3 top-16' : 'bottom-20 left-3'}`}>
        <div className="mb-2 border-b border-aisle px-3 py-2">
          <p className="break-words font-semibold">{name}</p>
          <p className="text-caption text-dust">{role}</p>
        </div>
        <Link to="/" className="mb-1 flex min-h-11 items-center gap-3 rounded-control px-3 hover:bg-raised">
          <Icon name="home" />Trang khách hàng
        </Link>
        <Button variant="secondary" className="w-full" size="sm" id="workspace-logout"
          busy={signingOut} busyLabel="Đang đăng xuất…" onClick={() => void handleSignOut()}>
          Đăng xuất
        </Button>
      </div>
    </div>
  )
}

function Navigation({ pinned, onToggle, onClose }: { pinned?: boolean; onToggle?: () => void; onClose?: () => void }) {
  const toggleLabel = onClose ? 'Đóng điều hướng' : pinned ? 'Bỏ ghim thanh bên' : 'Ghim thanh bên'
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-16 items-center justify-between overflow-clip mx-3 border-b border-seat-line/20">
        <Link to="/admin" aria-label="MEDI-CINE" onClick={onClose} className="display-wide flex shrink-0 items-center gap-2 pl-1 font-extrabold">
          <LogoMark christmas={isChristmasSeason()} className="h-[1.15rem] [--logo-back:var(--color-wall)]" /><span className="rail-label">MEDI-CINE</span>
        </Link>
        <button aria-label={toggleLabel} title={toggleLabel} onClick={onClose ?? onToggle}
          className={`rail-label ${iconButton} ${pinned ? 'bg-lamp/10 text-lamp' : ''}`}>
          <Icon name={onClose ? 'close' : 'pin'} className={pinned ? 'size-5' : 'size-5 rotate-45'} />
        </button>
      </div>
      <nav aria-label="Điều hướng nội bộ" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 py-4 [@media(max-height:690px)]:py-2">
        {groups.map(({ heading, items }) => (
          <div key={heading} className={heading ? 'mt-5 [@media(max-height:690px)]:mt-2' : ''}>
            {heading && <h2 className="rail-label mb-1 whitespace-nowrap px-3 text-caption font-semibold tracking-wide text-dust">{heading}</h2>}
            <ul className="space-y-1">
              {items.map(({ to, icon, label }) => (
                <li key={to}>
                  <NavLink to={to} end={to === '/admin'} aria-label={label} onClick={onClose}
                    className={({ isActive }) => `group flex min-h-11 items-center gap-3 rounded-panel transition-colors px-3.5 ${isActive
                      ? 'bg-lamp/10 font-semibold text-lamp'
                      : 'text-screen hover:bg-raised'}`}>
                    <Icon name={icon} className="size-5 text-dust group-hover:text-screen group-aria-[current=page]:text-lamp" />
                    <span className="rail-label whitespace-nowrap">{label}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      {onToggle && <MusicButton className="mb-1 ml-3.5" />}
      <Account compact={false} />
    </div>
  )
}

function hasUnsavedChanges() {
  return !!document.querySelector('dialog[open][data-unsaved]')
}

export default function AdminLayout() {
  const blocker = useBlocker(hasUnsavedChanges)
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!hasUnsavedChanges()) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [])

  const { session } = useSession()
  const { pathname } = useLocation()
  const { mainRef, announcement } = useRouteAnnouncer(pathname)
  const staff = session?.user.role !== 'ADMIN'
  const season = isChristmasSeason()
  const wide = useSyncExternalStore(subscribe, () => desktop.matches)
  const drawer = useRef<HTMLDialogElement>(null)
  const [pinned, setPinned] = useState(() => {
    try { return localStorage.getItem(preference) === 'true' } catch { return false }
  })

  function toggle() {
    setPinned(!pinned)
    try { localStorage.setItem(preference, String(!pinned)) } catch { /* Storage is optional. */ }
  }

  useEffect(() => { drawer.current?.close() }, [pathname])

  return (
    <div className={`relative min-h-screen text-screen ${staff || !wide ? '' : 'admin-shell'}`} data-pinned={pinned}>
      <SkyBackdrop snow={0.35} />
      {blocker.state === 'blocked' && (
        <ConfirmDialog open title="Bỏ thay đổi chưa lưu?"
          description="Các thay đổi sẽ bị mất nếu bạn rời trang."
          cancelLabel="Ở lại" confirmLabel="Bỏ thay đổi" confirmVariant="danger"
          onCancel={blocker.reset} onConfirm={blocker.proceed} />
      )}
      <a href="#admin-main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-lamp focus:px-4 focus:py-2 focus:text-house">
        Bỏ qua điều hướng
      </a>
      {season && !staff && wide && <Garland />}
      {!staff && wide ? (
        <aside className="admin-rail sticky z-20 overflow-clip bg-wall">
          <Navigation pinned={pinned} onToggle={toggle} />
        </aside>
      ) : (
        <header className={`relative flex min-h-16 items-center gap-2 border-b border-aisle bg-wall px-3 sm:px-6 ${season ? (staff ? 'pb-1 pt-10' : 'pb-1 pt-13') : ''}`}>
          {season && <Garland />}
          {!staff && <button className={iconButton} aria-label="Mở điều hướng" aria-haspopup="dialog" onClick={() => drawer.current?.showModal()}>
            <Icon name="menu" />
          </button>}
          <Link to={staff ? '/staff/check-in' : '/admin'} className="display-wide inline-flex items-center gap-2 font-extrabold">
            <Logo markClassName="h-6 [--logo-back:var(--color-wall)]" />
          </Link>
          <div className="ml-auto flex items-center gap-1">
            <MusicButton />
            {staff && <Account staff compact={!wide} />}
          </div>
          {!staff && (
            <dialog ref={drawer} aria-label="Điều hướng quản trị"
              onClick={event => { if (event.target === event.currentTarget) drawer.current?.close() }}
              className="fixed inset-y-0 left-0 open:[body:has(&)]:overflow-hidden m-0 h-dvh max-h-none w-72 max-w-[90vw] bg-wall p-0 text-screen shadow-float backdrop:bg-black/60 motion-safe:open:transition-transform motion-safe:starting:open:-translate-x-full">
              <Navigation onClose={() => drawer.current?.close()} />
            </dialog>
          )}
        </header>
      )}
      <div className={`min-w-0 ${season && !staff && wide ? 'pt-8' : ''}`}>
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
