import { useEffect, useEffectEvent, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'

// Consume a dashboard shortcut once, after the form's reference data is ready.
export function useCreateShortcut(ready: boolean, open: () => void) {
  const location = useLocation()
  const navigate = useNavigate()
  const consumed = useRef<string | null>(null)
  const showDialog = useEffectEvent(open)

  useEffect(() => {
    if (!ready || !location.state?.openCreate || consumed.current === location.key) return
    consumed.current = location.key
    void navigate(location.pathname, { replace: true, state: null })
    showDialog()
  }, [location, navigate, ready])
}
