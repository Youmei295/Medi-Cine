use std::sync::{Arc, RwLock};

use chrono::{DateTime, Utc};

/// Server clock abstraction so timing-sensitive rules (e.g. UC12 admission window)
/// can be verified deterministically in tests without sleeping.
pub trait Clock: Send + Sync {
    fn now(&self) -> DateTime<Utc>;
}

pub(crate) struct FunctionClock(pub Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>);
impl Clock for FunctionClock {
    fn now(&self) -> DateTime<Utc> {
        (self.0)()
    }
}

/// Production clock backed by `Utc::now()`.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> DateTime<Utc> {
        Utc::now()
    }
}

/// Controllable clock for tests and boundary checks (`SC-X-WINDOW`).
#[derive(Debug, Clone)]
pub struct FixedClock {
    current: Arc<RwLock<DateTime<Utc>>>,
}

impl FixedClock {
    pub fn new(at: DateTime<Utc>) -> Self {
        Self {
            current: Arc::new(RwLock::new(at)),
        }
    }

    pub fn set(&self, at: DateTime<Utc>) {
        if let Ok(mut guard) = self.current.write() {
            *guard = at;
        }
    }
}

impl Clock for FixedClock {
    fn now(&self) -> DateTime<Utc> {
        *self.current.read().expect("FixedClock lock poisoned")
    }
}
