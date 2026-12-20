import type { ApiError } from '../types/api'

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '/api/v1'

type TokenGetter = () => string | null
type RefreshHandler = () => Promise<string | null>

let getAccessToken: TokenGetter = () => null
let refreshAccessToken: RefreshHandler | null = null
let inflightRefresh: Promise<string | null> | null = null

/** Registered once by SessionProvider so ApiClient attaches Bearer tokens from memory (ADR-01). */
export function setAccessTokenProvider(getter: TokenGetter) {
  getAccessToken = getter
}

/** Registered once by SessionProvider to silently rotate an expired access token via HttpOnly cookie. */
export function setUnauthorizedRefreshHandler(handler: RefreshHandler | null) {
  refreshAccessToken = handler
}

async function runSingleFlightRefresh(): Promise<string | null> {
  if (!refreshAccessToken) return null
  if (!inflightRefresh) {
    inflightRefresh = refreshAccessToken().finally(() => {
      inflightRefresh = null
    })
  }
  return inflightRefresh
}

export class ApiHttpError extends Error {
  readonly status: number
  readonly body: ApiError
  readonly requestId: string
  readonly retryAfterSeconds: number | null
  /** True when no HTTP response arrived (offline, aborted, timed out): the server outcome is unknown. */
  readonly network: boolean

  constructor(status: number, body: ApiError, retryAfterSeconds: number | null = null, network = false) {
    super(`${status} ${body.code}: ${body.message}`)
    this.name = 'ApiHttpError'
    this.status = status
    this.body = body
    this.requestId = body.requestId
    this.retryAfterSeconds = retryAfterSeconds ?? body.context?.retryAfterSeconds ?? null
    this.network = network
  }
}

/** Opaque key matching OpenAPI Idempotency-Key pattern (16..=128 printable ASCII chars). */
export function generateIdempotencyKey(prefix = 'mc'): string {
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
  return `${prefix}_${id}`
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Record<string, string | number | boolean | null | undefined>
  idempotencyKey?: string
  /** Explicit token override (e.g. session check right after login). */
  token?: string | null
  /** Additional request headers (e.g. CSRF marker header on cookie-authenticated endpoints). */
  headers?: Record<string, string>
  /** Disables automatic single-flight token refresh on 401. */
  skipAuthRefresh?: boolean
  signal?: AbortSignal
}

export function buildUrl(path: string, query?: RequestOptions['query']): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  const url = `${API_BASE}${cleanPath}`
  if (!query) return url
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v))
  }
  const qs = params.toString()
  return qs ? `${url}?${qs}` : url
}

function buildHeaders(options: RequestOptions, includeJsonContentType: boolean): Headers {
  const headers = new Headers()
  headers.set('Accept', 'application/json')
  if (includeJsonContentType) headers.set('Content-Type', 'application/json')
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      headers.set(k, v)
    }
  }
  const token = options.token !== undefined ? options.token : getAccessToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey)
  return headers
}

async function parseErrorResponse(res: Response): Promise<ApiHttpError> {
  const retryHeader = res.headers.get('Retry-After')
  const retryAfter = retryHeader && /^\d+$/.test(retryHeader.trim()) ? Number(retryHeader.trim()) : null
  const headerReqId = res.headers.get('X-Request-Id') ?? `req_client_${Date.now()}`

  try {
    const data = (await res.json()) as Partial<ApiError>
    const body: ApiError = {
      code: data.code ?? (res.status === 503 ? 'SERVICE_UNAVAILABLE' : 'HTTP_ERROR'),
      message: data.message ?? res.statusText ?? 'Không thể xử lý yêu cầu.',
      details: Array.isArray(data.details) ? data.details : [],
      requestId: data.requestId ?? headerReqId,
      context: data.context,
    }
    return new ApiHttpError(res.status, body, retryAfter)
  } catch {
    return new ApiHttpError(
      res.status,
      {
        code: res.status === 503 ? 'SERVICE_UNAVAILABLE' : 'HTTP_ERROR',
        message: 'Máy chủ không trả về dữ liệu hợp lệ.',
        details: [],
        requestId: headerReqId,
      },
      retryAfter,
    )
  }
}

function networkError(): ApiHttpError {
  return new ApiHttpError(503, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Không kết nối được tới máy chủ. Kiểm tra kết nối mạng rồi thử lại.',
    details: [],
    requestId: `req_offline_${Date.now()}`,
  }, null, true)
}

function canAttemptRefresh(path: string, options: RequestOptions): boolean {
  if (options.skipAuthRefresh) return false
  if (path.startsWith('/auth/sessions')) return false
  if (options.token === null) return false
  return refreshAccessToken !== null
}

async function fetchWithRefresh(
  url: string,
  path: string,
  init: (options: RequestOptions) => RequestInit,
  options: RequestOptions,
): Promise<Response> {
  let res: Response
  try {
    res = await fetch(url, init(options))
  } catch {
    throw networkError()
  }

  if (res.status === 401 && canAttemptRefresh(path, options)) {
    const nextToken = await runSingleFlightRefresh()
    if (nextToken) {
      try {
        res = await fetch(url, init({ ...options, token: nextToken, skipAuthRefresh: true }))
      } catch {
        throw networkError()
      }
    }
  }

  return res
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const hasBody = options.body !== undefined
  const res = await fetchWithRefresh(
    buildUrl(path, options.query),
    path,
    (opts) => ({
      method,
      credentials: 'same-origin',
      headers: buildHeaders(opts, hasBody),
      body: hasBody ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    }),
    options,
  )

  if (!res.ok) throw await parseErrorResponse(res)
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** Exposes status, retry hints and the server clock for time-sensitive reads. */
export async function apiRequestWithMeta<T>(
  path: string,
  options: RequestOptions = {},
): Promise<{ status: number; data: T; retryAfterSeconds: number | null; requestId: string | null; serverDate: string | null }> {
  const method = options.method ?? 'GET'
  const hasBody = options.body !== undefined
  const res = await fetchWithRefresh(
    buildUrl(path, options.query),
    path,
    (opts) => ({
      method,
      credentials: 'same-origin',
      headers: buildHeaders(opts, hasBody),
      body: hasBody ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    }),
    options,
  )

  if (!res.ok) throw await parseErrorResponse(res)
  const retryHeader = res.headers.get('Retry-After')
  const retryAfterSeconds = retryHeader && /^\d+$/.test(retryHeader.trim()) ? Number(retryHeader.trim()) : null
  const data = res.status === 204 ? (undefined as T) : ((await res.json()) as T)
  return {
    status: res.status,
    data,
    retryAfterSeconds,
    requestId: res.headers.get('X-Request-Id'),
    serverDate: res.headers.get('Date'),
  }
}

/** Fetches binary responses (QR PNG, PDF e-ticket) with Bearer auth attached. */
export async function apiBlob(path: string, accept: string, signal?: AbortSignal): Promise<Blob> {
  const options: RequestOptions = { signal }
  const res = await fetchWithRefresh(
    buildUrl(path),
    path,
    (opts) => {
      const headers = buildHeaders(opts, false)
      headers.set('Accept', accept)
      return { method: 'GET', credentials: 'same-origin', headers, signal: opts.signal }
    },
    options,
  )
  if (!res.ok) throw await parseErrorResponse(res)
  return await res.blob()
}
