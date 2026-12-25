use super::{
    boundaries::{AlertHttp, Clock, CredentialError, PrivateAlertCredentialScope},
    channels::{self, ChannelError, ChannelStore},
    credentials::{CredentialRecord, WebhookSecret},
    formatter::AlertMessage,
    models::{
        AlertCandidate, DeliveryState, DiscordChoices, DiscordLocale, DiscordStatus, EpochMillis,
        PrivateAlertRevision,
    },
    policy::{AlertWorker, Dispatch, EnqueueResult, PolicyChange},
};
use serde::Serialize;
use std::{
    future::{poll_fn, Future},
    pin::pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    task::Poll,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{watch, Mutex, Notify};

pub(super) struct SystemClock(Instant);

impl Default for SystemClock {
    fn default() -> Self {
        Self(Instant::now())
    }
}

impl Clock for SystemClock {
    fn now_ms(&self) -> EpochMillis {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        EpochMillis::from_millis(u64::try_from(millis).unwrap_or(u64::MAX))
    }

    fn monotonic_elapsed(&self) -> Duration {
        self.0.elapsed()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CommandError {
    MainWindowRequired,
    InvalidInput,
    InvalidWebhook,
    DuplicateWebhook,
    StaleRevision,
    Unavailable,
    Busy,
    Cancelled,
    TimedOut,
    Offline,
    PortInUse,
}

pub(super) enum Change {
    Save(WebhookSecret),
    Choices(DiscordChoices),
    Disconnect,
    ResetBoss,
}

struct RuntimeState<H> {
    initialized: bool,
    read_failed: bool,
    worker: AlertWorker,
    record: Option<CredentialRecord>,
    transport: Option<H>,
    reported: Option<DiscordStatus>,
}

struct Running<H> {
    dispatch: Dispatch,
    secret: WebhookSecret,
    transport: H,
    cancel: watch::Receiver<()>,
}

pub(super) struct Service<S, H, C> {
    state: Mutex<RuntimeState<H>>,
    pub(super) store: S,
    pub(super) clock: C,
    pub(super) uploads: super::upload::Uploads,
    cancel: watch::Sender<()>,
    wake: Notify,
    driver_started: AtomicBool,
    publish: Box<dyn Fn(DiscordStatus) + Send + Sync>,
}

impl<S, H, C> Service<S, H, C>
where
    S: ChannelStore + Clone + Send + Sync + 'static,
    H: AlertHttp<Credential = WebhookSecret, Request = AlertMessage> + Send + 'static,
    C: Clock + Send + Sync + 'static,
{
    pub fn new(
        store: S,
        transport: H,
        clock: C,
        publish: impl Fn(DiscordStatus) + Send + Sync + 'static,
    ) -> Self {
        let (cancel, _) = watch::channel(());
        Self {
            state: Mutex::new(RuntimeState {
                initialized: false,
                read_failed: false,
                worker: AlertWorker::default(),
                record: None,
                transport: Some(transport),
                reported: None,
            }),
            store,
            clock,
            uploads: Default::default(),
            cancel,
            wake: Notify::new(),
            driver_started: AtomicBool::new(false),
            publish: Box::new(publish),
        }
    }

    /// No worker lock, transport or alert subscription is needed to manage pictures.
    pub async fn channels(
        self: &Arc<Self>,
        action: channels::Action,
    ) -> Result<Vec<crate::session_sharing::SharingChannel>, ChannelError> {
        let mut store = self.store.clone();
        let service = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            channels::manage(&mut store, action, |hook| {
                service.uploads.retry_at(hook, &service.clock)
            })
        })
        .await
        .map_err(|_| ChannelError::Unavailable)?
    }

    // Detaching a listener must not retry a failed credential read.
    pub async fn snapshot(&self) -> DiscordStatus {
        self.state.lock().await.worker.status(&self.clock)
    }

    pub async fn status(&self) -> DiscordStatus {
        let mut state = self.state.lock().await;
        if state.read_failed {
            state.initialized = false;
        }
        self.initialize(&mut state).await;
        self.report(&mut state)
    }

    pub async fn change(
        self: &Arc<Self>,
        revision: PrivateAlertRevision,
        change: Change,
    ) -> Result<DiscordStatus, CommandError> {
        let service = Arc::clone(self);
        // The authorized mutation settles even if its IPC caller closes.
        tauri::async_runtime::spawn(async move { service.apply_change(revision, change).await })
            .await
            .map_err(|_| CommandError::Unavailable)?
    }

    // A lock or duplicate-check failure leaves the alert worker alone. An
    // attempted credential write that fails must still suspend delivery.
    async fn configure(
        &self,
        work: impl FnOnce(&mut S, &watch::Sender<()>) -> Result<bool, CommandError> + Send + 'static,
    ) -> Result<bool, CommandError> {
        let mut store = self.store.clone();
        let cancel = self.cancel.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = store
                .lock_configuration()
                .map_err(|_| CommandError::Unavailable)?;
            work(&mut store, &cancel)
        })
        .await
        .map_err(|_| CommandError::Unavailable)?
    }

    async fn apply_change(
        &self,
        revision: PrivateAlertRevision,
        change: Change,
    ) -> Result<DiscordStatus, CommandError> {
        let mut state = self.state.lock().await;
        self.initialize(&mut state).await;
        let status = self.check_revision(&mut state, revision)?;
        let scope = PrivateAlertCredentialScope;
        match change {
            Change::Save(secret) => {
                let record = CredentialRecord::new(secret);
                let stored = record.clone();
                let saved = self
                    .configure(move |store, cancel| {
                        let rows = store
                            .destinations()
                            .map_err(|_| CommandError::Unavailable)?;
                        channels::check_endpoint(&rows, &stored.secret).map_err(
                            |error| match error {
                                ChannelError::DuplicateWebhook => CommandError::DuplicateWebhook,
                                _ => CommandError::Unavailable,
                            },
                        )?;
                        cancel.send_replace(());
                        Ok(store.write(scope, stored).is_ok())
                    })
                    .await?;
                if !saved {
                    return Ok(self.storage_unavailable(&mut state, revision));
                }
                state.record = Some(record);
                state.read_failed = false;
                state.worker.change_policy(
                    revision,
                    PolicyChange::Connection { configured: true },
                    &self.clock,
                );
            }
            Change::Choices(choices) => {
                let mut record = state.record.clone().ok_or(CommandError::Unavailable)?;
                let choices = choices.normalized();
                if status.choices == choices
                    && status.last_result != DeliveryState::StorageUnavailable
                {
                    return Ok(self.report(&mut state));
                }
                record.choices = choices;
                let stored = record.clone();
                let saved = self.configure(move |store, cancel| {
                    // A missing or replaced endpoint makes the cached connection unsafe.
                    let current = store.read(scope);
                    cancel.send_replace(());
                    if !matches!(current, Ok(Some(row)) if row.secret.same_endpoint(&stored.secret)) {
                        return Ok(false);
                    }
                    Ok(store.write(scope, stored).is_ok())
                }).await?;
                if !saved {
                    return Ok(self.storage_unavailable(&mut state, revision));
                }
                state.record = Some(record);
                state
                    .worker
                    .change_policy(revision, PolicyChange::Choices(choices), &self.clock);
            }
            Change::Disconnect => {
                let removed = self
                    .configure(move |store, cancel| {
                        cancel.send_replace(());
                        Ok(store.remove(scope).is_ok())
                    })
                    .await?;
                if !removed {
                    return Ok(self.storage_unavailable(&mut state, revision));
                }
                state.record = None;
                state.read_failed = false;
                state.worker.change_policy(
                    revision,
                    PolicyChange::Connection { configured: false },
                    &self.clock,
                );
            }
            Change::ResetBoss => {
                self.cancel.send_replace(());
                state
                    .worker
                    .change_policy(revision, PolicyChange::Schedule, &self.clock);
            }
        }
        let status = self.report(&mut state);
        self.wake.notify_one();
        Ok(status)
    }

    pub async fn enqueue(
        self: &Arc<Self>,
        candidate: AlertCandidate,
    ) -> Result<DiscordStatus, CommandError> {
        let mut state = self.state.lock().await;
        self.initialize(&mut state).await;
        self.check_revision(&mut state, candidate.revision)?;
        let result = state.worker.enqueue(candidate, &self.clock);
        let status = self.report(&mut state);
        drop(state);
        if result == EnqueueResult::Queued {
            self.start_driver();
            self.wake.notify_one();
        }
        Ok(status)
    }

    pub async fn test(
        self: &Arc<Self>,
        revision: PrivateAlertRevision,
        locale: DiscordLocale,
    ) -> Result<DiscordStatus, CommandError> {
        let mut state = self.state.lock().await;
        self.initialize(&mut state).await;
        self.check_revision(&mut state, revision)?;
        if state.transport.is_none() {
            return Err(CommandError::Busy);
        }
        let Some(active) = self.claim(&mut state, Some(locale)) else {
            let status = self.report(&mut state);
            return match status.last_result {
                DeliveryState::Cooldown
                | DeliveryState::ReplaceRequired
                | DeliveryState::StorageUnavailable => Ok(status),
                _ => Err(CommandError::Unavailable),
            };
        };
        self.report(&mut state);
        let service = Arc::clone(self);
        let task = tauri::async_runtime::spawn(async move { service.deliver(active).await });
        drop(state);
        self.start_driver();
        task.await.map_err(|_| CommandError::Unavailable)
    }

    fn start_driver(self: &Arc<Self>) {
        if !self.driver_started.swap(true, Ordering::Relaxed) {
            let service = Arc::clone(self);
            tauri::async_runtime::spawn(async move { service.drive().await });
        }
    }

    async fn drive(&self) {
        loop {
            let notified = self.wake.notified();
            let (active, cooldown) = {
                let mut state = self.state.lock().await;
                let active = self.claim(&mut state, None);
                let cooldown = state.worker.cooldown_remaining(&self.clock);
                self.report(&mut state);
                (active, cooldown)
            };
            if let Some(active) = active {
                self.deliver(active).await;
            } else if let Some(delay) = cooldown {
                unless(
                    notified,
                    tokio::time::sleep(delay.min(Duration::from_secs(60))),
                )
                .await;
            } else {
                notified.await;
            }
        }
    }

    fn claim(
        &self,
        state: &mut RuntimeState<H>,
        test: Option<DiscordLocale>,
    ) -> Option<Running<H>> {
        if let Some(deadline) = self.uploads.global_deadline(self.clock.monotonic_elapsed()) {
            state.worker.defer_until(deadline);
        }
        let transport = state.transport.take()?;
        if let Some(record) = state.record.as_ref() {
            let dispatch = match test {
                Some(locale) => state.worker.begin_test(locale, &self.clock),
                None => state.worker.begin_dispatch(&self.clock),
            };
            if let Some(dispatch) = dispatch {
                return Some(Running {
                    dispatch,
                    secret: record.secret.clone(),
                    transport,
                    cancel: self.cancel.subscribe(),
                });
            }
        }
        state.transport = Some(transport);
        None
    }

    async fn deliver(&self, mut active: Running<H>) -> DiscordStatus {
        let Dispatch { id, message } = active.dispatch;
        let outcome = unless(
            active.cancel.changed(),
            active.transport.send(&active.secret, message),
        )
        .await;
        let mut state = self.state.lock().await;
        state.transport = Some(active.transport);
        if let Some(outcome) = outcome {
            if let super::boundaries::HttpOutcome::GlobalRateLimited { retry_after } = outcome {
                self.uploads
                    .defer(None, self.clock.monotonic_elapsed(), retry_after);
            }
            state.worker.complete_dispatch(id, outcome, &self.clock);
        } else {
            state.worker.cancel_dispatch(id);
        }
        let status = self.report(&mut state);
        self.wake.notify_one();
        status
    }

    async fn initialize(&self, state: &mut RuntimeState<H>) {
        if state.initialized {
            return;
        }
        let mut store = self.store.clone();
        let revision = state.worker.status(&self.clock).revision;
        match blocking(move || store.read(PrivateAlertCredentialScope)).await {
            Ok(Some(record)) => {
                state.worker.change_policy(
                    revision,
                    PolicyChange::Connection { configured: true },
                    &self.clock,
                );
                let revision = state.worker.status(&self.clock).revision;
                state.worker.change_policy(
                    revision,
                    PolicyChange::Choices(record.choices),
                    &self.clock,
                );
                state.record = Some(record);
                state.read_failed = false;
            }
            Ok(None) => {
                if state.read_failed {
                    state.worker.change_policy(
                        revision,
                        PolicyChange::Connection { configured: false },
                        &self.clock,
                    );
                    state.read_failed = false;
                }
            }
            Err(_) => {
                if !state.read_failed {
                    state.worker.change_policy(
                        revision,
                        PolicyChange::StorageUnavailable,
                        &self.clock,
                    );
                    state.read_failed = true;
                }
            }
        }
        state.initialized = true;
    }

    fn check_revision(
        &self,
        state: &mut RuntimeState<H>,
        revision: PrivateAlertRevision,
    ) -> Result<DiscordStatus, CommandError> {
        let status = state.worker.status(&self.clock);
        if status.revision != revision {
            return Err(CommandError::StaleRevision);
        }
        Ok(status)
    }

    fn report(&self, state: &mut RuntimeState<H>) -> DiscordStatus {
        let status = state.worker.status(&self.clock);
        if state.reported != Some(status) {
            state.reported = Some(status);
            (self.publish)(status);
        }
        status
    }

    fn storage_unavailable(
        &self,
        state: &mut RuntimeState<H>,
        revision: PrivateAlertRevision,
    ) -> DiscordStatus {
        // A failed mutation remains suspended until an explicit mutation succeeds.
        state.read_failed = false;
        state
            .worker
            .change_policy(revision, PolicyChange::StorageUnavailable, &self.clock);
        self.wake.notify_one();
        self.report(state)
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CredentialError> + Send + 'static,
) -> Result<T, CredentialError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| CredentialError::Unavailable)?
}

/// Poll cancellation first, including before the initial HTTP poll.
async fn unless<A: Future, B: Future>(cancel: A, work: B) -> Option<B::Output> {
    let mut cancel = pin!(cancel);
    let mut work = pin!(work);
    poll_fn(|context| {
        if cancel.as_mut().poll(context).is_ready() {
            Poll::Ready(None)
        } else {
            work.as_mut().poll(context).map(Some)
        }
    })
    .await
}
