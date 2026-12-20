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

export function refreshSessionApi(signal?: AbortSignal): Promise<Session> {
  return apiRequest<Session>('/auth/sessions/refresh', {
    method: 'POST',
    token: null,
    headers: { 'X-Requested-With': 'fetch' },
    skipAuthRefresh: true,
    signal,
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

/** Revokes the token and refresh cookie family on the server. */
export function logoutApi(token?: string | null): Promise<void> {
  return apiRequest<void>('/auth/session', { method: 'DELETE', token, skipAuthRefresh: true })
}

/** Own profile (operationId: getProfile). CUSTOMER only: STAFF/ADMIN get 403 ROLE_FORBIDDEN. */
export function getProfileApi(signal?: AbortSignal): Promise<User> {
  return apiRequest<User>('/me/profile', { signal })
}

/** Changes the display name, 1..100 characters (operationId: updateProfile, ProfileInput). */
export function updateProfileApi(displayName: string, idempotencyKey: string): Promise<User> {
  return apiRequest<User>('/me/profile', { method: 'PATCH', body: { displayName }, idempotencyKey })
}

/**
 * Changes the password (operationId: updateCredentials, CredentialInput: new password 12..128).
 * 204 on success, and the server revokes every session and refresh token of the account.
 * A wrong current password is 401 INVALID_CREDENTIALS: not a lost session.
 */
export function updateCredentialsApi(
  body: { currentPassword: string; newPassword: string },
  idempotencyKey: string,
): Promise<void> {
  return apiRequest<void>('/me/credentials', { method: 'PUT', body, idempotencyKey, skipAuthRefresh: true })
}
