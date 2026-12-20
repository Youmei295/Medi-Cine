import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { buildUrl } from '../api/client'
import type { Id, SeatMap, SeatState } from '../types/api'

// Live seat states for one showtime (UC02 §2.3; docs/api/STATE_AND_EVENTS.md "WSS seat stream";
// src/backend/src/realtime/seats.rs). The stream only speeds up what the customer sees: the REST
// snapshot and the hold response stay the authority (D4), so a gap or doubt means "reload".

const PROTOCOL = 'medi-cine.seats.v1'
const POLL_MS = 15_000 // 15 s, then 30 and 60 s while the server does not answer
const PING_MS = 25_000
const HANDSHAKE_TIMEOUT_MS = 10_000
const PONG_TIMEOUT_MS = 2 * PING_MS
const MAX_BACKOFF_S = 30
// Resyncs in a row without one applied event before the page gives up on the stream.
const MAX_RESYNCS = 3

/**
 * connecting: first connection not confirmed yet · live: subscribed, events applied ·
 * polling: stream lost, snapshot reloaded every 15 s while reconnecting ·
 * rest: WebSocket disabled or unavailable in this browser · off: no stream
 * for this showtime (closed, cancelled or not open for sale).
 */
export type LiveSeatsStatus = 'connecting' | 'live' | 'polling' | 'rest' | 'off'

interface SeatStateChanged {
  type: 'seat_state_changed'
  showtimeId: Id
  streamEpoch: Id
  version: number
  changes: { seatId: Id; state: SeatState }[]
}

type ServerMessage =
  | { type: 'subscribed'; requestId: string; showtimeId: Id; streamEpoch: Id; throughVersion: number }
  | SeatStateChanged
  | { type: 'resync_required'; showtimeId: Id; reason: string }
  | { type: 'showtime_closed'; showtimeId: Id }
  | { type: 'error'; code: string; retryAfterSeconds?: number }
  | { type: 'pong'; requestId: string }
  | { type: 'unsubscribed' }

type Applied = { kind: 'ok'; map: SeatMap } | { kind: 'stale' } | { kind: 'gap' }

/** Apply one event to a snapshot: contiguous versions of the same epoch only (STATE_AND_EVENTS). */
export function applySeatEvent(map: SeatMap, event: SeatStateChanged): Applied {
  if (event.streamEpoch !== map.streamEpoch) return { kind: 'gap' }
  if (event.version <= map.version) return { kind: 'stale' }
  if (event.version !== map.version + 1) return { kind: 'gap' }
  const next = new Map(event.changes.map((c) => [c.seatId, c.state]))
  return {
    kind: 'ok',
    map: {
      ...map,
      version: event.version,
      // Out-of-service seats (state null) never take a sale state from the stream.
      seats: map.seats.map((s) => (next.has(s.seatId) && s.state !== null ? { ...s, state: next.get(s.seatId)! } : s)),
    },
  }
}

/**
 * Keep the newer of two snapshots: a slow REST answer must not undo live events already
 * applied (same epoch and layout, lower version). A new epoch or layout always wins.
 */
export function newerSnapshot(prev: SeatMap | null, next: SeatMap): SeatMap {
  if (prev && prev.streamEpoch === next.streamEpoch && prev.layoutVersion === next.layoutVersion && prev.version > next.version) {
    return prev
  }
  return next
}

interface Options {
  showtimeId: Id
  seatMap: SeatMap | null
  setSeatMap: Dispatch<SetStateAction<SeatMap | null>>
  /** Fetches a fresh snapshot (getSeatMap); the hook stores it. */
  reload: () => Promise<SeatMap>
  /** The showtime was cancelled while the page was open. */
  onClosed: () => void
  enabled: boolean
}

