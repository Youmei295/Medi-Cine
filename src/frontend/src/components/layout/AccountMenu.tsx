import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { Icon, type IconName } from '../ui'
import { SantaHat } from '../ui/Logo'
import { isChristmasSeason } from '../../lib/season'
import { useSession } from '../../lib/session'

const ITEM = 'flex min-h-11 w-full items-center gap-3 rounded-control px-3 text-left hover:bg-screen/10'

/**
 * The signed-in account in the header: a person button that opens the name, the
 * personal pages (UC06, UC11) and "Đăng xuất". A plain disclosure with links, so
 * Tab walks through it; Esc, a click outside or leaving with Tab closes it.
 */
export function AccountMenu() {
  const { session, signOut } = useSession()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus()
    }
    // Only the visitor's own Tab counts: a page that has just loaded also moves focus, to its title.
    const tabbed = (event: KeyboardEvent) => {
      if (event.key === 'Tab') outside(event)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    document.addEventListener('keyup', tabbed)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('keyup', tabbed)
    }
  }, [open])

  if (!session) return null
  const { displayName, role } = session.user
  const customer = role === 'CUSTOMER'
  const here = customer && (pathname === '/profile' || pathname.startsWith('/bookings'))

  const item = (id: string, to: string, icon: IconName, label: string) => (
    <li>
      <Link id={id} to={to} aria-current={pathname === to ? 'page' : undefined} onClick={() => setOpen(false)} className={`group ${ITEM} aria-[current=page]:font-semibold`}>
        <Icon name={icon} className="size-5 text-dust group-hover:text-lamp group-aria-[current=page]:text-lamp" />
        {label}
      </Link>
    </li>
  )

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        id="header-account"
        aria-label={`Tài khoản của ${displayName}`}
        title="Tài khoản"
        aria-expanded={open}
        aria-controls="account-menu"
        onClick={() => setOpen(!open)}
        className="group grid size-11 shrink-0 place-items-center rounded-full"
      >
        <span className={`grid size-9 place-items-center rounded-full bg-pine text-screen ring-1 transition-shadow duration-200 group-hover:ring-lamp ${open || here ? 'ring-lamp' : 'ring-seat-line'}`}>
          <PersonIcon />
        </span>
      </button>
      {open && (
        <div
          id="account-menu"
          className="absolute right-0 top-full z-10 mt-1 w-64 origin-top-right overflow-hidden rounded-panel border border-sky/20 bg-wall text-screen shadow-float transition-[opacity,scale] duration-150 ease-(--ease-enter) motion-safe:starting:scale-95 motion-safe:starting:opacity-0"
        >
          <div className="bg-[url(/art/nebula.webp)] bg-cover bg-[40%_12%]">
            <div className="bg-linear-to-b from-house/45 to-house/80 px-5 pb-3 pt-4">
              <p className="truncate font-semibold" title={displayName}>{displayName}</p>
              <p className="text-caption text-dust">{customer ? 'Khách hàng' : role === 'ADMIN' ? 'Quản trị viên' : 'Nhân viên soát vé'}</p>
            </div>
          </div>
          {customer && (
            <ul className="px-2 pt-2">
              {item('header-profile', '/profile', 'user', 'Thông tin cá nhân')}
              {item('header-bookings', '/bookings', 'ticket', 'Vé của tôi')}
            </ul>
          )}
          <div className={`p-2 ${customer ? 'mt-2 border-t border-aisle' : ''}`}>
            <button
              type="button"
              id="header-logout"
              onClick={() => {
                setOpen(false)
                void signOut()
              }}
              className={`${ITEM} text-dust hover:text-screen`}
            >
              <Icon name="logout" />
              Đăng xuất
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** A filled person, so it still reads at this size; in the Christmas season it wears the logo's hat. */
function PersonIcon() {
  const season = isChristmasSeason()
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-7 overflow-visible" fill="currentColor">
      <circle cx="12" cy={season ? 10.2 : 8.4} r="3.9" />
      <path d={season ? 'M4.8 21.4a7.2 5.9 0 0 1 14.4 0z' : 'M4.8 20.4a7.2 6.4 0 0 1 14.4 0z'} />
      {season && (
        <g transform="translate(11.6 7.2) rotate(-12) scale(.0205)">
          <SantaHat />
        </g>
      )}
    </svg>
  )
}
