use std::sync::Arc;

use axum::extract::FromRef;
use sqlx::PgPool;

use crate::{
    clock::{Clock, SystemClock},
    http::{
        auth::{AuthVerifier, DbSessionVerifier},
        middleware::rate_limit::RateLimiters,
        v1::{
            admission::{AdmissionStore, PgAdmissionStore},
            assistant::AssistantService,
            notifications::{NotificationStore, PgNotificationStore},
            pricing::{PgPriceRuleStore, PriceRuleStore},
            promotions::{PgPromotionStore, PromotionStore},
            push::{PgPushSubscriptionStore, PushSubscriptionStore},
            reports::{PgReportStore, ReportStore},
            tickets::{PgTicketStore, TicketStore},
        },
    },
    infrastructure::payment::PaymentProvider,
};

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub auth: Arc<dyn AuthVerifier>,
    pub clock: Arc<dyn Clock>,
    pub tickets: Arc<dyn TicketStore>,
    pub admission: Arc<dyn AdmissionStore>,
    pub assistant: Arc<AssistantService>,
    pub pricing: Arc<dyn PriceRuleStore>,
    pub promotions: Arc<dyn PromotionStore>,
    pub push: Arc<dyn PushSubscriptionStore>,
    pub reports: Arc<dyn ReportStore>,
    pub notifications: Arc<dyn NotificationStore>,
    pub rate_limiters: Arc<RateLimiters>,
    pub(crate) payment_provider: Option<Arc<PaymentProvider>>,
}

impl AppState {
    pub fn new(pool: PgPool) -> Self {
        let auth = Arc::new(DbSessionVerifier::new(pool.clone()));
        let clock = Arc::new(SystemClock);
        let tickets = Arc::new(PgTicketStore::from_env(pool.clone()));
        let admission = Arc::new(PgAdmissionStore::new(pool.clone()));
        let assistant = Arc::new(AssistantService::from_env(pool.clone()));
        let pricing = Arc::new(PgPriceRuleStore::new(pool.clone()));
        let promotions = Arc::new(PgPromotionStore::new(pool.clone()));
        let push = Arc::new(PgPushSubscriptionStore::from_env(pool.clone()));
        let reports = Arc::new(PgReportStore::new(pool.clone()));
        let notifications = Arc::new(PgNotificationStore::new(pool.clone()));
        let rate_limiters = Arc::new(RateLimiters::from_env());

        Self {
            pool,
            auth,
            clock,
            tickets,
            admission,
            assistant,
            pricing,
            promotions,
            push,
            reports,
            notifications,
            rate_limiters,
            payment_provider: PaymentProvider::from_env().map(Arc::new),
        }
    }

    pub fn with_rate_limiters(mut self, rate_limiters: Arc<RateLimiters>) -> Self {
        self.rate_limiters = rate_limiters;
        self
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

    pub fn with_assistant(mut self, assistant: Arc<AssistantService>) -> Self {
        self.assistant = assistant;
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

    pub fn with_push(mut self, push: Arc<dyn PushSubscriptionStore>) -> Self {
        self.push = push;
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
