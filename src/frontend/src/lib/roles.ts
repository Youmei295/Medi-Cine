import type { Role } from '../types/api'

export function defaultRouteForRole(role: Role): string {
  if (role === 'ADMIN') return '/admin'
  if (role === 'STAFF') return '/staff/check-in'
  return '/'
}
