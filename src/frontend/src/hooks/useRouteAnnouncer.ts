import { useEffect, useRef, useState } from 'react'
import { lastTitledPath } from '../lib/pageTitle'

/**
 * A client-side page change is silent for screen readers. After each change of
 * path (not on first load, not on ?query changes such as catalogue filters),
 * wait until the new page has set its tab title (pages load lazily, so this can
 * take a moment; give up after 2 s), then move focus to <main> so reading starts
 * at the new page and announce that title. The previous path is kept in a ref,
 * so StrictMode's second effect run on mount is not taken for a navigation.
 * Shared by the customer layout (RootLayout) and the Staff/Admin layout.
 */
export function useRouteAnnouncer(pathname: string) {
  const mainRef = useRef<HTMLElement>(null)
  const previous = useRef(pathname)
  const [announcement, setAnnouncement] = useState('')

  useEffect(() => {
    if (previous.current === pathname) return
    previous.current = pathname
    let waited = 0
    const timer = setInterval(() => {
      waited += 50
      if (lastTitledPath() !== pathname && waited < 2000) return
      clearInterval(timer)
      mainRef.current?.focus({ preventScroll: true })
      setAnnouncement(document.title)
    }, 50)
    return () => clearInterval(timer)
  }, [pathname])

  return { mainRef, announcement }
}
