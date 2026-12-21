import type { Id, PushSubscriptionInput, PushSubscriptionRecord } from '../types/api'
import { apiRequest } from './client'

const pushPath = '/me/push-subscriptions'

/** Registers or updates a browser Web Push subscription (operationId: createPushSubscription). */
export function createPushSubscriptionApi(
  body: PushSubscriptionInput,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<PushSubscriptionRecord> {
  return apiRequest<PushSubscriptionRecord>(pushPath, {
    method: 'POST',
    body,
    idempotencyKey,
    signal,
  })
}

/** Deactivates a customer's Web Push subscription (operationId: deletePushSubscription). */
export function deletePushSubscriptionApi(
  subscriptionId: Id,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<void> {
  return apiRequest<void>(`${pushPath}/${encodeURIComponent(subscriptionId)}`, {
    method: 'DELETE',
    idempotencyKey,
    signal,
  })
}
