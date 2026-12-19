import { useEffect, useState } from 'react'
import { loadSchedule } from '../../../api/adminShowtimes'
import { dateKey, formatTime } from '../../../lib/format'
import type { Showtime, ShowtimeStatus } from '../../../types/api'
import { describeShowtimeError } from './errors'

export const prices = { WEEKDAY: 'Ngày thường', WEEKEND: 'Cuối tuần', EARLY: 'Suất sớm' }
export type Phase = ShowtimeStatus | 'PLAYING'
export const labels: Record<Phase, string> = {
  DRAFT: 'Bản nháp', ACTIVE: 'Đang mở bán', PLAYING: 'Đang chiếu', COMPLETED: 'Đã kết thúc', CANCELLED: 'Đã huỷ',
}
export const minute = 60_000
export const day = 1440 * minute
export const instant = (date: string, time = '00:00') => `${date}T${time}:00+07:00`
export const midnight = (date: string) => Date.parse(instant(date))
export const shiftDate = (date: string, days: number) => dateKey(new Date(midnight(date) + days * day))
export function monday(date: string) {
  return shiftDate(date, -((new Date(date).getUTCDay() + 6) % 7))
}
export function phase(s: Showtime, now: number): Phase {
  if (s.status !== 'ACTIVE') return s.status
  if (Date.parse(s.endsAt) <= now) return 'COMPLETED'
  return Date.parse(s.startsAt) <= now ? 'PLAYING' : 'ACTIVE'
}
export const editable = (s: Showtime, now: number) =>
  (s.status === 'DRAFT' || s.status === 'ACTIVE') && Date.parse(s.startsAt) > now

export function timeOn(iso: string, date: string) {
  const diff = (midnight(dateKey(iso)) - midnight(date)) / day
  return formatTime(iso) + (diff ? ` (${diff > 0 ? '+' : ''}${diff})` : '')
}

export type Schedule = Awaited<ReturnType<typeof loadSchedule>>

// A partial page cannot establish a free slot. Publish the window only once all pages arrive.
export function useSchedule(start: string | null, days: number, attempt: number) {
  const key = `${start}:${days}:${attempt}`
  const [result, setResult] = useState<{ key: string; data?: Schedule; error?: string }>()
  useEffect(() => {
    if (start === null) return
    const controller = new AbortController()
    loadSchedule(start, days, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ key, data })
    }).catch((e) => {
      if (!controller.signal.aborted) setResult({ key, error: describeShowtimeError(e).message })
    })
    return () => controller.abort()
  }, [key, start, days])
  return result?.key === key ? result : undefined
}
