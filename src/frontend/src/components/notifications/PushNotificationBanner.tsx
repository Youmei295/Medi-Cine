import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { createPushSubscriptionApi, deletePushSubscriptionApi } from '../../api/push'
import { getApiErrorMessage } from '../../lib/apiErrorMessages'
import { useCapabilities } from '../../lib/capabilities'
import { useSession } from '../../lib/session'
import {
  PushClientError,
  clearStoredPushRecord,
  inspectPushDeviceState,
  prepareBrowserPushSubscription,
  unsubscribeBrowserPush,
  writeStoredPushRecord,
  type PushDeviceSnapshot,
} from '../../lib/webPush'
import { Button, Icon, Notice, type NoticeTone } from '../ui'

interface Feedback {
  tone: NoticeTone
  title: string
  message: string
}

const PUSH_ERROR_OVERRIDES = {
  LIMIT_EXCEEDED: [
    'Đã đạt giới hạn 10 thiết bị',
    'Tắt thông báo trên một thiết bị cũ rồi thử bật lại.',
  ],
} as const

const ENABLE_FALLBACK = [
  'Chưa bật được thông báo trên thiết bị này',
  'Kiểm tra kết nối rồi thử lại sau.',
] as const

const DISABLE_FALLBACK = [
  'Chưa tắt được thông báo trên thiết bị này',
  'Kiểm tra kết nối rồi thử lại.',
] as const

function mapClientPushError(error: PushClientError): Feedback {
  switch (error.reason) {
    case 'PERMISSION_DENIED':
      return {
        tone: 'warning',
        title: 'Trình duyệt đang chặn thông báo',
        message: 'Mở biểu tượng ổ khoá cạnh thanh địa chỉ, chuyển Thông báo sang Cho phép rồi tải lại trang.',
      }
    case 'PERMISSION_DISMISSED':
      return {
        tone: 'info',
        title: 'Chưa bật thông báo',
        message: 'Bạn đã đóng hộp thoại xin quyền. Bạn có thể bấm Bật thông báo bất cứ lúc nào.',
      }
    case 'VAPID_UNAVAILABLE':
      return {
        tone: 'warning',
        title: 'Chưa bật được thông báo trên thiết bị này',
        message: 'Khoá thông báo đẩy trên trình duyệt chưa được cấu hình. Thử bật lại sau.',
      }
    case 'UNSUPPORTED':
      return {
        tone: 'info',
        title: 'Trình duyệt không hỗ trợ thông báo đẩy',
        message: 'Hộp thư thông báo trong ứng dụng vẫn cập nhật bình thường.',
      }
    case 'SERVICE_WORKER_FAILED':
    case 'SUBSCRIPTION_INVALID':
      return {
        tone: 'error',
        title: 'Chưa bật được thông báo trên thiết bị này',
        message: 'Trình duyệt không thể tạo đăng ký thông báo đẩy. Thử tải lại trang rồi bật lại.',
      }
  }
}

