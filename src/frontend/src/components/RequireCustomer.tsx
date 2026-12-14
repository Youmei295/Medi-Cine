import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { defaultRouteForRole } from '../lib/roles'
import { useSession } from '../lib/session'
import { Button, ErrorState, LinkButton, LoadingSkeleton } from './ui'

/**
 * Gate for customer-only pages (UC11, UC06 profile). The backend still decides
 * every read (role check and ownership): this only picks the right screen.
 * - session being checked → skeleton
 * - session check failed → retry
 * - signed out → /login, then back here (UCS 11.2.2.4)
 * - STAFF / ADMIN → explain and link to their own workspace
 */
export function RequireCustomer({
  children, what, headingLevel = 2,
}: { children: ReactNode; what: string; headingLevel?: 1 | 2 }) {
  const { session, status, retrySession, signOut } = useSession()
  const { pathname, search } = useLocation()

  if (status === 'checking') return <LoadingSkeleton rows={3} label="Đang kiểm tra phiên đăng nhập" />
  if (status === 'error')
    return (
      <ErrorState
        headingLevel={headingLevel}
        title="Không kiểm tra được phiên đăng nhập"
        description="Máy chủ chưa phản hồi nên chưa thể xác nhận tài khoản của bạn. Kiểm tra kết nối rồi thử lại."
        onRetry={() => void retrySession()}
      />
    )
  if (!session) return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  if (session.user.role !== 'CUSTOMER')
    return (
      <ErrorState
        headingLevel={headingLevel}
        title={`Tài khoản này không xem được ${what}`}
        description={`Chỉ tài khoản khách hàng mới có ${what}.`}
        secondaryAction={
          <>
            <LinkButton to={defaultRouteForRole(session.user.role)}>Về trang làm việc</LinkButton>
            <Button variant="ghost" onClick={() => void signOut()}>
              Đăng xuất
            </Button>
          </>
        }
      />
    )
  return <>{children}</>
}
