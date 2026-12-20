import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { loginApi, registerCustomerApi } from '../api/auth'
import { ApiHttpError, generateIdempotencyKey } from '../api/client'
import { getSeatMapApi } from '../api/discovery'
import { getShowtimeContext, type ShowtimeContext } from '../api/reservations'
import { LoginScene } from '../components/season/LoginScene'
import { CapsLockHint, PasswordLengthMeter } from '../components/PasswordFeedback'
import { useCapsLock } from '../lib/accountUi'
import { Button, Field, Input, Notice, PasswordInput } from '../components/ui'
import { getApiErrorMessage } from '../lib/apiErrorMessages'
import { defaultRouteForRole } from '../lib/roles'
import { useSession } from '../lib/session'
import { formatTime, formatWeekdayDay } from '../lib/format'
import { usePageTitle } from '../lib/pageTitle'
import type { LoginPageState } from '../lib/loginPageState'

/*
 * Screen 3: Login / register (UC06; shown by UC02 alt 2.2.2.1 when a guest
 * tries to hold seats).
 * Register follows openapi RegisterInput (displayName, email, password 12..128)
 * and then logs in, since registerCustomer does not open a session.
 */

type Mode = 'login' | 'register'
type FieldName = 'displayName' | 'email' | 'password' | 'confirmPassword'
type Errors = Partial<Record<FieldName, string>>

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD = 12

export default function LoginPage() {
  const [params, setParams] = useSearchParams()
  const rawRedirect = params.get('redirect')
  const redirect = safeRedirect(rawRedirect)
  const hasExplicitRedirect = Boolean(rawRedirect && rawRedirect.startsWith('/') && !rawRedirect.startsWith('//'))
  const mode: Mode = params.get('mode') === 'register' ? 'register' : 'login'
  const { session: currentSession, forgetRevokedSession } = useSession()
  const booking = useBookingContext(redirect)
  const passwordChanged = (useLocation().state as Partial<LoginPageState> | null)?.authNotice === 'password-changed'
  // After a password change the server has revoked every token of the account (UC06): drop
  // the one this tab still held when the page opened (never a session signed in here later);
  // until then the page already shows the login form.
  const [revokedToken] = useState(() => (passwordChanged ? (currentSession?.accessToken ?? null) : null))
  const holdsRevoked = revokedToken !== null && currentSession?.accessToken === revokedToken
  useEffect(() => {
    if (holdsRevoked) forgetRevokedSession()
  }, [holdsRevoked, forgetRevokedSession])
  const session = holdsRevoked ? null : currentSession

  // The email typed in one mode is kept when switching to the other.
  const [carryEmail, setCarryEmail] = useState('')
  function switchMode(next: Mode) {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        if (next === 'register') p.set('mode', 'register')
        else p.delete('mode')
        return p
      },
      { replace: true },
    )
  }

  usePageTitle(session ? 'Bạn đã đăng nhập' : mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản')
  const title = session
    ? 'Bạn đã đăng nhập'
    : booking
    ? mode === 'login'
      ? 'Đăng nhập để giữ ghế'
      : 'Tạo tài khoản để giữ ghế'
    : mode === 'login'
      ? 'Đăng nhập'
      : 'Tạo tài khoản'

  return (
    <LoginScene>
      <h1 className="display-wide text-step-3 font-bold">{title}</h1>
      {booking && <BookingContext booking={booking} signedIn={!!session} />}

      {session ? (
        <SignedIn name={session.user.displayName} redirect={redirect} />
      ) : (
        <>
          {passwordChanged && mode === 'login' && (
            <Notice tone="success" title="Đã đổi mật khẩu" className="mt-6">
              Mọi phiên đăng nhập của tài khoản đã kết thúc. Đăng nhập lại bằng mật khẩu mới.
            </Notice>
          )}
          <div role="group" aria-label="Đăng nhập hoặc đăng ký" className="mt-5 grid grid-cols-2 rounded-control bg-house p-1">
            {(['login', 'register'] as const).map((m) => (
              <button
                key={m}
                id={`login-tab-${m}`}
                type="button"
                aria-pressed={mode === m}
                onClick={() => switchMode(m)}
                className={`login-tab min-h-11 rounded-control font-semibold transition-colors duration-150 ${
                  mode === m ? 'bg-lamp text-house' : 'text-dust hover:text-snow'
                }`}
              >
                {m === 'login' ? 'Đăng nhập' : 'Đăng ký'}
              </button>
            ))}
          </div>
          {/* key: switching mode starts a clean form */}
          <AuthForm
            key={mode}
            mode={mode}
            redirect={redirect}
            hasExplicitRedirect={hasExplicitRedirect}
            initialEmail={carryEmail}
            onEmailChange={setCarryEmail}
            onSwitch={switchMode}
          />
        </>
      )}
    </LoginScene>
  )
}

