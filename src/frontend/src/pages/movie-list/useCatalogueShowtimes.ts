import { useEffect, useState } from 'react'
import { listAllShowtimesApi } from '../../api/discovery'
import type { Showtime } from '../../types/api'

/** Catalogue schedule data: fetched only with an active filter, one day at a time when a date is picked. */
export function useCatalogueShowtimes(enabled: boolean, date: string, attempt: number) {
  const key = `${date}|${attempt}`
  const [result, setResult] = useState<{ key: string; items: Showtime[] | null } | null>(null)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    listAllShowtimesApi({ date: date || undefined }, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setResult({ key, items })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key, items: null })
      })
    return () => controller.abort()
  }, [enabled, date, attempt, key])
  const current = result?.key === key ? result : null
  return {
    loading: enabled && !current,
    failed: enabled && current?.items === null,
    items: enabled ? current?.items ?? [] : [],
  }
}
