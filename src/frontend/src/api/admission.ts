import type {
  Admission,
  AdmissionConfirmInput,
  AdmissionInput,
  AdmissionPreview,
  CursorPage,
  Id,
  ScreenFormat,
  Showtime,
  TicketLookup,
  TicketLookupInput,
} from '../types/api'
import { apiRequest, apiRequestWithMeta, generateIdempotencyKey } from './client'

export interface ListAdmissionShowtimesParams {
  limit?: number
  cursor?: string | null
  movieId?: Id
  roomId?: Id
  date?: string
  format?: ScreenFormat
}

export interface ConfirmAdmissionResult {
  admission: Admission
  status: number
  replayed: boolean
  requestId: string | null
}

const OPAQUE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/

/** Validates opaque ticket/showtime IDs matching OpenAPI `Id` pattern. */
export function isValidOpaqueId(value: string): boolean {
  return OPAQUE_ID_PATTERN.test(value)
}

/** Generates a valid attemptId matching `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`. */
export function generateAdmissionAttemptId(): Id {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
  return `att_${suffix}`
}

/** Staff showtime list including CANCELLED showtimes (UC12, operationId: listAdmissionShowtimes). */
export function listAdmissionShowtimesApi(
  params: ListAdmissionShowtimesParams = {},
  signal?: AbortSignal,
): Promise<CursorPage<Showtime>> {
  return apiRequest<CursorPage<Showtime>>('/staff/showtimes', {
    query: {
      limit: params.limit,
      cursor: params.cursor ?? undefined,
      movieId: params.movieId || undefined,
      roomId: params.roomId || undefined,
      date: params.date || undefined,
      format: params.format,
    },
    signal,
  })
}

/** Read-only manual ticket lookup (UC19, operationId: lookupTicket). */
export function lookupTicketApi(input: TicketLookupInput, signal?: AbortSignal): Promise<TicketLookup> {
  return apiRequest<TicketLookup>('/staff/ticket-lookups', {
    method: 'POST',
    body: input,
    signal,
  })
}

/** Read-only admission eligibility preview (UC12, operationId: previewAdmission). */
export function previewAdmissionApi(input: AdmissionInput, signal?: AbortSignal): Promise<AdmissionPreview> {
  return apiRequest<AdmissionPreview>('/staff/admission-validations', {
    method: 'POST',
    body: input,
    signal,
  })
}

/**
 * Atomic admission confirmation (UC12, operationId: confirmAdmission).
 * Returns HTTP status (201 Created vs 200 OK replay) so callers distinguish new admissions from retries.
 */
export async function confirmAdmissionApi(
  input: AdmissionConfirmInput,
  idempotencyKey?: string,
  signal?: AbortSignal,
): Promise<ConfirmAdmissionResult> {
  const res = await apiRequestWithMeta<Admission>('/staff/admissions', {
    method: 'POST',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('admission'),
    signal,
  })
  return {
    admission: res.data,
    status: res.status,
    replayed: res.status === 200,
    requestId: res.requestId,
  }
}
