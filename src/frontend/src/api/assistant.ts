import type { AssistantAnswer, AssistantInput } from '../types/api'
import { apiRequest } from './client'

/**
 * Public read-only AI discovery endpoint (UC17, operationId: askAssistant).
 * Explicitly sets `token: null` so customer/staff/admin session tokens are never
 * forwarded on this public discovery route.
 */
export function askAssistantApi(input: AssistantInput, signal?: AbortSignal): Promise<AssistantAnswer> {
  return apiRequest<AssistantAnswer>('/assistant/queries', {
    method: 'POST',
    body: { query: input.query.trim() },
    token: null,
    signal,
  })
}
