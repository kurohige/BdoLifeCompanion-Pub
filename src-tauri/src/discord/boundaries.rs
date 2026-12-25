use super::models::EpochMillis;
use std::future::Future;
use std::time::Duration;

pub(super) trait Clock {
    fn now_ms(&self) -> EpochMillis;
    fn monotonic_elapsed(&self) -> Duration;
}

/// The credential store accepts only the private alert scope.
#[derive(Clone, Copy)]
pub(super) struct PrivateAlertCredentialScope;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CredentialError {
    Unavailable,
}

pub(super) trait CredentialStore {
    type Record;

    fn read(
        &mut self,
        scope: PrivateAlertCredentialScope,
    ) -> Result<Option<Self::Record>, CredentialError>;

    fn write(
        &mut self,
        scope: PrivateAlertCredentialScope,
        record: Self::Record,
    ) -> Result<(), CredentialError>;

    fn remove(&mut self, scope: PrivateAlertCredentialScope) -> Result<(), CredentialError>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HttpOutcome {
    Confirmed,
    Rejected,
    RateLimited { retry_after: Option<Duration> },
    GlobalRateLimited { retry_after: Option<Duration> },
    Uncertain,
    ReplaceRequired,
}

/// The concrete request and credential types belong to the private transport.
pub(super) trait AlertHttp {
    type Credential;
    type Request;

    fn send(
        &mut self,
        credential: &Self::Credential,
        request: Self::Request,
    ) -> impl Future<Output = HttpOutcome> + Send;
}
