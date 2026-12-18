import type { Showtime } from '../types/api'
import { dateKey, formatTime } from './format'

export const TIME_SLOTS = [
  { value: 'morning', label: 'Sáng (00:00–11:59)' },
  { value: 'afternoon', label: 'Chiều (12:00–17:59)' },
  { value: 'evening', label: 'Tối (18:00–23:59)' },
] as const
export type TimeSlot = typeof TIME_SLOTS[number]['value'] | ''

export function readTimeSlot(value: string | null): TimeSlot {
  return TIME_SLOTS.find((slot) => slot.value === value)?.value ?? ''
}

export function readShowDate(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : ''
}

/** The nearest Vietnam day whose part of the day is not over: today, or tomorrow once it has passed. */
export function nearestDayWith(time: TimeSlot, now = Date.now()): string {
  const hour = Number(formatTime(new Date(now).toISOString()).slice(0, 2))
  const over = (time === 'morning' && hour >= 12) || (time === 'afternoon' && hour >= 18)
  return dateKey(new Date(over ? now + 86_400_000 : now))
}

/** All boundaries use Vietnam time, independently of the browser's timezone. */
export function matchesShowtime(showtime: Showtime, date: string, time: TimeSlot, formats: readonly string[] = []) {
  if (showtime.status !== 'ACTIVE') return false
  if (date && dateKey(showtime.startsAt) !== date) return false
  if (formats.length && !formats.includes(showtime.format)) return false
  const hour = Number(formatTime(showtime.startsAt).slice(0, 2))
  return !time || (time === 'morning' ? hour < 12 : time === 'afternoon' ? hour >= 12 && hour < 18 : hour >= 18)
}
