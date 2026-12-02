import { Navigate, Outlet, useLocation } from 'react-router'
import { LinkButton, Panel } from '../components/ui'
import { defaultRouteForRole } from '../lib/roles'
import { useSession } from '../lib/session'
import { usePageTitle } from '../lib/pageTitle'
import type { Role } from '../types/api'

/**
 * Route guard by role (SAD §4.2 AdminRouter).
 * Unauthenticated users go to /login; wrong roles see a clear 403 panel without leaking private data.
 * Server-side RBAC remains authoritative on every API call.
 */
export function RequireRole({ allowed }: { allowed: Role[] }) {
  const { session } = useSession()
  const { pathname, search } = useLocation()

  if (!session) {
    return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  }

  if (!allowed.includes(session.user.role)) {
    return <AccessDenied homePath={defaultRouteForRole(session.user.role)} />
  }

  return <Outlet />
}

function AccessDenied({ homePath }: { homePath: string }) {
  usePageTitle('Không có quyền truy cập')
  return (
    <div className="mx-auto max-w-content px-4 py-16 sm:px-6">
      <Panel role="alert" className="max-w-prose border-velvet/70">
        <h1 className="display-wide text-step-3 font-bold text-velvet">Không có quyền truy cập</h1>
        <p className="mt-2.5 text-dust">
          Tài khoản hiện tại không được phép mở khu vực này. Hãy quay về trang phù hợp với vai trò của bạn.
        </p>
        <div className="mt-6">
          <LinkButton to={homePath}>Quay lại trang chính</LinkButton>
        </div>
      </Panel>
    </div>
  )
}
