import { useCallback, useEffect, useState } from 'react'
import { cancelShowtimeApi, getAdminShowtimeApi, getCancellationImpactApi } from '../../../api/adminShowtimes'
import { CancellationImpactDialog } from './CancellationImpactDialog'
import type { CancellationImpact, Showtime } from '../../../types/api'
import { describeShowtimeError, type ErrorBanner } from './errors'

const CANCELLATION_POLL_MS = 5_000
const CANCELLATION_POLL_LIMIT_MS = 120_000

export interface Feedback { tone: 'success' | 'error'; title: string; message: string }

export function useCancellation(refresh: () => void, setFeedback: React.Dispatch<React.SetStateAction<Feedback | null>>) {
  // Cancellation modal state
  const [impactLoadingId, setImpactLoadingId] = useState<string | null>(null)
  const [cancelTarget, setCancelTarget] = useState<Showtime | null>(null)
  const [cancelImpact, setCancelImpact] = useState<CancellationImpact | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelError, setCancelError] = useState<ErrorBanner | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [cancellationPoll, setCancellationPoll] = useState<{ id: string; immediate?: boolean } | null>(null)
  const [cancellationAnnouncement, setCancellationAnnouncement] = useState('')

  useEffect(() => {
    if (!cancellationPoll) return
    const { id } = cancellationPoll
    const controller = new AbortController()
    const deadlineAt = Date.now() + CANCELLATION_POLL_LIMIT_MS
    let timer: number | undefined
    const stop = () => {
      controller.abort()
      window.clearTimeout(timer)
      window.clearTimeout(deadline)
    }
    const finish = () => {
      stop()
      setCancellationPoll((current) => current === cancellationPoll ? null : current)
    }
    const deadline = window.setTimeout(finish, CANCELLATION_POLL_LIMIT_MS)

    async function poll() {
      if (controller.signal.aborted) return
      if (Date.now() >= deadlineAt) {
        finish()
        return
      }
      try {
        const latest = await getAdminShowtimeApi(id, controller.signal)
        if (controller.signal.aborted) return
        if (latest.cancellationStatus === 'COMPLETED') {
          refresh()
          setFeedback((prev) => prev?.title === 'Đã huỷ suất chiếu' ? null : prev)
          setCancellationAnnouncement('Đã huỷ xong suất chiếu.')
          finish()
          return
        }
      } catch {
        // A temporary status-check failure can be retried until the same deadline.
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), CANCELLATION_POLL_MS)
    }

    if (cancellationPoll.immediate) void poll()
    else timer = window.setTimeout(() => void poll(), CANCELLATION_POLL_MS)
    return stop
  }, [cancellationPoll, refresh, setFeedback])

  const checkCancellationAgain = useCallback((id: string) => {
    setCancellationAnnouncement('')
    setCancellationPoll((current) => current?.id === id ? current : { id, immediate: true })
  }, [])

  const openCancelFlow = useCallback(async (showtime: Showtime) => {
    setCancellationPoll((current) => current?.id === showtime.id ? current : null)
    setFeedback(null)
    setCancelError(null)
    setImpactLoadingId(showtime.id)
    try {
      const impact = await getCancellationImpactApi(showtime.id)
      setCancelTarget(showtime)
      setCancelImpact(impact)
      setCancelReason('')
    } catch (err: unknown) {
      const desc = describeShowtimeError(err)
      setFeedback({ tone: 'error', title: desc.title, message: desc.message })
    } finally {
      setImpactLoadingId(null)
    }
  }, [setFeedback])

  const refreshCancellationImpact = async () => {
    if (!cancelTarget) return
    setImpactLoadingId(cancelTarget.id)
    setCancelError(null)
    try {
      const impact = await getCancellationImpactApi(cancelTarget.id)
      setCancelImpact(impact)
    } catch (err: unknown) {
      setCancelError(describeShowtimeError(err))
    } finally {
      setImpactLoadingId(null)
    }
  }

  const handleConfirmCancel = async () => {
    if (!cancelTarget || !cancelImpact) return
    const reason = cancelReason.trim()
    if (!reason || reason.length > 500) {
      setCancelError({
        code: 'VALIDATION_ERROR',
        title: 'Cần nhập lý do huỷ suất chiếu',
        message: 'Nhập lý do huỷ từ 1 đến 500 ký tự.',
        validation: true,
        fields: { reason: 'Nhập lý do huỷ từ 1 đến 500 ký tự.' },
      })
      return
    }
    setCancelling(true)
    setCancelError(null)
    try {
      const cancelled = await cancelShowtimeApi(cancelTarget.id, {
        expectedVersion: cancelImpact.version,
        impactToken: cancelImpact.impactToken,
        confirm: true,
        reason,
      })
      refresh()
      setCancelTarget(null)
      setCancelImpact(null)
      setCancelReason('')
      setCancellationAnnouncement('')
      if (cancelled.cancellationStatus === 'PROCESSING') {
        setCancellationPoll({ id: cancelled.id })
      }
      setFeedback({
        tone: 'success',
        title: 'Đã huỷ suất chiếu',
        message: cancelled.cancellationStatus === 'PROCESSING'
          ? 'Hệ thống đang giải phóng ghế và xử lý vé của khách.'
          : 'Danh sách lịch chiếu đã được cập nhật.',
      })
    } catch (err: unknown) {
      setCancelError(describeShowtimeError(err))
    } finally {
      setCancelling(false)
    }
  }

  return {
    openCancelFlow, impactLoadingId, checkCancellationAgain, polling: cancellationPoll?.id,
    dialog: (movieTitle: string, roomName: string) => (
      <>
        <p role="status" aria-atomic="true" className="sr-only">{cancellationAnnouncement}</p>
        <CancellationImpactDialog movieTitle={movieTitle} roomName={roomName}
          showtime={cancelTarget}
          impact={cancelImpact}
          reason={cancelReason}
          error={cancelError}
          busy={cancelling}
          refreshingImpact={cancelTarget !== null && impactLoadingId === cancelTarget.id}
          onReasonChange={setCancelReason}
          onRefreshImpact={() => void refreshCancellationImpact()}
          onCancel={() => {
            if (cancelling) return
            setCancelTarget(null)
            setCancelImpact(null)
            setCancelError(null)
            setCancelReason('')
          }}
          onConfirm={() => void handleConfirmCancel()}
        />
      </>
    ),
    cancelTarget,
  }
}
