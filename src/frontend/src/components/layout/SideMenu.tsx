import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { Icon, Logo } from '../ui'
import { useSession } from '../../lib/session'
import { SITE_LINKS, type SiteLink } from './navLinks'

/**
 * Main menu, sliding in from the left over a nebula (D37). A native modal
 * `<dialog>`: the browser traps focus, closes it on Esc and gives focus back to
 * the menu button. Items the signed-in role cannot use are not listed.
 */
export function SideMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const { session, signOut } = useSession()
  const role = session?.user.role

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  const main: SiteLink[] = [...SITE_LINKS]
  if (!role || role === 'CUSTOMER') main.push({ to: '/bookings', label: 'Vé của tôi' })
  if (role === 'STAFF' || role === 'ADMIN') main.push({ to: '/staff/check-in', label: 'Soát vé' })
  if (role === 'ADMIN') main.push({ to: '/admin', label: 'Quản trị' })

  return (
    <dialog
      ref={ref}
      id="site-menu"
      aria-label="Menu chính"
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself, never on its content.
        if (event.target === event.currentTarget) onClose()
      }}
      className="side-menu isolate m-0 h-dvh max-h-none w-[min(27.5rem,90vw)] max-w-none overflow-hidden border-r border-sky/20 bg-house p-0 text-screen"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-[url(/art/nebula.webp)] bg-cover bg-[40%_0]">
        <div className="size-full bg-linear-to-b from-house/55 via-house/75 to-house/90" />
      </div>
      <div className="flex h-full flex-col overflow-y-auto px-4 pb-6 sm:px-6">
        <div className="flex h-24 shrink-0 items-center justify-between px-2">
          <Link to="/" onClick={onClose} className="menu-row display-wide inline-flex py-3 text-step-1 font-extrabold tracking-tight">
            <Logo />
          </Link>
          <button
            type="button"
            id="site-menu-close"
            aria-label="Đóng menu"
            onClick={onClose}
            className="grid size-11 place-items-center rounded-full transition-[background-color,rotate] duration-200 ease-(--ease-enter) hover:bg-screen/10 motion-safe:hover:rotate-90"
          >
            <Icon name="close" className="size-6" />
          </button>
        </div>
        <div aria-hidden="true" className="menu-rule mx-2 mb-5 h-px shrink-0 bg-linear-to-r from-sky/70 to-transparent" />

        <nav aria-label="Các mục chính">
          {/* Numbered like the reel list of a programme: the order is the order of the site. */}
          <ol>
            {main.map((item, i) => (
              <li key={item.to} className="menu-row" style={{ animationDelay: `${90 + i * 45}ms` }}>
                <Link
                  to={item.to}
                  onClick={onClose}
                  className="group relative grid min-h-16 grid-cols-[2.25rem_1fr_auto] items-center rounded-panel px-4 text-screen/75 transition-colors duration-200 hover:bg-screen/10 hover:text-screen focus-visible:bg-screen/10 focus-visible:text-screen"
                >
                  <span aria-hidden="true" className="tabular text-caption font-semibold text-dust transition-colors group-hover:text-lamp group-focus-visible:text-lamp">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="display-wide text-step-2 font-bold transition-transform duration-300 ease-(--ease-enter) motion-safe:group-hover:translate-x-1">
                    {item.label}
                  </span>
                  <Icon name="arrow" className="size-5 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100" />
                  <span aria-hidden="true" className="absolute inset-y-4 left-0 w-1 scale-y-0 rounded-full bg-lamp transition-transform duration-200 ease-(--ease-enter) group-hover:scale-y-100 group-focus-visible:scale-y-100" />
                </Link>
              </li>
            ))}
          </ol>
        </nav>

        <div className="menu-row menu-row-up mt-auto border-t border-sky/20 px-2 pt-5" style={{ animationDelay: `${90 + main.length * 45}ms` }}>
          <h2 className="text-caption font-semibold text-dust">{session ? session.user.displayName : 'Tài khoản'}</h2>
          <div className="mt-1 flex flex-wrap gap-x-6">
            {!session && <MenuLink to="/login" onClick={onClose}>Đăng nhập hoặc đăng ký</MenuLink>}
            {role === 'CUSTOMER' && <MenuLink to="/profile" onClick={onClose}>Tài khoản</MenuLink>}
            {role === 'CUSTOMER' && <MenuLink to="/notifications" onClick={onClose}>Thông báo</MenuLink>}
            {session && (
              <button
                type="button"
                id="site-menu-logout"
                onClick={() => {
                  onClose()
                  void signOut()
                }}
                className="inline-flex min-h-11 items-center text-screen/85 underline-offset-4 hover:text-screen hover:underline"
              >
                Đăng xuất
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  )
}

function MenuLink({ to, onClick, children }: { to: string; onClick: () => void; children: string }) {
  return (
    <Link to={to} onClick={onClick} className="inline-flex min-h-11 items-center text-screen/85 underline-offset-4 hover:text-screen hover:underline">
      {children}
    </Link>
  )
}
