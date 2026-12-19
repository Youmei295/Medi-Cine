import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import type { User } from '../types/api'
import { ApiHttpError, generateIdempotencyKey } from '../api/client'
import { getProfileApi, updateCredentialsApi, updateProfileApi } from '../api/auth'
import { listNotificationsApi } from '../api/notifications'
import { copyText } from '../lib/clipboard'
import { formatDate, formatTime } from '../lib/format'
import { initialsOf, useCapsLock } from '../lib/accountUi'
import { useSession } from '../lib/session'
import { usePageTitle } from '../lib/pageTitle'
import type { LoginPageState } from '../lib/loginPageState'
import { CapsLockHint, PasswordLengthMeter } from '../components/PasswordFeedback'
import { RequireCustomer } from '../components/RequireCustomer'
import {
  Button,
  ErrorState,
  Field,
  Icon,
  Input,
  LoadingSkeleton,
  Notice,
  Panel,
  PasswordInput,
} from '../components/ui'

/*
 * UC06 Manage Profile (/profile, FE-17; UCS §6.2.1 steps 3a-3d).
 * Focused account shell: left sidebar for identity, section switching
 * (?tab=security) and links to separate pages (/bookings, /notifications);
 * right panel stays single-purpose for either personal info or security.
 */

const MIN_PASSWORD = 12
const MAX_PASSWORD = 128
const MAX_NAME = 100

type ProfileTab = 'info' | 'security'
type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; user: User }

export default function ProfilePage() {
  usePageTitle('Tài khoản của tôi')
  return (
    <div className="mx-auto max-w-content px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="display-wide text-step-3 font-bold sm:text-step-4">Tài khoản của tôi</h1>
      <p className="mt-2 max-w-prose text-dust">Quản lý thông tin cá nhân và bảo mật cho tài khoản của bạn.</p>
      <div className="mt-8">
        <RequireCustomer what="hồ sơ tài khoản">
          <Profile />
        </RequireCustomer>
      </div>
    </div>
  )
}

