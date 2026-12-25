//! Picture requests are independent of the alert worker and its retry policy.
use super::{
    boundaries::{Clock, HttpOutcome, PrivateAlertCredentialScope},
    channels::{valid_id, ChannelStore},
    credentials::WebhookSecret,
    service::Service,
};
use crate::session_sharing::{NonBlank, PictureOutcome as Outcome, SendChoice};
use bytes::Bytes;
use reqwest::{
    multipart::{Form, Part},
    Client, Request, Response, StatusCode,
};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

#[derive(Default)]
struct Deadlines {
    global: Duration,
    // Use the webhook identity so re-adding a channel cannot bypass its delay.
    by_hook: HashMap<String, Duration>,
}

#[derive(Default)]
pub(crate) struct Uploads {
    client: OnceLock<Client>,
    limits: Mutex<Deadlines>,
}

impl Uploads {
    pub(super) fn global_deadline(&self, now: Duration) -> Option<Duration> {
        let until = self.limits.lock().unwrap_or_else(|e| e.into_inner()).global;
        (until > now).then_some(until)
    }

    pub(super) fn defer(&self, hook: Option<&str>, now: Duration, delay: Option<Duration>) {
        let mut limits = self.limits.lock().unwrap_or_else(|e| e.into_inner());
        limits.by_hook.retain(|_, deadline| *deadline > now);
        let until = now.saturating_add(
            delay
                .filter(|d| !d.is_zero())
                .unwrap_or(Duration::from_secs(60)),
        );
        let slot = match hook {
            Some(id) => limits.by_hook.entry(id.to_owned()).or_default(),
            None => &mut limits.global,
        };
        *slot = (*slot).max(until);
    }

    fn remaining(&self, hook: &str, now: Duration) -> Duration {
        let limits = self.limits.lock().unwrap_or_else(|e| e.into_inner());
        let local = limits.by_hook.get(hook).copied().unwrap_or_default();
        limits.global.max(local).saturating_sub(now)
    }

    pub(super) fn retry_at(
        &self,
        hook: &str,
        clock: &impl Clock,
    ) -> Option<crate::session_sharing::NonNegative> {
        let delay = self.remaining(hook, clock.monotonic_elapsed());
        if delay.is_zero() {
            return None;
        }
        let at = (u128::from(clock.now_ms().get()) + delay.as_millis())
            .min(u128::from(crate::session_sharing::MAX_SESSION_INTEGER));
        (at as u64).try_into().ok()
    }

    fn available(&self, hook: &str, now: Duration) -> Result<(), Outcome> {
        if !self.remaining(hook, now).is_zero() {
            return Err(Outcome::Cooldown);
        }
        Ok(())
    }

    fn client(&self) -> Result<&Client, Outcome> {
        if let Some(client) = self.client.get() {
            return Ok(client);
        }
        let client = Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| Outcome::Unavailable)?;
        Ok(self.client.get_or_init(|| client))
    }
}

// Neither the endpoint nor its token crosses the IPC boundary.
#[derive(Clone)]
pub(crate) struct Route {
    pub(crate) choice: SendChoice,
    pub(crate) label: NonBlank,
    secret: WebhookSecret,
}
impl Route {
    pub(crate) fn matches(&self, other: &Self) -> bool {
        self.choice == other.choice
            && self.label == other.label
            && self.secret.same_endpoint(&other.secret)
    }
}

pub(crate) trait Gateway: Clone + Send + Sync + 'static {
    fn uploads(&self) -> &Uploads;
    fn elapsed(&self) -> Duration;
    /// Called only on a blocking thread. Run the final commit inside the configuration lock.
    fn with_route<T>(
        &self,
        choice: &SendChoice,
        work: impl FnOnce(Route) -> Result<T, Outcome>,
    ) -> Result<T, Outcome>;
    fn ticket(&self) -> Result<NonBlank, Outcome>;
}

