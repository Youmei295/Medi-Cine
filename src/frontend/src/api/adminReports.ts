import type { Id, PaymentStatus, Report, ReportGroupBy } from '../types/api'
import { apiRequest } from './client'

// UC13: getDashboard and getReport share one query shape and one formula on the backend.
export interface ReportQuery {
  /** RFC 3339 instants; the range is [from, to) and at most 366 days. */
  from: string
  to: string
  movieId?: Id
  roomId?: Id
  showtimeId?: Id
  groupBy?: ReportGroupBy
}

function reportQuery(query: ReportQuery) {
  return {
    from: query.from,
    to: query.to,
    movieId: query.movieId,
    roomId: query.roomId,
    showtimeId: query.showtimeId,
    groupBy: query.groupBy,
  }
}

export function getDashboard(query: ReportQuery, signal?: AbortSignal): Promise<Report> {
  return apiRequest<Report>('/admin/dashboard', { query: reportQuery(query), signal })
}

export function getReport(query: ReportQuery, signal?: AbortSignal): Promise<Report> {
  return apiRequest<Report>('/admin/reports', { query: reportQuery(query), signal })
}

export interface AdminPayment {
  id: Id
  bookingId: Id
  status: PaymentStatus
  amount: number
  verificationStatus: 'UNVERIFIED' | 'VERIFIED' | 'CONFLICT'
  reconciliationStatus: 'NONE' | 'REQUIRED' | 'IN_PROGRESS' | 'RESOLVED'
  refundStatus?: 'NONE' | 'AWAITING_APPROVAL' | 'PENDING' | 'REFUNDED' | 'FAILED'
  refundedAmount?: number
  /** Why reconciliation was resolved; null until an admin or the system records one. */
  resolutionReason: string | null
}

export function getAdminPayment(id: Id, signal?: AbortSignal) {
  return apiRequest<AdminPayment>(`/admin/payments/${encodeURIComponent(id)}`, { signal })
}
