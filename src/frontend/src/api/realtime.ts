import type { SeatMap, SeatState } from '../types/api'
import { ApiHttpError, buildUrl, generateIdempotencyKey } from './client'

const PROTOCOL = 'medi-cine.seats.v1'
const POLL_MS = 5000
const HEARTBEAT_MS = 15000
const HANDSHAKE_MS = 10000
const MAX_REPLAY = 256

interface SeatStreamOptions {
  getMap: () => SeatMap
  updateMap: (map: SeatMap) => void
  refresh: (signal: AbortSignal) => Promise<void>
  onClosed: () => void
  onResync: (pending: boolean) => void
}

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseMessage(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string') return null
  try {
    const message: unknown = JSON.parse(data)
    return message && typeof message === 'object' && !Array.isArray(message)
      ? message as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function applyChanges(map: SeatMap, changes: unknown, version: number): SeatMap | null {
  if (!Array.isArray(changes) || changes.length === 0) return null
  const states = new Map<string, SeatState>()
  for (const change of changes) {
    if (!change || typeof change.seatId !== 'string' ||
        !['AVAILABLE', 'HELD', 'SOLD'].includes(change.state) || states.has(change.seatId)) return null
    states.set(change.seatId, change.state)
  }
  const seats = map.seats.map((seat) => {
    const state = states.get(seat.seatId)
    if (!state || seat.operationalStatus !== 'ACTIVE') return seat
    states.delete(seat.seatId)
    return { ...seat, state }
  })
  return states.size ? null : { ...map, version, seats }
}

/** Starts one read-only stream and returns its cleanup function. */
export function startSeatRealtime(options: SeatStreamOptions): () => void {
  const url = new URL(buildUrl('/realtime/seats'), window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const enabled = import.meta.env.VITE_SEAT_REALTIME_ENABLED !== 'false' && typeof WebSocket !== 'undefined'
  let stopped = false
  let socket: WebSocket | null = null
  let retry: number | undefined
  let heartbeat: number | undefined
  let handshake: number | undefined
  let rest: AbortController | null = null
  let failures = 0
  let live = false
  let needsSnapshot = false

  function disconnect() {
    const previous = socket
    socket = null
    live = false
    window.clearInterval(heartbeat)
    window.clearTimeout(handshake)
    previous?.close()
  }

  function stop() {
    stopped = true
    disconnect()
    window.clearTimeout(retry)
    window.clearInterval(poll)
    rest?.abort()
  }

  function closed() {
    stop()
    options.onClosed()
  }

  async function refresh() {
    if (stopped || rest) return
    const controller = new AbortController()
    rest = controller
    const timeout = window.setTimeout(() => controller.abort(), HANDSHAKE_MS)
    try {
      await options.refresh(controller.signal)
      if (stopped || controller.signal.aborted) return
      needsSnapshot = false
      options.onResync(false)
    } catch (error) {
      if (!controller.signal.aborted && error instanceof ApiHttpError && error.status === 404) closed()
    } finally {
      window.clearTimeout(timeout)
      if (rest === controller) rest = null
    }
  }

  function reconnect(retryAfterSeconds = 0) {
    disconnect()
    if (stopped || !enabled) return
    const delay = Math.min(30000, 1000 * 2 ** Math.min(failures++, 5) * (1 + Math.random() * 0.25))
    window.clearTimeout(retry)
    retry = window.setTimeout(connect, Math.max(delay, retryAfterSeconds * 1000))
  }

  function resync() {
    needsSnapshot = true
    options.onResync(true)
    reconnect()
    rest?.abort()
    rest = null
    void refresh()
  }

  function connect() {
    if (stopped) return
    if (needsSnapshot) {
      void refresh()
      reconnect()
      return
    }

    let current: WebSocket
    try {
      current = new WebSocket(url, PROTOCOL)
    } catch {
      reconnect()
      return
    }
    socket = current
    const buffered: Record<string, unknown>[] = []
    const requestId = generateIdempotencyKey('seats')
    let subscribed = false
    let throughVersion = 0
    let pingId = ''
    let lastPong = Date.now()

    function caughtUp() {
      if (options.getMap().version < throughVersion) return
      window.clearTimeout(handshake)
      failures = 0
      live = true
    }

    function applyEvent(message: Record<string, unknown>) {
      const map = options.getMap()
      const { version } = message
      if (message.streamEpoch !== map.streamEpoch || !isVersion(version)) return resync()
      // A cancellation can carry the current inventory version.
      if (message.type === 'showtime_closed') {
        if (version >= map.version) closed()
        return
      }
      if (version <= map.version) return
      const next = version === map.version + 1 && applyChanges(map, message.changes, version)
      if (!next) return resync()
      options.updateMap(next)
      caughtUp()
    }

    handshake = window.setTimeout(() => {
      if (!live) resync()
    }, HANDSHAKE_MS)
    current.onopen = () => {
      if (socket !== current) return
      if (current.protocol !== PROTOCOL) return reconnect()
      const { showtimeId, streamEpoch, version } = options.getMap()
      current.send(JSON.stringify({ type: 'subscribe', requestId, showtimeId, streamEpoch, afterVersion: version }))
      lastPong = Date.now()
      heartbeat = window.setInterval(() => {
        if (Date.now() - lastPong >= HEARTBEAT_MS * 3) return reconnect()
        pingId = generateIdempotencyKey('ping')
        current.send(JSON.stringify({ type: 'ping', requestId: pingId }))
      }, HEARTBEAT_MS)
    }
    current.onmessage = ({ data }) => {
      if (socket !== current) return
      const message = parseMessage(data)
      if (!message) return resync()
      if (message.type === 'pong') {
        if (message.requestId === pingId) lastPong = Date.now()
        return
      }
      if (message.type === 'error') {
        if (message.code === 'SHOWTIME_UNAVAILABLE') return closed()
        const delay = message.retryAfterSeconds
        return reconnect(isVersion(delay) ? delay : 0)
      }
      const map = options.getMap()
      if (message.showtimeId !== map.showtimeId) return
      if (message.type === 'resync_required') return resync()
      if (message.type === 'subscribed') {
        if (message.requestId !== requestId) return
        if (message.streamEpoch !== map.streamEpoch || !isVersion(message.throughVersion)) return resync()
        subscribed = true
        throughVersion = message.throughVersion
        for (const pending of buffered) {
          applyEvent(pending)
          if (socket !== current) return
        }
        buffered.length = 0
        caughtUp()
        return
      }
      if (message.type !== 'seat_state_changed' && message.type !== 'showtime_closed') return
      if (subscribed) return applyEvent(message)
      if (buffered.length >= MAX_REPLAY) return resync()
      buffered.push(message)
    }
    current.onclose = current.onerror = () => {
      if (socket === current) reconnect()
    }
  }

  const poll = window.setInterval(() => {
    if (!live) void refresh()
  }, POLL_MS)
  if (enabled) connect()
  return stop
}