export function PushNotificationBanner() {
  const { pushEnabled } = useCapabilities()
  const { session, verifySession } = useSession()
  const userId = session?.user.role === 'CUSTOMER' ? session.user.id : null

  const [snapshotState, setSnapshotState] = useState<{ userId: string; value: PushDeviceSnapshot } | null>(null)
  const [busy, setBusy] = useState<'idle' | 'enabling' | 'disabling'>('idle')
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const pendingEnableKey = useRef<{ endpoint: string; key: string } | null>(null)
  const pendingDisableKey = useRef<{ subscriptionId: string; key: string } | null>(null)

  const snapshot = userId && snapshotState?.userId === userId ? snapshotState.value : null

  const refreshState = useCallback(async (uid: string) => {
    const next = await inspectPushDeviceState(uid)
    setSnapshotState({ userId: uid, value: next })
  }, [])

  useEffect(() => {
    if (!userId) return
    let cancelled = false
    void inspectPushDeviceState(userId).then((next) => {
      if (!cancelled) setSnapshotState({ userId, value: next })
    })
    return () => {
      cancelled = true
    }
  }, [userId])

  if (!userId || !snapshot) return null

  const hasStoredRecord = snapshot.storedRecord !== null
  // Stay hidden when browser push is unsupported or disabled on the server,
  // unless the customer already has a local registration that can still be deactivated.
  if (snapshot.status === 'unsupported' && !hasStoredRecord) return null
  if (!pushEnabled && !hasStoredRecord) return null

  async function handleEnable() {
    if (!userId || busy !== 'idle') return
    setBusy('enabling')
    setFeedback(null)

    let prepared: Awaited<ReturnType<typeof prepareBrowserPushSubscription>> | null = null
    try {
      prepared = await prepareBrowserPushSubscription()
      const key =
        pendingEnableKey.current?.endpoint === prepared.input.endpoint
          ? pendingEnableKey.current.key
          : generateIdempotencyKey('push-sub')
      pendingEnableKey.current = { endpoint: prepared.input.endpoint, key }

      const created = await createPushSubscriptionApi(prepared.input, key)
      pendingEnableKey.current = null
      writeStoredPushRecord(userId, {
        subscriptionId: created.id,
        deviceId: created.deviceId,
        endpoint: prepared.input.endpoint,
        createdAt: created.createdAt,
      })
      await refreshState(userId)
    } catch (error) {
      if (error instanceof PushClientError) {
        if (error.reason === 'PERMISSION_DENIED') {
          await refreshState(userId)
          // Denied state renders its own permanent guidance; avoid duplicating it in Notice.
          setFeedback(null)
        } else {
          setFeedback(mapClientPushError(error))
        }
        return
      }

      if (error instanceof ApiHttpError) {
        if (error.status === 401) void verifySession(true)

        const retryable = error.network || (error.status >= 500 && error.body.code !== 'FEATURE_DISABLED')
        if (!retryable) {
          pendingEnableKey.current = null
          if (prepared?.createdFreshBrowserSub) {
            await prepared.subscription.unsubscribe().catch(() => undefined)
          }
        }
      }

      const copy = getApiErrorMessage(error, {
        overrides: PUSH_ERROR_OVERRIDES,
        fallback: ENABLE_FALLBACK,
      })
      if (copy) {
        setFeedback({ tone: 'error', title: copy.title, message: copy.message })
      }
      await refreshState(userId)
    } finally {
      setBusy('idle')
    }
  }

  async function handleDisable() {
    if (!userId || busy !== 'idle') return
    setBusy('disabling')
    setFeedback(null)

    const stored = snapshot?.storedRecord ?? null
    try {
      if (stored) {
        const key =
          pendingDisableKey.current?.subscriptionId === stored.subscriptionId
            ? pendingDisableKey.current.key
            : generateIdempotencyKey('push-unsub')
        pendingDisableKey.current = { subscriptionId: stored.subscriptionId, key }

        try {
          await deletePushSubscriptionApi(stored.subscriptionId, key)
        } catch (error) {
          // A 404 means the subscription is already gone on the server; finish local cleanup.
          if (!(error instanceof ApiHttpError && error.status === 404)) {
            throw error
          }
        }
        pendingDisableKey.current = null
      }

      await unsubscribeBrowserPush()
      clearStoredPushRecord(userId)
      await refreshState(userId)
    } catch (error) {
      if (error instanceof ApiHttpError) {
        if (error.status === 401) void verifySession(true)
        if (!error.network && error.status < 500) {
          pendingDisableKey.current = null
        }
      }
      const copy = getApiErrorMessage(error, { fallback: DISABLE_FALLBACK })
      if (copy) {
        setFeedback({ tone: 'error', title: copy.title, message: copy.message })
      }
    } finally {
      setBusy('idle')
    }
  }

  const isSubscribed = snapshot.status === 'subscribed'
  const isDenied = snapshot.status === 'denied'
  const isCleanupOnly = !pushEnabled && hasStoredRecord

  let iconName: 'bell' | 'bell-off' = 'bell'
  let iconClass = 'border-seat-line bg-raised text-lamp'
  let heading = 'Nhận thông báo khi có vé và nhắc suất chiếu'
  let description = 'Hiển thị trên thiết bị ngay cả khi đã đóng trang MEDI-CINE.'

  if (isDenied) {
    iconName = 'bell-off'
    iconClass = 'border-velvet/40 bg-velvet/10 text-velvet'
    heading = 'Trình duyệt đang chặn thông báo từ MEDI-CINE'
    description =
      'Mở biểu tượng ổ khoá cạnh thanh địa chỉ, chuyển Thông báo sang Cho phép rồi tải lại trang. Hộp thư bên dưới vẫn cập nhật bình thường.'
  } else if (isSubscribed || isCleanupOnly) {
    iconClass = 'border-moss/40 bg-moss/10 text-moss'
    heading = 'Thông báo trình duyệt'
    description = isCleanupOnly
      ? 'Tính năng thông báo đẩy đang tạm tắt. Bạn vẫn có thể huỷ đăng ký trên thiết bị này; hộp thư trong ứng dụng vẫn giữ nguyên.'
      : 'Đang hoạt động trên trình duyệt này. Tắt đi vẫn giữ nguyên hộp thư thông báo trong ứng dụng.'
  }

  return (
    <section
      id="push-banner"
      aria-label="Thông báo trình duyệt"
      className="mt-6 rounded-panel border border-aisle bg-wall px-4 py-3.5 sm:px-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className={`mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-control border ${iconClass}`}
          >
            <Icon name={iconName} className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-step-0 font-semibold text-screen">{heading}</p>
              {isSubscribed && !isCleanupOnly && (
                <span
                  id="push-status-badge"
                  className="inline-flex items-center gap-1.5 rounded-full border border-moss/40 bg-moss/10 px-2.5 py-0.5 text-caption font-semibold text-moss"
                >
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-moss" />
                  Đang bật
                </span>
              )}
            </div>
            <p className="mt-0.5 text-caption text-dust">{description}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:pl-3">
          {!isDenied && !isSubscribed && !isCleanupOnly && (
            <Button
              id="push-enable"
              size="sm"
              busy={busy === 'enabling'}
              busyLabel="Đang bật…"
              onClick={() => void handleEnable()}
            >
              Bật thông báo
            </Button>
          )}
          {(isSubscribed || isCleanupOnly || (isDenied && hasStoredRecord)) && (
            <Button
              id="push-disable"
              variant="secondary"
              size="sm"
              busy={busy === 'disabling'}
              busyLabel="Đang tắt…"
              onClick={() => void handleDisable()}
            >
              {isDenied ? 'Xoá đăng ký cũ' : 'Tắt trên thiết bị này'}
            </Button>
          )}
        </div>
      </div>

      {feedback && (
        <Notice className="mt-3" tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Notice>
      )}
    </section>
  )
}
