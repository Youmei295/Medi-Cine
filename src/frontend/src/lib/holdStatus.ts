import type { Hold } from '../types/api'

/**
 * The hold is ACTIVE and, by the server's own clock in the same answer, still before its
 * deadline. remainingSeconds is truncated by the backend (0 during the last second), so it
 * cannot decide this; the page countdown handles the remaining fraction.
 */
export function holdLive(h: Hold): boolean {
  const now = Date.parse(h.serverTime)
  const end = Date.parse(h.expiresAt)
  return h.status === 'ACTIVE' && !Number.isNaN(now) && !Number.isNaN(end) && now < end
}