/** Subscribes to the seat stream once a snapshot exists; falls back to polling when it drops. */
export function useRealtimeSeats({ showtimeId, seatMap, setSeatMap, reload, onClosed, enabled }: Options): LiveSeatsStatus {
  const [status, setStatus] = useState<LiveSeatsStatus>('connecting')
  const mapRef = useRef(seatMap)
  const reloadRef = useRef(reload)
  const closedRef = useRef(onClosed)
  useEffect(() => {
    mapRef.current = seatMap
  }, [seatMap])
  useEffect(() => {
    reloadRef.current = reload
    closedRef.current = onClosed
  }, [reload, onClosed])

  const ready = enabled && seatMap !== null
  useEffect(() => {
    if (!ready) return
    const streamEnabled = import.meta.env.VITE_SEAT_REALTIME_ENABLED !== 'false' && typeof WebSocket !== 'undefined'
    const url = new URL(buildUrl('/realtime/seats'), window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    let socket: WebSocket | null = null
    let stopped = false
    let reconnect = true
    let attempt = 0
    let resyncs = 0
    let reconnectTimer: number | undefined
    let pollTimer: number | undefined
    let pingTimer: number | undefined
    let handshakeTimer: number | undefined
    let subscriptionId = ''
    let pingId = ''
    let lastPong = 0

    const store = (map: SeatMap) => {
      mapRef.current = newerSnapshot(mapRef.current, map)
      setSeatMap((prev) => newerSnapshot(prev, map))
    }

    const send = (payload: object) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload))
    }

    const waitForSubscription = (ws: WebSocket) => {
      window.clearTimeout(handshakeTimer)
      handshakeTimer = window.setTimeout(() => ws.close(), HANDSHAKE_TIMEOUT_MS)
    }

    const subscribe = () => {
      const current = mapRef.current
      if (!current || socket?.readyState !== WebSocket.OPEN) return
      subscriptionId = requestId()
      waitForSubscription(socket)
      send({ type: 'subscribe', requestId: subscriptionId, showtimeId, streamEpoch: current.streamEpoch, afterVersion: current.version })
    }

    // Each polling run has a generation, so a reload still in flight from a stopped run
    // never schedules a second chain.
    let pollRun = 0
    const stopPolling = () => {
      pollRun += 1
      window.clearTimeout(pollTimer)
      pollTimer = undefined
    }

    // Reload every 15 s; while the server does not answer either, wait 30 then 60 s so a
    // down backend is not hit (and the console not filled) every 15 s.
    const startPolling = () => {
      if (pollTimer !== undefined || stopped) return
      setStatus(streamEnabled ? 'polling' : 'rest')
      const run = ++pollRun
      let failures = 0
      const tick = () => {
        pollTimer = window.setTimeout(() => {
          reloadRef.current().then(
            (map) => {
              failures = 0
              if (run === pollRun && !stopped) store(map)
            },
            // A failed reload keeps the last map; the next tick or the stream tries again.
            () => {
              failures += 1
            },
          ).finally(() => {
            if (run === pollRun && !stopped) tick()
          })
        }, POLL_MS * Math.min(4, 2 ** failures))
      }
      tick()
    }

    // Drop the stream for good. 'polling': it keeps refusing our cursor, so the snapshot is
    // reloaded on a timer instead. 'off': the showtime is closed or cancelled, nothing to watch.
    const stop = (next: 'polling' | 'off') => {
      reconnect = false
      window.clearTimeout(reconnectTimer)
      window.clearTimeout(handshakeTimer)
      window.clearInterval(pingTimer)
      if (next === 'polling') {
        startPolling()
      } else {
        stopped = true
        stopPolling()
        setStatus('off')
      }
      socket?.close(1000)
    }

    const resync = () => {
      const currentSocket = socket
      resyncs += 1
      if (resyncs > MAX_RESYNCS) {
        stop('polling')
        return
      }
      reloadRef.current().then(
        (map) => {
          if (stopped || socket !== currentSocket) return
          mapRef.current = map
          setSeatMap(map)
          subscribe()
        },
        // Without a fresh snapshot the stream cannot continue safely: drop it and reconnect.
        () => currentSocket?.close(),
      )
    }

    const handle = (message: ServerMessage) => {
      switch (message.type) {
        case 'subscribed':
          if (message.requestId !== subscriptionId || message.showtimeId !== showtimeId) return
          window.clearTimeout(handshakeTimer)
          attempt = 0
          stopPolling()
          setStatus('live')
          return
        case 'seat_state_changed': {
          if (message.showtimeId !== showtimeId) return
          const current = mapRef.current
          if (!current) return
          const result = applySeatEvent(current, message)
          if (result.kind === 'gap') {
            resync()
            return
          }
          if (result.kind === 'ok') {
            resyncs = 0
            mapRef.current = result.map
            setSeatMap((prev) => {
              if (!prev) return prev
              const applied = applySeatEvent(prev, message)
              return applied.kind === 'ok' ? applied.map : prev
            })
          }
          return
        }
        case 'resync_required':
          resync()
          return
        case 'showtime_closed':
          if (message.showtimeId !== showtimeId) return
          stop('off')
          closedRef.current()
          return
        case 'error':
          // Not open for sale (started, closed or unknown): nothing will change here.
          if (message.code === 'SHOWTIME_UNAVAILABLE') {
            stop('off')
            closedRef.current()
          }
          else if (message.code === 'RATE_LIMITED') attempt = Math.max(attempt, 3)
          // The server refused the subscription but keeps the socket open (seats.rs subscribe):
          // pings alone would hold a silent stream. Close it so onclose polls every 15 s and
          // reconnects with backoff; the next 'subscribed' stops the polling.
          else if (message.code === 'SERVICE_UNAVAILABLE') socket?.close(1000)
          return
        case 'pong':
          if (message.requestId === pingId) lastPong = Date.now()
          return
        default:
          return
      }
    }

    const scheduleReconnect = () => {
      const seconds = Math.min(MAX_BACKOFF_S, 2 ** attempt)
      attempt += 1
      // Jitter spreads reconnects when many customers lose the stream at once.
      reconnectTimer = window.setTimeout(connect, seconds * 1000 * (0.5 + Math.random() / 2))
    }

    function connect() {
      if (stopped || !reconnect) return
      const ws = new WebSocket(url, PROTOCOL)
      socket = ws
      waitForSubscription(ws)
      ws.onopen = () => {
        lastPong = Date.now()
        pingId = ''
        subscribe()
        pingTimer = window.setInterval(() => {
          if (Date.now() - lastPong >= PONG_TIMEOUT_MS) {
            ws.close()
            return
          }
          pingId = requestId()
          send({ type: 'ping', requestId: pingId })
        }, PING_MS)
      }
      ws.onmessage = (event) => {
        if (socket !== ws || stopped) return
        try {
          handle(JSON.parse(String(event.data)) as ServerMessage)
        } catch {
          // A frame we cannot read is treated like a gap.
          resync()
        }
      }
      ws.onclose = () => {
        if (socket !== ws) return
        socket = null
        window.clearTimeout(handshakeTimer)
        window.clearInterval(pingTimer)
        if (stopped || !reconnect) return
        startPolling()
        scheduleReconnect()
      }
    }

    if (streamEnabled) connect()
    else startPolling()
    return () => {
      // The next subscription (another showtime, or after re-enabling) starts unconfirmed.
      setStatus('connecting')
      stopped = true
      window.clearTimeout(reconnectTimer)
      window.clearTimeout(handshakeTimer)
      stopPolling()
      window.clearInterval(pingTimer)
      if (socket) {
        socket.onclose = null
        socket.close(1000)
      }
    }
  }, [ready, showtimeId, setSeatMap])

  return ready ? status : 'off'
}

function requestId(): string {
  return `req_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`
}
