use std::time::Duration;

use axum::{
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode, Uri, header},
    response::Response,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgPool, types::Json};
use tokio::time::{Instant, MissedTickBehavior, interval, timeout};
use uuid::Uuid;

use crate::{
    http::{request_id::is_valid_opaque_id, v1_error::ApiError},
    state::AppState,
};

const PROTOCOL: &str = "medi-cine.seats.v1";
const FRAME_BYTES: usize = 64 * 1024;
const REPLAY_VERSIONS: i64 = 256;
const HEARTBEAT: Duration = Duration::from_secs(20);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub(super) async fn upgrade(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    // Browser connections use the public host preserved by the TLS reverse proxy.
    if let Some(origin) = headers.get(header::ORIGIN) {
        let same_host = origin
            .to_str()
            .ok()
            .and_then(|origin| origin.parse::<Uri>().ok())
            .is_some_and(|uri| {
                matches!(uri.scheme_str(), Some("http" | "https"))
                    && uri.path() == "/"
                    && uri.query().is_none()
                    && headers
                        .get(header::HOST)
                        .and_then(|host| host.to_str().ok())
                        .zip(uri.authority())
                        .is_some_and(|(host, authority)| {
                            host.eq_ignore_ascii_case(authority.as_str())
                        })
            });
        if !same_host {
            return Err(ApiError::forbidden("WebSocket origin is not allowed"));
        }
    }
    let ws = ws
        .protocols([PROTOCOL])
        .max_frame_size(FRAME_BYTES)
        .max_message_size(FRAME_BYTES)
        .max_write_buffer_size(2 * FRAME_BYTES + 128 * 1024);
    if ws.selected_protocol().is_none() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "INVALID_MESSAGE",
            "The seats subprotocol is required",
        ));
    }
    Ok(ws.on_upgrade(move |socket| async move {
        let _ = serve(socket, state).await;
    }))
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    Subscribe {
        request_id: String,
        showtime_id: String,
        stream_epoch: Option<String>,
        after_version: i64,
    },
    Unsubscribe {
        request_id: String,
        showtime_id: String,
    },
    Ping {
        request_id: String,
    },
}

