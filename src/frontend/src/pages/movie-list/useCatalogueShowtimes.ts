import { useEffect, useState } from 'react'
import { listShowtimesApi } from '../../api/discovery'
import type { Showtime } from '../../types/api'

/** Catalogue schedule data: fetch only with active filters, following every cursor page. */
export function useCatalogueShowtimes(enabled: boolean, date: string, attempt: number) {
  const key = `${date}|${attempt}`
  const [result, setResult] = useState<{ key: string; items: Showtime[] | null } | null>(null)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    async function load() {
      const items = new Map<string, Showtime>()
      const cursors = new Set<string>()
      let cursor: string | null = null
      do {
        const page = await listShowtimesApi({ date: date || undefined, limit: 100, cursor }, controller.signal)
        page.items.forEach((item) => items.set(item.id, item))
        cursor = page.nextCursor
        if (cursor && cursors.has(cursor)) throw new Error('Repeated showtime cursor')
        if (cursor) cursors.add(cursor)
      } while (cursor)
      if (!controller.signal.aborted) setResult({ key, items: [...items.values()] })
    }
    load().catch(() => {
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
