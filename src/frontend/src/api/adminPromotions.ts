import type { CursorPage, Promotion } from '../types/api'
import { apiRequest } from './client'

const path = '/admin/promotions'
export type PromotionInput = Omit<Promotion, 'id' | 'version'>
type PromotionUpdate = Partial<PromotionInput> & { expectedVersion: number }

export async function collectPages<T>(read: (cursor: string | null) => Promise<CursorPage<T>>) {
  const items: T[] = []
  let cursor: string | null = null
  do {
    const page: CursorPage<T> = await read(cursor)
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

export function listAdminPromotions(signal?: AbortSignal) {
  return collectPages((cursor) => apiRequest<CursorPage<Promotion>>(path, { query: { limit: 100, cursor }, signal }))
}

export function getAdminPromotion(id: string) {
  return apiRequest<Promotion>(`${path}/${encodeURIComponent(id)}`)
}

export function createPromotion(input: PromotionInput, idempotencyKey: string) {
  return apiRequest<Promotion>(path, { method: 'POST', body: input, idempotencyKey })
}

export function updatePromotion(id: string, body: PromotionUpdate, idempotencyKey: string) {
  return apiRequest<Promotion>(`${path}/${encodeURIComponent(id)}`, { method: 'PATCH', body, idempotencyKey })
}
