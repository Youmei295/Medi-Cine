use std::{env, sync::Arc};

use axum::extract::FromRef;
use sqlx::PgPool;

use crate::{
    clock::{Clock, SystemClock},
    http::{
        auth::{AuthVerifier, DbSessionVerifier},
        v1::{
            admission::{AdmissionStore, PgAdmissionStore},
            notifications::{NotificationStore, PgNotificationStore},
            pricing::{PgPriceRuleStore, PriceRuleStore},
            promotions::{PgPromotionStore, PromotionStore},
            reports::{PgReportStore, ReportStore},
            tickets::{PgTicketStore, TicketStore},
        },
    },
    infrastructure::payment::PaymentProvider,
};

const DEFAULT_PUBLIC_BASE_URL: &str = "https://medi-cine.local";

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub auth: Arc<dyn AuthVerifier>,
    pub clock: Arc<dyn Clock>,
    pub tickets: Arc<dyn TicketStore>,
    pub admission: Arc<dyn AdmissionStore>,
    pub pricing: Arc<dyn PriceRuleStore>,
    pub promotions: Arc<dyn PromotionStore>,
    pub reports: Arc<dyn ReportStore>,
    pub notifications: Arc<dyn NotificationStore>,
    pub(crate) payment_provider: Option<Arc<PaymentProvider>>,
}

impl AppState {
    pub fn new(pool: PgPool) -> Self {
        let public_base_url = env::var("PUBLIC_BASE_URL")
            .ok()
            .filter(|v| v.starts_with("https://"))
            .unwrap_or_else(|| DEFAULT_PUBLIC_BASE_URL.to_owned());

        let auth = Arc::new(DbSessionVerifier::new(pool.clone()));
        let clock = Arc::new(SystemClock);
        let tickets = Arc::new(PgTicketStore::new(pool.clone(), public_base_url));
        let admission = Arc::new(PgAdmissionStore::new(pool.clone()));
        let pricing = Arc::new(PgPriceRuleStore::new(pool.clone()));
        let promotions = Arc::new(PgPromotionStore::new(pool.clone()));
        let reports = Arc::new(PgReportStore::new(pool.clone()));
        let notifications = Arc::new(PgNotificationStore::new(pool.clone()));

        Self {
            pool,
            auth,
            clock,
            tickets,
            admission,
            pricing,
            promotions,
            reports,
            notifications,
            payment_provider: PaymentProvider::from_env().map(Arc::new),
        }
    }

    pub fn with_auth(pool: PgPool, auth: Arc<dyn AuthVerifier>) -> Self {
        let mut state = Self::new(pool);
        state.auth = auth;
        state
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    pub fn with_tickets(mut self, tickets: Arc<dyn TicketStore>) -> Self {
        self.tickets = tickets;
        self
    }

    pub fn with_admission(mut self, admission: Arc<dyn AdmissionStore>) -> Self {
        self.admission = admission;
        self
    }

    pub fn with_pricing(mut self, pricing: Arc<dyn PriceRuleStore>) -> Self {
        self.pricing = pricing;
        self
    }

    pub fn with_promotions(mut self, promotions: Arc<dyn PromotionStore>) -> Self {
        self.promotions = promotions;
        self
    }

    pub fn with_reports(mut self, reports: Arc<dyn ReportStore>) -> Self {
        self.reports = reports;
        self
    }

    pub fn with_notifications(mut self, notifications: Arc<dyn NotificationStore>) -> Self {
        self.notifications = notifications;
        self
    }

    pub fn with_payment_provider(mut self, provider: PaymentProvider) -> Self {
        self.payment_provider = Some(Arc::new(provider));
        self
    }
}

impl FromRef<AppState> for PgPool {
    fn from_ref(state: &AppState) -> Self {
        state.pool.clone()
    }
}

impl FromRef<AppState> for Arc<dyn AuthVerifier> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.auth)
    }
}
