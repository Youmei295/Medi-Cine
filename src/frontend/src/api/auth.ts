import type { Capabilities, Session, SessionInfo, User } from '../types/api'
import { apiRequest } from './client'

export function getCapabilities(signal?: AbortSignal): Promise<Capabilities> {
  return apiRequest<Capabilities>('/capabilities', { signal })
}

export function loginApi(email: string, password: string): Promise<Session> {
  return apiRequest<Session>('/auth/sessions', {
    method: 'POST',
    body: { email: email.trim(), password },
    token: null,
  })
}

export function registerCustomerApi(
  body: { displayName: string; email: string; password: string },
  idempotencyKey: string,
): Promise<User> {
  return apiRequest('/auth/registrations', { method: 'POST', body, idempotencyKey, token: null })
}

export function getSessionApi(token?: string | null, signal?: AbortSignal): Promise<SessionInfo> {
  return apiRequest<SessionInfo>('/auth/session', { token, signal })
}

/** Revokes the token on the server. Pass the token explicitly when the client has already forgotten it. */
export function logoutApi(token?: string | null): Promise<void> {
  return apiRequest<void>('/auth/session', { method: 'DELETE', token })
}
