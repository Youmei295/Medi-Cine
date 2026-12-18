import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import type { User } from '../types/api'
import { ApiHttpError, generateIdempotencyKey } from '../api/client'
import { getProfileApi, updateCredentialsApi, updateProfileApi } from '../api/auth'
import { useSession } from '../lib/session'
import { usePageTitle } from '../lib/pageTitle'
import type { LoginPageState } from '../lib/loginPageState'
import { RequireCustomer } from '../components/RequireCustomer'
import { Button, ErrorState, Field, Input, LoadingSkeleton, Notice, Panel, PasswordInput } from '../components/ui'

/*
 * UC06 Manage Profile (/profile, FE-17; UCS §6.2.1 steps 3a-3d).
 * The customer reads their own account (getProfile), changes the display name
 * (updateProfile) and the password (updateCredentials). A password change makes
 * the server revoke every session of the account, so the page forgets this one
 * and sends the customer to log in again with the new password.
 */

const MIN_PASSWORD = 12
const MAX_PASSWORD = 128
const MAX_NAME = 100

type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; user: User }

export default function ProfilePage() {
  usePageTitle('Tài khoản của tôi')
  return (
    <div className="mx-auto max-w-content px-4 py-8 sm:px-6">
      <h1 className="display-wide text-step-3 font-bold sm:text-step-4">Tài khoản của tôi</h1>
      <p className="mt-2 max-w-prose text-dust">Xem thông tin tài khoản, đổi tên hiển thị và mật khẩu.</p>
      <div className="mt-8">
        <RequireCustomer what="hồ sơ tài khoản">
          <Profile />
        </RequireCustomer>
      </div>
    </div>
  )
}

function Profile() {
  const { verifySession, signOut } = useSession()
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getProfileApi(controller.signal).then(
      (user) => setState({ status: 'ready', user }),
      (error: unknown) => {
        if (controller.signal.aborted) return
        // A lost session sends the customer to log in (RequireCustomer); anything else can be retried.
        if (error instanceof ApiHttpError && error.status === 401) void verifySession(true)
        setState({ status: 'error' })
      },
    )
    return () => controller.abort()
  }, [attempt, verifySession])

  const onSaved = useCallback(
    (user: User) => {
      setState({ status: 'ready', user })
      // The header shows the name from the session: ask the server again so it follows.
      void verifySession(true)
    },
    [verifySession],
  )

  if (state.status === 'loading') return <LoadingSkeleton rows={4} label="Đang tải thông tin tài khoản" />
  if (state.status === 'error')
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

  const { user } = state
  return (
    <>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Panel>
          <h2 className="text-step-1 font-semibold">Thông tin tài khoản</h2>
          <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-[auto_1fr]">
            <dt className="text-dust">Email</dt>
            <dd className="min-w-0 break-words">{user.email}</dd>
            <dt className="text-dust">Loại tài khoản</dt>
            <dd>Khách hàng</dd>
          </dl>
          <p className="mt-3 text-caption text-dust">Email dùng để đăng nhập và không đổi được.</p>
          <NameForm user={user} onSaved={onSaved} />
        </Panel>
        <Panel>
          <h2 className="text-step-1 font-semibold">Đổi mật khẩu</h2>
          <PasswordForm />
        </Panel>
      </div>
      <div className="mt-8 border-t border-aisle pt-6">
        <Button id="profile-logout" variant="secondary" onClick={() => void signOut()}>
          Đăng xuất
        </Button>
      </div>
    </>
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
  // The same name retried after a lost answer reuses its key, so the server applies it once.
  const retry = useRef<{ value: string; key: string } | null>(null)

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
    <form onSubmit={onSubmit} noValidate className="mt-6 border-t border-aisle pt-6">
      <Field id={id} label="Tên hiển thị" hint={`Tối đa ${MAX_NAME} ký tự.`} error={error ?? undefined}>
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
      <Button id="profile-save-name" type="submit" busy={busy} busyLabel="Đang lưu…" className="mt-5">
        Lưu tên
      </Button>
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
      // Every session of the account is revoked now (this one too): log in again with the new password.
      // The login page forgets the revoked token. Forgetting it here would let RequireCustomer
      // redirect first (route changes render in a transition) and the notice would be lost.
      void navigate('/login?redirect=%2Fprofile', {
        replace: true,
        state: { authNotice: 'password-changed' } satisfies LoginPageState,
      })
    } catch (e) {
      const err = e instanceof ApiHttpError ? e : null
      if (err && err.status >= 400 && err.status < 500) retry.current = null
      if (err && !err.network && (err.body.code === 'INVALID_CREDENTIALS' || err.body.code === 'CURRENT_PASSWORD_INVALID')) {
        // Wrong current password (UCS 6.2.2.1): the backend answers 401 INVALID_CREDENTIALS, the
        // contract 403 CURRENT_PASSWORD_INVALID. Nothing changed and the session stays.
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
        // No answer (or a server error): the change may have been saved and every session
        // revoked. Retrying sends the same request key, so it is never applied twice.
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

  const field = (name: PasswordField, label: string, autoComplete: string, hint?: string) => (
    <Field id={ids[name]} label={label} hint={hint} error={errors[name]}>
      <PasswordInput
        name={name}
        ref={refs[name]}
        visible={visible[name] ?? false}
        onToggleVisibility={() => setVisible(prev => ({ ...prev, [name]: !prev[name] }))}
        autoComplete={autoComplete}
        maxLength={MAX_PASSWORD}
        value={values[name]}
        onChange={(e) => set(name)(e.target.value)}
      />
    </Field>
  )

  return (
    <form onSubmit={onSubmit} noValidate className="mt-4">
      <div className="grid gap-5">
        {field('currentPassword', 'Mật khẩu hiện tại', 'current-password')}
        {field('newPassword', 'Mật khẩu mới', 'new-password', `Từ ${MIN_PASSWORD} đến ${MAX_PASSWORD} ký tự.`)}
        {field('confirmPassword', 'Nhập lại mật khẩu mới', 'new-password')}
      </div>
      <p className="mt-5 text-pretty text-caption text-dust">
        Đổi mật khẩu xong, bạn được đăng xuất khỏi mọi thiết bị và cần đăng nhập lại bằng mật khẩu mới.
      </p>
      <Button id="profile-change-password" type="submit" busy={busy} busyLabel="Đang đổi mật khẩu…" className="mt-5">
        Đổi mật khẩu
      </Button>
      {formError && <Notice tone="error" title={formError} className="mt-5" />}
    </form>
  )
}