impl<S, H, C> Gateway for Arc<Service<S, H, C>>
where
    S: ChannelStore + Clone + Send + Sync + 'static,
    H: Send + 'static,
    C: Clock + Send + Sync + 'static,
{
    fn uploads(&self) -> &Uploads {
        &self.uploads
    }
    fn elapsed(&self) -> Duration {
        self.clock.monotonic_elapsed()
    }
    fn ticket(&self) -> Result<NonBlank, Outcome> {
        self.store
            .new_id()
            .map_err(|_| Outcome::Unavailable)?
            .try_into()
            .map_err(|_| Outcome::Unavailable)
    }
    fn with_route<T>(
        &self,
        choice: &SendChoice,
        work: impl FnOnce(Route) -> Result<T, Outcome>,
    ) -> Result<T, Outcome> {
        let id = choice.channel_id.as_str();
        if !valid_id(id) || choice.revision.get() == 0 {
            return Err(Outcome::Invalid);
        }
        let mut store = self.store.clone();
        let _guard = store
            .lock_configuration()
            .map_err(|_| Outcome::Unavailable)?;
        let mut records = store.destinations().map_err(|_| Outcome::Unavailable)?;
        let row = records
            .remove(id)
            .ok_or(Outcome::Stale)?
            .ok_or(Outcome::Unavailable)?;
        if row.revision.get() != choice.revision.get() {
            return Err(Outcome::Stale);
        }
        if !row.secret.valid()
            || store
                .read(PrivateAlertCredentialScope)
                .map_err(|_| Outcome::Unavailable)?
                .is_some_and(|p| p.secret.same_webhook(&row.secret))
        {
            return Err(Outcome::Invalid);
        }
        self.uploads
            .available(row.secret.webhook_id(), self.elapsed())?;
        work(Route {
            choice: choice.clone(),
            label: row.label.try_into().map_err(|_| Outcome::Invalid)?,
            secret: row.secret,
        })
    }
}

pub(crate) trait Http: Send + 'static {
    fn execute(
        self,
        client: &Client,
        request: Request,
    ) -> impl Future<Output = Result<Response, Outcome>> + Send;
}

pub(crate) struct Discord;
impl Http for Discord {
    async fn execute(self, client: &Client, request: Request) -> Result<Response, Outcome> {
        client.execute(request).await.map_err(|error| {
            if error.is_connect() {
                Outcome::Offline
            } else {
                Outcome::Unconfirmed
            }
        })
    }
}

pub(crate) async fn upload(
    gateway: &impl Gateway,
    target: &Route,
    png: Bytes,
    description: &str,
    http: impl Http,
) -> Outcome {
    const NAME: &str = "picture.png";
    let Ok(client) = gateway.uploads().client() else {
        return Outcome::Unavailable;
    };
    let length = png.len() as u64;
    let Ok(file) = Part::stream_with_length(png, length)
        .file_name(NAME)
        .mime_str("image/png")
    else {
        return Outcome::Invalid;
    };
    let payload = serde_json::json!({
        "allowed_mentions":{"parse":[]},
        "attachments":[{"id":0,"filename":NAME,"description":description}]
    });
    let form = Form::new()
        .text("payload_json", payload.to_string())
        .part("files[0]", file);
    let Ok(request) = client
        .post(target.secret.endpoint())
        .query(&[("wait", "true")])
        .multipart(form)
        .build()
    else {
        return Outcome::Invalid;
    };
    let response = match http.execute(client, request).await {
        Ok(response) => response,
        Err(outcome) => return outcome,
    };
    // Only the wait=true acknowledgement confirms delivery. Never read or log
    // message content; only a rate limit needs the bounded 4 KiB parser.
    match response.status() {
        StatusCode::OK => Outcome::Sent,
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            Outcome::Invalid
        }
        StatusCode::BAD_REQUEST
        | StatusCode::PAYLOAD_TOO_LARGE
        | StatusCode::UNSUPPORTED_MEDIA_TYPE => Outcome::Rejected,
        StatusCode::TOO_MANY_REQUESTS => {
            let (hook, delay) = match super::transport::rate_limit(response).await {
                HttpOutcome::RateLimited { retry_after } => {
                    (Some(target.secret.webhook_id()), retry_after)
                }
                HttpOutcome::GlobalRateLimited { retry_after } => (None, retry_after),
                _ => (None, None),
            };
            gateway.uploads().defer(hook, gateway.elapsed(), delay);
            Outcome::Cooldown
        }
        _ => Outcome::Unconfirmed,
    }
}
