use crate::bootstrap::AppState;
use crate::http::{error::ApiError, error::RequestId};
use axum::{
    extract::FromRequestParts,
    http::{StatusCode, header, request::Parts},
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool};

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub display_name: String,
    pub email: String,
    pub role: String,
    pub active: bool,
}

impl User {
    pub(crate) fn validate(&self) -> Result<(), ApiError> {
        if !(1..=100).contains(&self.display_name.chars().count())
            || self.email.chars().count() > 254
            || !email_address::EmailAddress::is_valid(&self.email)
            || self.email.contains(['<', '>'])
        {
            return Err(ApiError::UNAVAILABLE);
        }
        Ok(())
    }
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub expires_at: DateTime<Utc>,
    #[sqlx(flatten)]
    pub user: User,
}

#[derive(FromRow)]
struct Identity {
    user_id: i64,
    family_id: Option<uuid::Uuid>,
    permissions: Vec<String>,
    #[sqlx(flatten)]
    session: SessionInfo,
}

pub enum Policy {
    Session,
    Customer,
    StaffOrAdmin,
    Admin,
    CancelShowtime,
    ApproveRefund,
}

pub struct Actor {
    identity: Identity,
    pool: PgPool,
    request_id: String,
    pub(crate) digest: String,
}

pub(crate) fn digest(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

impl FromRequestParts<AppState> for Actor {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let mut values = parts.headers.get_all(header::AUTHORIZATION).iter();
        let (scheme, token) = values
            .next()
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split_once(' '))
            .ok_or(ApiError::AUTH)?;
        if values.next().is_some()
            || !scheme.eq_ignore_ascii_case("bearer")
            || !(32..=512).contains(&token.len())
        {
            return Err(ApiError::AUTH);
        }
        let digest = digest(token);
        let identity = sqlx::query_as::<_, Identity>(
            "SELECT u.id AS user_id, s.family_id, u.public_id::text AS id, u.full_name AS display_name,
                    u.email, u.role, true AS active, s.expires_at,
                    ARRAY(SELECT permission FROM user_permissions WHERE user_id = u.id) AS permissions
             FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2
               AND u.status = 'ACTIVE'"
        ).bind(&digest).bind((state.now)()).fetch_optional(&state.pool).await?.ok_or(ApiError::AUTH)?;
        let request_id = parts
            .extensions
            .get::<RequestId>()
            .ok_or(ApiError::UNAVAILABLE)?
            .0
            .clone();
        Ok(Self {
            identity,
            pool: state.pool.clone(),
            digest,
            request_id,
        })
    }
}

impl Actor {
    pub(crate) fn user_id(&self) -> i64 {
        self.identity.user_id
    }
    pub(crate) fn family_id(&self) -> Option<uuid::Uuid> {
        self.identity.family_id
    }
    pub fn user(&self) -> &User {
        &self.identity.session.user
    }
    pub(crate) fn into_session(self) -> SessionInfo {
        self.identity.session
    }

    /// Call before looking up the target. Operation and target are safe audit identifiers.
    pub async fn authorize(
        &self,
        policy: Policy,
        operation: &str,
        target: &str,
    ) -> Result<(), ApiError> {
        let role = self.user().role.as_str();
        let allowed_role = match policy {
            Policy::Session => matches!(role, "CUSTOMER" | "STAFF" | "ADMIN"),
            Policy::Customer => role == "CUSTOMER",
            Policy::StaffOrAdmin => matches!(role, "STAFF" | "ADMIN"),
            Policy::Admin | Policy::CancelShowtime | Policy::ApproveRefund => role == "ADMIN",
        };
        let permission = match policy {
            Policy::CancelShowtime => Some("SHOWTIME_CANCEL"),
            Policy::ApproveRefund => Some("REFUND_APPROVE"),
            _ => None,
        };
        let decision = if !allowed_role {
            Err(ApiError(StatusCode::FORBIDDEN, "ROLE_FORBIDDEN", &[]))
        } else if permission.is_some_and(|p| !self.identity.permissions.iter().any(|g| g == p)) {
            Err(ApiError(StatusCode::FORBIDDEN, "PERMISSION_REQUIRED", &[]))
        } else {
            Ok(())
        };
        if decision.is_err() || permission.is_some() {
            sqlx::query(
                "INSERT INTO audit_logs (actor_id, entity_type, entity_id, action, new_value)
                VALUES ($1, 'AUTHORIZATION', $1, $2, jsonb_build_object('target', $3::text,
                    'permission', $4::text, 'result', $5::text, 'requestId', $6::text))",
            )
            .bind(self.identity.user_id)
            .bind(operation)
            .bind(target)
            .bind(permission)
            .bind(decision.err().map_or("ALLOWED", |e| e.1))
            .bind(&self.request_id)
            .execute(&self.pool)
            .await?;
        }
        decision
    }
}