function AuthForm({
  mode,
  redirect,
  hasExplicitRedirect,
  initialEmail,
  onEmailChange,
  onSwitch,
}: {
  mode: Mode
  redirect: string
  hasExplicitRedirect: boolean
  initialEmail: string
  onEmailChange: (email: string) => void
  onSwitch: (m: Mode) => void
}) {
  const navigate = useNavigate()
  const { signIn } = useSession()
  const [values, setValues] = useState({ displayName: '', email: initialEmail, password: '', confirmPassword: '' })
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [confirmVisible, setConfirmVisible] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<ReactNode>(null)
  const [busy, setBusy] = useState(false)
  const summaryRef = useRef<HTMLDivElement>(null)
  const focusSummary = useRef(false)
  const registerRetryRef = useRef<{ inputKey: string; key: string } | null>(null)
  const registeredRef = useRef<string | null>(null)
  const { capsOn, capsHandlers } = useCapsLock()
  const ids = {
    displayName: 'login-display-name',
    email: 'login-email',
    password: 'login-password',
    confirmPassword: 'login-confirm-password',
  }
  const register = mode === 'register'

  useLayoutEffect(() => {
    if (busy || !focusSummary.current) return
    focusSummary.current = false
    summaryRef.current?.focus()
  }, [busy, errors, formError])

  function validate(): Errors {
    const e: Errors = {}
    if (register && !values.displayName.trim()) e.displayName = 'Nhập họ tên để rạp gọi đúng tên bạn.'
    if (!values.email.trim()) e.email = 'Nhập email.'
    else if (!EMAIL_PATTERN.test(values.email.trim())) e.email = 'Email chưa đúng dạng, ví dụ ten@mien.vn.'
    if (!values.password) e.password = 'Nhập mật khẩu.'
    else if (register && values.password.length < MIN_PASSWORD)
      e.password = `Mật khẩu cần ít nhất ${MIN_PASSWORD} ký tự (đang có ${values.password.length}).`
    if (register && values.password && values.password.length >= MIN_PASSWORD) {
      if (!values.confirmPassword) e.confirmPassword = 'Nhập lại mật khẩu để tránh gõ nhầm.'
      else if (values.confirmPassword !== values.password) e.confirmPassword = 'Mật khẩu nhập lại chưa khớp.'
    }
    return e
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setPasswordVisible(false)
    setConfirmVisible(false)
    setFormError(null)
    const found = validate()
    setErrors(found)
    if (Object.keys(found).length > 0) {
      focusSummary.current = true
      return
    }
    setBusy(true)
    const input = { displayName: values.displayName.trim(), email: values.email.trim(), password: values.password }
    const inputKey = JSON.stringify(input)
    try {
      if (register && registeredRef.current !== inputKey) {
        if (registerRetryRef.current?.inputKey !== inputKey) {
          registerRetryRef.current = { inputKey, key: generateIdempotencyKey('registration') }
        }
        await registerCustomerApi(input, registerRetryRef.current.key)
        registerRetryRef.current = null
        registeredRef.current = inputKey
      }
      const nextSession = await loginApi(input.email, values.password)
      signIn(nextSession)
      const destination = hasExplicitRedirect ? redirect : defaultRouteForRole(nextSession.user.role)
      navigate(destination, { replace: true })
    } catch (e) {
      focusSummary.current = true
      const apiErr = e instanceof ApiHttpError ? e : null
      const code = apiErr?.body.code ?? null
      if (apiErr && (apiErr.status === 409 || apiErr.status === 422)) {
        registerRetryRef.current = null
      }

      if (register && registeredRef.current === inputKey) {
        if (code === 'RATE_LIMITED') {
          setFormError(
            <>
              Tài khoản đã được tạo, nhưng bạn thử quá nhiều lần. Đợi một phút rồi{' '}
              <button type="button" onClick={() => onSwitch('login')} className="font-semibold underline underline-offset-4">
                đăng nhập lại
              </button>
              .
            </>,
          )
        } else {
          setFormError(
            <>
              Tài khoản đã được tạo thành công, nhưng chưa đăng nhập tự động được.{' '}
              <button type="button" onClick={() => onSwitch('login')} className="font-semibold underline underline-offset-4">
                Đăng nhập bằng tài khoản mới
              </button>
            </>,
          )
        }
      } else if (code === 'ACCOUNT_EXISTS') {
        setErrors({ email: 'Email này đã có tài khoản.' })
        setFormError(
          <>
            Email này đã có tài khoản.{' '}
            <button type="button" onClick={() => onSwitch('login')} className="font-semibold underline underline-offset-4">
              Đăng nhập bằng email này
            </button>
          </>,
        )
      } else if (code === 'VALIDATION_ERROR' || apiErr?.status === 422) {
        const mapped: Errors = {}
        for (const detail of apiErr?.body.details ?? []) {
          if (detail.field === 'displayName' && register) {
            mapped.displayName ??= 'Họ tên chưa hợp lệ (tối đa 100 ký tự).'
          } else if (detail.field === 'email') {
            mapped.email ??= 'Email chưa đúng định dạng hợp lệ.'
          } else if (detail.field === 'password') {
            mapped.password ??= register ? 'Mật khẩu cần từ 12 đến 128 ký tự.' : 'Mật khẩu không hợp lệ.'
          }
        }
        setErrors(mapped)
        if (Object.keys(mapped).length > 0) {
          setFormError(null)
        } else {
          const copy = getApiErrorMessage(e, {
            overrides: {
              LIMIT_EXCEEDED: ['Thông tin nhập quá dài', 'Rút ngắn thông tin đã nhập rồi thử lại.'],
            },
          })
          setFormError(copy && `${copy.title}. ${copy.message}`)
        }
      } else if (code === 'INVALID_CREDENTIALS') {
        setFormError('Email hoặc mật khẩu không đúng hoặc tài khoản đã bị khoá. Kiểm tra lại rồi thử lần nữa.')
      } else if (code === 'RATE_LIMITED') {
        setFormError(`Bạn thử ${register ? 'đăng ký' : 'đăng nhập'} quá nhiều lần. Đợi một phút rồi thử lại.`)
      } else {
        const title = register ? 'Chưa tạo được tài khoản' : 'Chưa đăng nhập được'
        const copy = getApiErrorMessage(e, { fallback: [title, 'Hãy thử lại sau.'] })
        setFormError(copy && `${copy.title}. ${copy.message}`)
      }
    } finally {
      setBusy(false)
    }
  }

  const fieldErrors = (Object.entries(errors) as [FieldName, string][]).filter(([, msg]) => msg)
  const showSummary = formError !== null || fieldErrors.length > 0
  const set = (name: FieldName) => (value: string) => {
    setValues((v) => ({ ...v, [name]: value }))
    if (name === 'email') onEmailChange(value)
    if (errors[name]) setErrors((e) => ({ ...e, [name]: undefined }))
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mt-6">
      {showSummary && (
        <div ref={summaryRef} tabIndex={-1} role="alert" className="mb-6 rounded-control border border-velvet px-4 py-3 text-caption text-velvet">
          {formError ?? (
            <>
              <p className="font-semibold">Cần sửa {fieldErrors.length} mục trước khi tiếp tục:</p>
              <ul className="mt-1 list-disc pl-5">
                {fieldErrors.map(([name, msg]) => (
                  <li key={name}>
                    <a href={`#${ids[name]}`} className="underline underline-offset-2">
                      {msg}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      <div className={register ? 'grid gap-3.5' : 'grid gap-5'}>
        {register && (
          <Field id={ids.displayName} label="Họ tên" error={errors.displayName}>
            <Input name="displayName" type="text" autoComplete="name" maxLength={100} value={values.displayName} onChange={(e) => set('displayName')(e.target.value)} />
          </Field>
        )}
        <Field id={ids.email} label="Email" error={errors.email}>
          <Input name="email" type="email" autoComplete="email" inputMode="email" maxLength={254} value={values.email} onChange={(e) => set('email')(e.target.value)} />
        </Field>
        <div className="torch" data-on={passwordVisible}>
          <Field
            id={ids.password}
            label="Mật khẩu"
            hint={register ? `Ít nhất ${MIN_PASSWORD} ký tự.` : undefined}
            error={errors.password}
          >
            <PasswordInput
              name="password"
              visible={passwordVisible}
              onToggleVisibility={() => setPasswordVisible((shown) => !shown)}
              autoComplete={register ? 'new-password' : 'current-password'}
              maxLength={128}
              value={values.password}
              onChange={(e) => set('password')(e.target.value)}
              {...capsHandlers}
            />
          </Field>
          {register && <PasswordLengthMeter length={values.password.length} min={MIN_PASSWORD} />}
          <CapsLockHint active={capsOn} />
        </div>

        {register && (
          <div>
            <Field id={ids.confirmPassword} label="Nhập lại mật khẩu" error={errors.confirmPassword}>
              <PasswordInput
                name="confirmPassword"
                visible={confirmVisible}
                onToggleVisibility={() => setConfirmVisible((shown) => !shown)}
                autoComplete="new-password"
                maxLength={128}
                value={values.confirmPassword}
                onChange={(e) => set('confirmPassword')(e.target.value)}
                {...capsHandlers}
              />
            </Field>
            {values.confirmPassword.length > 0 && !errors.confirmPassword && (
              <p className={`mt-1.5 text-caption ${values.confirmPassword === values.password ? 'text-moss' : 'text-dust'}`}>
                {values.confirmPassword === values.password ? '✓ Khớp mật khẩu.' : 'Chưa khớp mật khẩu.'}
              </p>
            )}
          </div>
        )}
      </div>

      <Button
        id="login-submit"
        type="submit"
        busy={busy}
        busyLabel={register ? 'Đang tạo tài khoản…' : 'Đang đăng nhập…'}
        className={register ? 'mt-5 w-full' : 'mt-7 w-full'}
      >
        {register ? 'Tạo tài khoản' : 'Đăng nhập'}
      </Button>

      <p className="mt-3 text-center text-caption text-dust">
        {register ? 'Đã có tài khoản? ' : 'Chưa có tài khoản? '}
        <button
          type="button"
          onClick={() => onSwitch(register ? 'login' : 'register')}
          className="font-semibold text-screen underline decoration-seat-line underline-offset-4 transition-colors hover:decoration-lamp"
        >
          {register ? 'Đăng nhập' : 'Tạo tài khoản mới'}
        </button>
      </p>
    </form>
  )
}

function SignedIn({ name, redirect }: { name: string; redirect: string }) {
  const actionLabel =
    redirect === '/'
      ? 'Về trang chủ'
      : /^\/showtimes\/[^/?#]+\/seats/.test(redirect)
        ? 'Quay lại chọn ghế'
        : 'Tiếp tục'

  return (
    <div className="mt-6">
      <p className="text-dust">
        Bạn đang đăng nhập với tên <span className="font-semibold text-screen">{name}</span>.
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Link to={redirect} className="inline-flex rounded-control bg-lamp px-5 py-3 font-semibold text-house">
          {actionLabel}
        </Link>
        <Link
          to="/bookings"
          className="inline-flex rounded-control border border-seat-line px-4 py-3 font-semibold text-screen transition-colors hover:border-lamp"
        >
          Vé của tôi
        </Link>
      </div>
    </div>
  )
}

interface BookingInfo {
  context: ShowtimeContext
  seatLabels: string[]
}

/** Compact cinema ticket-stub summary showing movie, showtime, room and seats not yet held. */
function BookingContext({ booking, signedIn }: { booking: BookingInfo; signedIn: boolean }) {
  const { movie, showtime } = booking.context
  const roomName = showtime.roomName?.trim()
  return (
    <div className="mt-4 rounded-control border border-dashed border-seat-line/70 bg-house/75 px-4 py-3">
      <p className="font-semibold text-screen">{movie.title}</p>
      <p className="mt-1 tabular text-caption text-dust">
        Suất {formatTime(showtime.startsAt)} · {formatWeekdayDay(showtime.startsAt)}
        {roomName && ` · ${roomName}`}
      </p>
      {booking.seatLabels.length > 0 && (
        <div className="mt-2.5 border-t border-dashed border-aisle pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-dust">Ghế đang chọn:</span>
            {booking.seatLabels.map((label) => (
              <span
                key={label}
                className="rounded-sm border border-lamp/60 bg-lamp/12 px-2 py-0.5 tabular text-caption font-semibold text-lamp"
              >
                {label}
              </span>
            ))}
          </div>
          <p className="mt-1.5 text-caption text-dust">
            {signedIn
              ? 'Ghế chỉ được giữ khi bạn bấm "Giữ ghế".'
              : 'Ghế chỉ được giữ sau khi bạn đăng nhập và bấm "Giữ ghế".'}
          </p>
        </div>
      )}
    </div>
  )
}

/** Reads the showtime from a seat-page redirect and the seats saved by that page. */
function useBookingContext(redirect: string): BookingInfo | null {
  const showtimeId = /^\/showtimes\/([^/?#]+)\/seats/.exec(redirect)?.[1] ?? null
  const [result, setResult] = useState<{ id: string; info: BookingInfo } | null>(null)

  useEffect(() => {
    if (!showtimeId) return
    const controller = new AbortController()
    const picked = pendingSeatIds(showtimeId)
    Promise.all([
      getShowtimeContext(showtimeId, controller.signal),
      picked.size ? getSeatMapApi(showtimeId, controller.signal).catch(() => null) : null,
    ])
      .then(([context, map]) => {
        if (controller.signal.aborted) return
        const seatLabels = map?.seats.filter((seat) => picked.has(seat.seatId)).map((seat) => seat.label) ?? []
        setResult({ id: showtimeId, info: { context, seatLabels } })
      })
      .catch(() => {
        /* unknown showtime or aborted: show the plain login panel */
      })
    return () => {
      controller.abort()
    }
  }, [showtimeId])

  return result && result.id === showtimeId ? result.info : null
}

/** Same key as SeatSelectionPage. Labels come from the server's seat map. */
function pendingSeatIds(showtimeId: string): Set<string> {
  try {
    const ids = JSON.parse(sessionStorage.getItem(`medicine.pendingSeats.${showtimeId}`) ?? '[]') as string[]
    return new Set(ids)
  } catch {
    return new Set()
  }
}

/** Only allow in-app paths, never another site. */
function safeRedirect(value: string | null): string {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/'
}