impl Command {
    fn valid(&self) -> bool {
        match self {
            Self::Subscribe {
                request_id,
                showtime_id,
                stream_epoch,
                after_version,
            } => {
                is_valid_opaque_id(request_id)
                    && is_valid_opaque_id(showtime_id)
                    && stream_epoch.as_deref().is_none_or(is_valid_opaque_id)
                    && *after_version >= 0
            }
            Self::Unsubscribe {
                request_id,
                showtime_id,
            } => is_valid_opaque_id(request_id) && is_valid_opaque_id(showtime_id),
            Self::Ping { request_id } => is_valid_opaque_id(request_id),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum SeatState {
    Available,
    Held,
    Sold,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    seat_id: String,
    state: SeatState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeatEvent {
    event_id: String,
    version: i64,
    stream_epoch: String,
    layout_version: i32,
    occurred_at: DateTime<Utc>,
    changes: Vec<Change>,
}

#[derive(FromRow)]
struct Window {
    showtime_id: String,
    stream_epoch: String,
    version: i64,
    layout_version: i32,
    room_id: i64,
    status: String,
    cancelled_at: Option<DateTime<Utc>>,
    expired: bool,
    events: Json<Vec<Value>>,
}

impl Window {
    async fn load(pool: &PgPool, showtime: &str, after: i64) -> Result<Option<Self>, sqlx::Error> {
        let Ok(showtime) = Uuid::parse_str(showtime) else {
            return Ok(None);
        };
        // One MVCC snapshot covers both the authoritative version and its replay window.
        sqlx::query_as(
            "SELECT st.public_id::text AS showtime_id, st.stream_epoch::text AS stream_epoch,
                    st.inventory_version AS version, st.layout_version, st.room_id, st.status,
                    st.cancelled_at, EXISTS(
                        SELECT FROM outbox_events e
                        WHERE e.aggregate_type = 'SHOWTIME' AND e.event_type = 'EVT-SEAT'
                          AND e.aggregate_id = st.id AND (e.payload->>'version')::bigint > $2
                          AND e.created_at < CURRENT_TIMESTAMP - interval '10 minutes'
                    ) AS expired, COALESCE((
                        SELECT jsonb_agg(e.payload ORDER BY (e.payload->>'version')::bigint)
                        FROM outbox_events e
                        WHERE e.aggregate_type = 'SHOWTIME' AND e.event_type = 'EVT-SEAT'
                          AND e.aggregate_id = st.id
                          AND (e.payload->>'version')::bigint > GREATEST($2, st.inventory_version - $3)
                          AND (e.payload->>'version')::bigint <= st.inventory_version
                          AND e.created_at >= CURRENT_TIMESTAMP - interval '10 minutes'
                    ), '[]'::jsonb) AS events
             FROM showtimes st WHERE st.public_id = $1",
        )
        .bind(showtime)
        .bind(after)
        .bind(REPLAY_VERSIONS)
        .fetch_optional(pool)
        .await
    }

    fn replay(&self, epoch: Option<&str>, after: i64) -> Result<Vec<SeatEvent>, &'static str> {
        if epoch.is_some_and(|epoch| epoch != self.stream_epoch) {
            return Err("EPOCH_CHANGED");
        }
        if epoch.is_none() || self.expired || self.version - after > REPLAY_VERSIONS {
            return Err("CURSOR_EXPIRED");
        }
        if self.events.iter().any(|event| {
            event["type"] == "layout_changed"
                || event["layoutVersion"]
                    .as_i64()
                    .is_some_and(|v| v != i64::from(self.layout_version))
        }) {
            return Err("LAYOUT_CHANGED");
        }
        if self.version - after != self.events.len() as i64 {
            return Err("VERSION_GAP");
        }
        self.events
            .iter()
            .enumerate()
            .map(|(index, stored)| {
                if stored["type"] != "seat_state_changed" {
                    return Err("VERSION_GAP");
                }
                let event: SeatEvent =
                    serde_json::from_value(stored.clone()).map_err(|_| "VERSION_GAP")?;
                if event.version != after + index as i64 + 1
                    || event.stream_epoch != self.stream_epoch
                    || event.layout_version != self.layout_version
                {
                    return Err("VERSION_GAP");
                }
                Ok(event)
            })
            .collect()
    }

    fn cursor(&self) -> Cursor {
        Cursor {
            showtime: self.showtime_id.clone(),
            epoch: self.stream_epoch.clone(),
            version: self.version,
            layout: self.layout_version,
            room: self.room_id,
        }
    }

    async fn resync(&self, socket: &mut WebSocket, reason: &str) -> Result<(), axum::Error> {
        send(
            socket,
            json!({
                "type": "resync_required", "showtimeId": self.showtime_id,
                "streamEpoch": self.stream_epoch, "reason": reason
            }),
        )
        .await
    }

    async fn publish(
        &self,
        socket: &mut WebSocket,
        events: Vec<SeatEvent>,
    ) -> Result<(), axum::Error> {
        for event in events {
            send(socket, json!({
                "type": "seat_state_changed", "eventId": event.event_id, "showtimeId": self.showtime_id,
                "streamEpoch": event.stream_epoch, "version": event.version,
                "occurredAt": event.occurred_at, "changes": event.changes
            })).await?;
        }
        Ok(())
    }
}

struct Cursor {
    showtime: String,
    epoch: String,
    version: i64,
    layout: i32,
    room: i64,
}

async fn send(socket: &mut WebSocket, payload: Value) -> Result<(), axum::Error> {
    write(socket, Message::Text(payload.to_string().into())).await
}

async fn write(socket: &mut WebSocket, message: Message) -> Result<(), axum::Error> {
    timeout(Duration::from_secs(5), socket.send(message))
        .await
        .map_err(axum::Error::new)?
}

async fn command_error(socket: &mut WebSocket, code: &str) -> Result<(), axum::Error> {
    send(socket, json!({"type": "error", "code": code})).await
}

async fn subscribe(
    state: &AppState,
    socket: &mut WebSocket,
    request_id: String,
    showtime: String,
    epoch: Option<String>,
    after: i64,
) -> Result<Option<Cursor>, axum::Error> {
    let window = match Window::load(&state.pool, &showtime, after).await {
        Ok(Some(window)) if window.status == "ACTIVE" => window,
        Ok(_) => {
            command_error(socket, "SHOWTIME_UNAVAILABLE").await?;
            return Ok(None);
        }
        Err(_) => {
            command_error(socket, "SERVICE_UNAVAILABLE").await?;
            return Ok(None);
        }
    };
    match window.replay(epoch.as_deref(), after) {
        Ok(events) => {
            send(
                socket,
                json!({
                    "type": "subscribed", "requestId": request_id, "showtimeId": showtime,
                    "streamEpoch": window.stream_epoch, "throughVersion": window.version,
                    "serverTime": state.clock.now()
                }),
            )
            .await?;
            window.publish(socket, events).await?;
            Ok(Some(window.cursor()))
        }
        Err(reason) => {
            window.resync(socket, reason).await?;
            Ok(None)
        }
    }
}

async fn tail(
    state: &AppState,
    socket: &mut WebSocket,
    cursor: &Cursor,
) -> Result<Option<Cursor>, axum::Error> {
    let window = match Window::load(&state.pool, &cursor.showtime, cursor.version).await {
        Ok(Some(window)) => window,
        Ok(None) => {
            command_error(socket, "SHOWTIME_UNAVAILABLE").await?;
            return Ok(None);
        }
        Err(_) => {
            send(
                socket,
                json!({
                    "type": "resync_required", "showtimeId": cursor.showtime,
                    "streamEpoch": cursor.epoch, "reason": "VERSION_GAP"
                }),
            )
            .await?;
            return Ok(None);
        }
    };
    if window.status == "CANCELLED" {
        send(
            socket,
            json!({
                "type": "showtime_closed", "showtimeId": window.showtime_id,
                "streamEpoch": window.stream_epoch, "version": window.version,
                "occurredAt": window.cancelled_at, "reason": "CANCELLED"
            }),
        )
        .await?;
        return Ok(None);
    }
    if window.layout_version != cursor.layout || window.room_id != cursor.room {
        window.resync(socket, "LAYOUT_CHANGED").await?;
        return Ok(None);
    }
    if window.status != "ACTIVE" {
        command_error(socket, "SHOWTIME_UNAVAILABLE").await?;
        return Ok(None);
    }
    match window.replay(Some(&cursor.epoch), cursor.version) {
        Ok(events) => {
            window.publish(socket, events).await?;
            Ok(Some(window.cursor()))
        }
        Err(reason) => {
            window.resync(socket, reason).await?;
            Ok(None)
        }
    }
}

async fn serve(mut socket: WebSocket, state: AppState) -> Result<(), axum::Error> {
    let mut subscription = None;
    let mut last_received = Instant::now();
    let mut rate_window = last_received;
    let mut received = 0;
    let mut heartbeat = interval(HEARTBEAT);
    heartbeat.tick().await;
    let mut poll = interval(Duration::from_millis(500));
    poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            message = socket.recv() => {
                let Some(message) = message else { return Ok(()); };
                let message = message?;
                last_received = Instant::now();
                if last_received.duration_since(rate_window) >= Duration::from_secs(1) {
                    rate_window = last_received;
                    received = 0;
                }
                received += 1;
                if received > 20 {
                    send(&mut socket, json!({"type": "error", "code": "RATE_LIMITED", "retryAfterSeconds": 1})).await?;
                    return Ok(());
                }
                match message {
                    Message::Close(_) => return Ok(()),
                    Message::Ping(_) | Message::Pong(_) => {}
                    Message::Binary(_) => command_error(&mut socket, "INVALID_MESSAGE").await?,
                    Message::Text(text) => match serde_json::from_str::<Command>(&text) {
                        Ok(command) if command.valid() => match command {
                            Command::Subscribe { request_id, showtime_id, stream_epoch, after_version } => {
                                subscription = subscribe(&state, &mut socket, request_id, showtime_id, stream_epoch, after_version).await?;
                            }
                            Command::Unsubscribe { request_id, showtime_id } => {
                                if subscription.as_ref().is_some_and(|cursor| cursor.showtime == showtime_id) {
                                    subscription = None;
                                }
                                send(&mut socket, json!({"type": "unsubscribed", "requestId": request_id, "showtimeId": showtime_id})).await?;
                            }
                            Command::Ping { request_id } => {
                                send(&mut socket, json!({"type": "pong", "requestId": request_id, "serverTime": state.clock.now()})).await?;
                            }
                        },
                        _ => command_error(&mut socket, "INVALID_MESSAGE").await?,
                    },
                }
            }
            _ = heartbeat.tick() => {
                if last_received.elapsed() >= IDLE_TIMEOUT {
                    let _ = write(&mut socket, Message::Close(None)).await;
                    return Ok(());
                }
                write(&mut socket, Message::Ping(Default::default())).await?;
            }
            _ = poll.tick(), if subscription.is_some() => {
                if let Some(cursor) = &subscription {
                    subscription = tail(&state, &mut socket, cursor).await?;
                }
            }
        }
    }
}
