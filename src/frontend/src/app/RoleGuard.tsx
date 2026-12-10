import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, Outlet, useLocation } from 'react-router'
import { Button, ErrorState, LinkButton, Panel } from '../components/ui'
import { defaultRouteForRole } from '../lib/roles'
import { useSession } from '../lib/session'
import { usePageTitle } from '../lib/pageTitle'
import type { Role } from '../types/api'

/**
 * Route guard by role (SAD §4.2 AdminRouter, UCS 6.2.2.4, SC-U06-A04).
 *
 * Fail closed: nothing of the Staff/Admin shell or its pages is rendered until
 * `getSession` has confirmed who the caller is and that the role is allowed.
 * - checking: a bare placeholder, no layout, no data;
 * - no session / token revoked or expired (401): redirect to /login;
 * - server unreachable (503, network): explain and offer a retry, never let through;
 * - wrong role: a 403 panel, still without the shell.
 * The backend enforces the role on every call regardless (ADR-01).
 */
export function RequireRole({ allowed }: { allowed: Role[] }) {
  const { session, status, verifySession, retrySession } = useSession()
  const { pathname, search } = useLocation()
  // Flips once the first verification for this visit has finished (skipped by
  // verifySession when a login or check happened moments ago).
  const [checked, setChecked] = useState(false)

  useEffect(() => {
    let active = true
    void verifySession().finally(() => {
      if (active) setChecked(true)
    })
    return () => {
      active = false
    }
  }, [verifySession])

  if (!checked || status === 'checking') return <CheckingSession />

  if (status === 'error') {
    return <VerifyFailed onRetry={() => void retrySession()} />
  }

  if (status !== 'authenticated' || !session) {
    return <Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />
  }

  if (!allowed.includes(session.user.role)) {
    return <AccessDenied homePath={defaultRouteForRole(session.user.role)} />
  }

  // The shell is lazy: while its chunk loads, keep showing the neutral placeholder.
  return (
    <Suspense fallback={<CheckingSession />}>
      <Outlet />
    </Suspense>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="mx-auto grid min-h-screen max-w-content content-center justify-items-center px-4 py-16 sm:px-6">{children}</main>
}

function CheckingSession() {
  usePageTitle('Đang kiểm tra phiên đăng nhập')
  return (
    <Centered>
      <h1 className="sr-only">Xác minh quyền truy cập</h1>
      <p role="status" className="text-dust">
        Đang kiểm tra phiên đăng nhập…
      </p>
    </Centered>
  )
}

function VerifyFailed({ onRetry }: { onRetry: () => void }) {
  usePageTitle('Chưa kiểm tra được phiên đăng nhập')
  return (
    <Centered>
      <ErrorState
        headingLevel={1}
        title="Chưa kiểm tra được phiên đăng nhập"
        description="Máy chủ chưa phản hồi nên chưa thể xác nhận quyền truy cập. Khu vực này chưa được mở. Kiểm tra kết nối rồi thử lại."
        onRetry={onRetry}
        secondaryAction={
          <Link to="/login" className="text-dust underline decoration-seat-line underline-offset-4 hover:text-screen">
            Về trang đăng nhập
          </Link>
        }
      />
    </Centered>
  )
}

function AccessDenied({ homePath }: { homePath: string }) {
  const { signOut } = useSession()
  usePageTitle('Không có quyền truy cập')
  return (
    <Centered>
      <Panel role="alert" className="max-w-prose border-velvet/70">
        <h1 className="display-wide text-step-3 font-bold text-velvet">Không có quyền truy cập</h1>
        <p className="mt-2.5 text-dust">
          Tài khoản hiện tại không được phép mở khu vực này. Quay về trang phù hợp với vai trò của bạn, hoặc đăng xuất để
          dùng tài khoản khác.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <LinkButton to={homePath}>Quay lại trang chính</LinkButton>
          <Button variant="secondary" onClick={() => void signOut()}>
            Đăng xuất
          </Button>
        </div>
      </Panel>
    </Centered>
  )
}