function Profile() {
  const { session, verifySession, signOut } = useSession()
  const [params, setParams] = useSearchParams()
  const tab: ProfileTab = params.get('tab') === 'security' ? 'security' : 'info'
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [unreadCount, setUnreadCount] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [copiedEmail, setCopiedEmail] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    getProfileApi(controller.signal).then(
      (user) => setState({ status: 'ready', user }),
      (error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof ApiHttpError && error.status === 401) void verifySession(true)
        setState({ status: 'error' })
      },
    )
    return () => controller.abort()
  }, [attempt, verifySession])

  useEffect(() => {
    const controller = new AbortController()
    listNotificationsApi({ limit: 1 }, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setUnreadCount(page.unreadCount ?? 0)
      })
      .catch(() => {
        /* Unread badge is optional; the Notifications page handles errors directly. */
      })
    return () => controller.abort()
  }, [attempt])

  const onSaved = useCallback(
    (user: User) => {
      setState({ status: 'ready', user })
      void verifySession(true)
    },
    [verifySession],
  )

  const selectTab = (next: ProfileTab) => {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        if (next === 'security') p.set('tab', 'security')
        else p.delete('tab')
        return p
      },
      { replace: true },
    )
  }

  const handleCopyEmail = async (email: string) => {
    const ok = await copyText(email)
    if (!ok) return
    setCopiedEmail(true)
    window.setTimeout(() => setCopiedEmail(false), 2000)
  }

  if (state.status === 'loading') return <LoadingSkeleton rows={4} label="Đang tải thông tin tài khoản" />
  if (state.status === 'error') {
    return (
      <ErrorState
        title="Không tải được thông tin tài khoản"
        description="Máy chủ chưa phản hồi. Kiểm tra kết nối mạng rồi thử lại."
        onRetry={() => {
          setState({ status: 'loading' })
          setAttempt((n) => n + 1)
        }}
      />
    )
  }

  const { user } = state
  const isActive = user.active !== false
  const sessionExpiry = session?.expiresAt ?? null

  const navItemClass = (active: boolean) =>
    `inline-flex items-center gap-2.5 transition-colors duration-150 -mb-px border-b-2 pb-3 pt-1 text-step-0 font-semibold lg:mb-0 lg:flex lg:w-full lg:rounded-control lg:border-b-0 lg:px-3 lg:py-2.5 lg:text-left lg:font-medium ${
      active
        ? 'border-lamp text-screen lg:bg-raised lg:underline lg:decoration-lamp lg:decoration-2 lg:underline-offset-4'
        : 'border-transparent text-dust hover:text-screen lg:hover:bg-raised/60'
    }`

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[17.5rem_minmax(0,1fr)] lg:gap-x-6 lg:gap-y-4">
      {/* Identity + section switcher: compact underline tabs on mobile, top sidebar card on desktop */}
      <div className="space-y-4 lg:col-start-1 lg:row-start-1 lg:space-y-0 lg:rounded-panel lg:border lg:border-aisle lg:bg-wall lg:p-5 lg:inset-shadow-edge">
        <div className="flex items-center gap-3.5">
          <div
            aria-hidden="true"
            className="display-wide grid size-12 shrink-0 place-items-center rounded-full border border-seat-line bg-raised text-step-0 font-extrabold text-screen"
          >
            {initialsOf(user.displayName)}
          </div>
          <div className="min-w-0">
            <p className="truncate font-semibold text-screen">{user.displayName}</p>
            <p className={`mt-0.5 inline-flex items-center gap-1.5 text-caption ${isActive ? 'text-moss' : 'text-velvet'}`}>
              <span aria-hidden="true" className={`size-1.5 rounded-full ${isActive ? 'bg-moss' : 'bg-velvet'}`} />
              {isActive ? 'Đang hoạt động' : 'Đã khoá'}
            </p>
          </div>
        </div>

        <nav
          aria-label="Mục tài khoản"
          className="flex gap-6 border-b border-aisle lg:mt-5 lg:grid lg:grid-cols-1 lg:gap-1 lg:border-b-0 lg:border-t lg:border-aisle lg:pt-4"
        >
          <button
            id="profile-tab-info"
            type="button"
            aria-current={tab === 'info' ? 'page' : undefined}
            onClick={() => selectTab('info')}
            className={navItemClass(tab === 'info')}
          >
            <Icon name="overview" className={`hidden size-4.5 lg:block ${tab === 'info' ? 'text-lamp' : ''}`} />
            <span>Thông tin cá nhân</span>
          </button>
          <button
            id="profile-tab-security"
            type="button"
            aria-current={tab === 'security' ? 'page' : undefined}
            onClick={() => selectTab('security')}
            className={navItemClass(tab === 'security')}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className={`hidden size-4.5 shrink-0 lg:block ${tab === 'security' ? 'text-lamp' : ''}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="5" y="11" width="14" height="9" rx="2" />
              <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
            </svg>
            <span>Bảo mật &amp; mật khẩu</span>
          </button>
        </nav>
      </div>

      {/* Main panel: immediately visible above the fold on mobile; right column on desktop */}
      <Panel className="lg:col-start-2 lg:row-start-1 lg:row-span-2">
        {tab === 'info' ? (
          <>
            <h2 className="display-wide text-step-2 font-bold">Thông tin cá nhân</h2>
            <p className="mt-1 text-caption text-dust">Xem thông tin định danh và cập nhật tên hiển thị của tài khoản.</p>

            <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3 border-t border-aisle pt-4 sm:mt-6 sm:gap-x-8 sm:pt-5 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <dt className="text-caption text-dust sm:text-step-0">Email</dt>
              <dd className="flex min-w-0 flex-wrap items-baseline justify-end gap-x-2.5 gap-y-1 text-right sm:justify-start sm:text-left">
                <span className="min-w-0 break-all text-caption text-screen sm:text-step-0">{user.email || '—'}</span>
                {user.email && (
                  <button
                    type="button"
                    onClick={() => void handleCopyEmail(user.email)}
                    className="shrink-0 text-caption text-dust underline decoration-seat-line underline-offset-4 transition-colors hover:text-screen hover:decoration-lamp"
                  >
                    {copiedEmail ? 'Đã chép' : 'Sao chép'}
                  </button>
                )}
              </dd>

              <dt className="text-caption text-dust sm:text-step-0">Vai trò</dt>
              <dd className="text-right text-caption text-screen sm:text-left sm:text-step-0">Khách hàng</dd>

              {user.id && (
                <>
                  <dt className="text-caption text-dust sm:text-step-0">Mã tài khoản</dt>
                  <dd className="min-w-0 break-all text-right tabular text-caption text-dust sm:text-left">{user.id}</dd>
                </>
              )}
            </dl>
            <p className="mt-3 text-caption text-dust">Email dùng để đăng nhập và không đổi được.</p>

            <NameForm user={user} onSaved={onSaved} />
          </>
        ) : (
          <>
            <h2 className="display-wide text-step-2 font-bold">Bảo mật &amp; mật khẩu</h2>
            <p className="mt-1 text-caption text-dust">
              {sessionExpiry ? (
                <>
                  Phiên hiện tại hết hạn lúc{' '}
                  <span className="tabular text-screen">
                    {formatTime(sessionExpiry)} · {formatDate(sessionExpiry)}
                  </span>
                  .
                </>
              ) : (
                'Cập nhật mật khẩu để bảo vệ tài khoản của bạn.'
              )}
            </p>
            <div className="mt-6 border-t border-aisle pt-5">
              <PasswordForm />
            </div>
          </>
        )}
      </Panel>

      {/* Secondary links & sign-out: lightweight row below content on mobile, card in sidebar on desktop */}
      <div className="space-y-4 pt-1 lg:col-start-1 lg:row-start-2 lg:space-y-0 lg:rounded-panel lg:border lg:border-aisle lg:bg-wall lg:p-5 lg:inset-shadow-edge">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-aisle pb-4 lg:grid lg:grid-cols-1 lg:gap-1 lg:border-b-0 lg:pb-0">
          <Link
            to="/bookings"
            className="inline-flex items-center gap-2 py-1 text-caption font-medium text-dust transition-colors duration-150 hover:text-screen lg:flex lg:justify-between lg:rounded-control lg:px-3 lg:py-2.5 lg:text-step-0 lg:hover:bg-raised/60"
          >
            <span className="inline-flex min-w-0 items-center gap-2.5">
              <Icon name="ticket" className="size-4.5 shrink-0" />
              <span>Vé của tôi</span>
            </span>
            <span aria-hidden="true" className="text-caption text-seat-line">
              ↗
            </span>
          </Link>
          <Link
            to="/notifications"
            className="inline-flex items-center gap-2 py-1 text-caption font-medium text-dust transition-colors duration-150 hover:text-screen lg:flex lg:justify-between lg:rounded-control lg:px-3 lg:py-2.5 lg:text-step-0 lg:hover:bg-raised/60"
          >
            <span className="inline-flex min-w-0 items-center gap-2.5">
              <Icon name="calendar" className="size-4.5 shrink-0" />
              <span>Thông báo</span>
            </span>
            {unreadCount !== null && unreadCount > 0 ? (
              <span className="shrink-0 tabular rounded-full border border-sky/60 bg-sky/10 px-2 py-0.5 text-caption font-semibold text-sky">
                {unreadCount}
              </span>
            ) : (
              <span aria-hidden="true" className="text-caption text-seat-line">
                ↗
              </span>
            )}
          </Link>
        </div>

        <div className="lg:mt-4 lg:border-t lg:border-aisle lg:pt-4">
          <Button id="profile-logout" variant="secondary" onClick={() => void signOut()} className="w-full">
            Đăng xuất
          </Button>
        </div>
      </div>
    </div>
  )
}

function NameForm({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const { verifySession } = useSession()
  const id = 'profile-display-name'
  const inputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(user.displayName)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ tone: 'success' | 'info' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const retry = useRef<{ value: string; key: string } | null>(null)

  const changed = name.trim() !== user.displayName

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setResult(null)
    const value = name.trim()
    if (!value) {
      setError('Nhập tên hiển thị.')
      inputRef.current?.focus()
      return
    }
    setError(null)
    if (value === user.displayName) {
      setName(value)
      setResult({ tone: 'info', text: 'Tên hiển thị không thay đổi.' })
      return
    }
    if (retry.current?.value !== value) retry.current = { value, key: generateIdempotencyKey('profile') }
    setBusy(true)
    try {
      const updated = await updateProfileApi(value, retry.current.key)
      retry.current = null
      setName(updated.displayName)
      setResult({ tone: 'success', text: 'Đã lưu tên hiển thị.' })
      onSaved(updated)
    } catch (e) {
      const err = e instanceof ApiHttpError ? e : null
      if (err && err.status >= 400 && err.status < 500) retry.current = null
      if (err?.status === 401) {
        void verifySession(true)
        setResult({ tone: 'error', text: 'Phiên đăng nhập đã hết. Đăng nhập lại để tiếp tục.' })
      } else if (err?.status === 422 || err?.body.code === 'VALIDATION_ERROR') {
        setError(`Tên hiển thị cần từ 1 đến ${MAX_NAME} ký tự.`)
        inputRef.current?.focus()
      } else if (err?.status === 403) {
        setResult({ tone: 'error', text: 'Chỉ tài khoản khách hàng mới đổi được tên ở đây.' })
      } else {
        setResult({ tone: 'error', text: 'Chưa lưu được tên. Kiểm tra kết nối rồi bấm "Lưu tên" lần nữa.' })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mt-6 max-w-xl border-t border-aisle pt-6">
      <Field
        id={id}
        label="Tên hiển thị"
        hint={`${name.length}/${MAX_NAME} ký tự.`}
        error={error ?? undefined}
      >
        <Input
          name="displayName"
          ref={inputRef}
          type="text"
          autoComplete="name"
          maxLength={MAX_NAME}
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            if (error) setError(null)
            setResult(null)
          }}
        />
      </Field>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button id="profile-save-name" type="submit" busy={busy} busyLabel="Đang lưu…" className="w-full sm:w-auto">
          Lưu tên
        </Button>
        {changed && !busy && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setName(user.displayName)
              setError(null)
              setResult(null)
            }}
          >
            Hoàn tác
          </Button>
        )}
      </div>
      {result &&
        (result.tone === 'error' ? (
          <Notice tone="error" title={result.text} className="mt-5" />
        ) : (
          <p role="status" className={`mt-4 text-caption ${result.tone === 'success' ? 'text-moss' : 'text-dust'}`}>
            {result.tone === 'success' && <span aria-hidden="true">✓ </span>}
            {result.text}
          </p>
        ))}
    </form>
  )
}

type PasswordField = 'currentPassword' | 'newPassword' | 'confirmPassword'

/** Server field errors (422 details[].field, e.g. "newPassword" or "/newPassword") in Vietnamese. */
function passwordFieldErrors(details: { field: string; reason: string }[]): Partial<Record<PasswordField, string>> {
  const found: Partial<Record<PasswordField, string>> = {}
  for (const d of details) {
    const field = d.field.split(/[./]/).filter(Boolean).pop()
    if (field === 'currentPassword') found.currentPassword ??= `Mật khẩu hiện tại cần từ 1 đến ${MAX_PASSWORD} ký tự.`
    else if (field === 'newPassword') found.newPassword ??= `Mật khẩu mới cần từ ${MIN_PASSWORD} đến ${MAX_PASSWORD} ký tự.`
  }
  return found
}

function PasswordForm() {
  const navigate = useNavigate()
  const { verifySession } = useSession()
  const ids = {
    currentPassword: 'profile-current-password',
    newPassword: 'profile-new-password',
    confirmPassword: 'profile-confirm-password',
  }
  const refs = {
    currentPassword: useRef<HTMLInputElement>(null),
    newPassword: useRef<HTMLInputElement>(null),
    confirmPassword: useRef<HTMLInputElement>(null),
  }
  const [values, setValues] = useState<Record<PasswordField, string>>({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [errors, setErrors] = useState<Partial<Record<PasswordField, string>>>({})
  const [visible, setVisible] = useState<Partial<Record<PasswordField, boolean>>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const retry = useRef<{ input: string; key: string } | null>(null)
  const { capsOn, capsHandlers } = useCapsLock()

  function validate() {
    const e: Partial<Record<PasswordField, string>> = {}
    if (!values.currentPassword) e.currentPassword = 'Nhập mật khẩu hiện tại.'
    if (!values.newPassword) e.newPassword = 'Nhập mật khẩu mới.'
    else if (values.newPassword.length < MIN_PASSWORD)
      e.newPassword = `Mật khẩu mới cần ít nhất ${MIN_PASSWORD} ký tự (đang có ${values.newPassword.length}).`
    if (!values.confirmPassword) e.confirmPassword = 'Nhập lại mật khẩu mới.'
    else if (values.confirmPassword !== values.newPassword) e.confirmPassword = 'Mật khẩu nhập lại chưa khớp với mật khẩu mới.'
    return e
  }

  function showErrors(found: Partial<Record<PasswordField, string>>) {
    setErrors(found)
    const first = (['currentPassword', 'newPassword', 'confirmPassword'] as const).find((f) => found[f])
    if (first) refs[first].current?.focus()
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setVisible({})
    setFormError(null)
    const found = validate()
    if (Object.keys(found).length > 0) {
      showErrors(found)
      return
    }
    setErrors({})
    const body = { currentPassword: values.currentPassword, newPassword: values.newPassword }
    const input = JSON.stringify(body)
    if (retry.current?.input !== input) retry.current = { input, key: generateIdempotencyKey('credentials') }
    setBusy(true)
    try {
      await updateCredentialsApi(body, retry.current.key)
      retry.current = null
      void navigate('/login?redirect=%2Fprofile', {
        replace: true,
        state: { authNotice: 'password-changed' } satisfies LoginPageState,
      })
    } catch (e) {
      const err = e instanceof ApiHttpError ? e : null
      if (err && err.status >= 400 && err.status < 500) retry.current = null
      if (err && !err.network && (err.body.code === 'INVALID_CREDENTIALS' || err.body.code === 'CURRENT_PASSWORD_INVALID')) {
        showErrors({ currentPassword: 'Mật khẩu hiện tại không đúng.' })
      } else if (err && !err.network && err.status === 401) {
        void verifySession(true)
        setFormError('Phiên đăng nhập đã hết. Đăng nhập lại để tiếp tục.')
      } else if (err && !err.network && (err.status === 422 || err.body.code === 'VALIDATION_ERROR')) {
        const found = passwordFieldErrors(err.body.details)
        if (Object.keys(found).length > 0) showErrors(found)
        else setFormError('Thông tin mật khẩu chưa hợp lệ. Kiểm tra lại các ô rồi thử lại.')
      } else if (err && !err.network && err.status === 403) {
        setFormError('Chỉ tài khoản khách hàng mới đổi được mật khẩu ở đây.')
      } else {
        setFormError(
          'Chưa nhận được kết quả nên chưa biết mật khẩu đã được đổi hay chưa. Bấm "Đổi mật khẩu" để thử lại; nếu trang yêu cầu đăng nhập lại, hãy dùng mật khẩu mới.',
        )
      }
    } finally {
      setBusy(false)
    }
  }

  const set = (field: PasswordField) => (value: string) => {
    setValues((v) => ({ ...v, [field]: value }))
    if (errors[field]) setErrors((e) => ({ ...e, [field]: undefined }))
  }

  const confirmMatches =
    values.confirmPassword.length > 0 && values.newPassword.length > 0 && values.confirmPassword === values.newPassword

  const field = (name: PasswordField, label: string, autoComplete: string, hint?: string) => (
    <div>
      <Field id={ids[name]} label={label} hint={hint} error={errors[name]}>
        <PasswordInput
          name={name}
          ref={refs[name]}
          visible={visible[name] ?? false}
          onToggleVisibility={() => setVisible((prev) => ({ ...prev, [name]: !prev[name] }))}
          autoComplete={autoComplete}
          maxLength={MAX_PASSWORD}
          value={values[name]}
          onChange={(e) => set(name)(e.target.value)}
          {...capsHandlers}
        />
      </Field>
      {name === 'newPassword' && <PasswordLengthMeter length={values.newPassword.length} min={MIN_PASSWORD} />}
      {name === 'confirmPassword' && values.confirmPassword.length > 0 && !errors.confirmPassword && (
        <p className={`mt-1.5 text-caption ${confirmMatches ? 'text-moss' : 'text-dust'}`}>
          {confirmMatches ? '✓ Khớp mật khẩu mới.' : 'Chưa khớp với mật khẩu mới.'}
        </p>
      )}
    </div>
  )

  return (
    <form onSubmit={onSubmit} noValidate className="max-w-xl">
      <div className="grid gap-5">
        {field('currentPassword', 'Mật khẩu hiện tại', 'current-password')}
        {field('newPassword', 'Mật khẩu mới', 'new-password', `Từ ${MIN_PASSWORD} đến ${MAX_PASSWORD} ký tự.`)}
        {field('confirmPassword', 'Nhập lại mật khẩu mới', 'new-password')}
      </div>
      <CapsLockHint active={capsOn} />
      <p className="mt-5 text-pretty text-caption text-dust">
        Đổi mật khẩu xong, bạn được đăng xuất khỏi mọi thiết bị và cần đăng nhập lại bằng mật khẩu mới.
      </p>
      <Button id="profile-change-password" type="submit" busy={busy} busyLabel="Đang đổi mật khẩu…" className="mt-5 w-full sm:w-auto">
        Đổi mật khẩu
      </Button>
      {formError && <Notice tone="error" title={formError} className="mt-5" />}
    </form>
  )
}
