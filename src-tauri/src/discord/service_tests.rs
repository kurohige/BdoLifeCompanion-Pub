use super::{
    boundaries::{
        AlertHttp, Clock, CredentialError, CredentialStore, HttpOutcome,
        PrivateAlertCredentialScope,
    },
    channels::{Action, ChannelError, ChannelStore, Destination, Records},
    credentials::{CredentialRecord, WebhookSecret},
    formatter::AlertMessage,
    models::{
        decode, AlertCandidate, DeliveryState, DiscordChoices, DiscordLocale, DiscordStatus,
        EpochMillis, PrivateAlertRevision,
    },
    service::{Change, CommandError, Service},
    transport::capture_request,
};
use reqwest::{header, Method, Request};
use serde_json::{json, Value};
use std::{
    future::pending,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::sync::{watch, Notify};

const START_MS: u64 = 100_000;

#[derive(Clone, Default)]
struct FakeStore(Arc<Mutex<Stored>>);

#[derive(Default)]
struct Stored {
    config: Arc<tokio::sync::Mutex<()>>,
    pictures: std::collections::BTreeMap<String, Vec<u8>>,
    scans: usize,
    sequence: usize,
    fail_scan: bool,
    fail_lock: bool,
    fail_write: bool,
    record: Option<CredentialRecord>,
    unavailable: bool,
    reads: usize,
    writes: usize,
}

impl CredentialStore for FakeStore {
    type Record = CredentialRecord;

    fn read(
        &mut self,
        _: PrivateAlertCredentialScope,
    ) -> Result<Option<Self::Record>, CredentialError> {
        let mut stored = self.0.lock().unwrap();
        stored.reads += 1;
        if stored.unavailable {
            return Err(CredentialError::Unavailable);
        }
        Ok(stored.record.clone())
    }

    fn write(
        &mut self,
        _: PrivateAlertCredentialScope,
        record: Self::Record,
    ) -> Result<(), CredentialError> {
        let mut stored = self.0.lock().unwrap();
        if stored.unavailable {
            return Err(CredentialError::Unavailable);
        }
        stored.writes += 1;
        stored.record = Some(record);
        Ok(())
    }

    fn remove(&mut self, _: PrivateAlertCredentialScope) -> Result<(), CredentialError> {
        let mut stored = self.0.lock().unwrap();
        if stored.unavailable {
            return Err(CredentialError::Unavailable);
        }
        stored.record = None;
        Ok(())
    }
}

impl ChannelStore for FakeStore {
    type Guard = tokio::sync::OwnedMutexGuard<()>;

    fn lock_configuration(&self) -> Result<Self::Guard, CredentialError> {
        let config = {
            let stored = self.0.lock().unwrap();
            if stored.fail_lock {
                return Err(CredentialError::Unavailable);
            }
            stored.config.clone()
        };
        Ok(config.blocking_lock_owned())
    }
    fn destinations(&self) -> Result<Records, CredentialError> {
        let mut state = self.0.lock().unwrap();
        state.scans += 1;
        if state.fail_scan {
            return Err(CredentialError::Unavailable);
        }
        Ok(state
            .pictures
            .iter()
            .map(|(id, bytes)| (id.clone(), Destination::decode(id, bytes)))
            .collect())
    }
    fn new_id(&self) -> Result<String, CredentialError> {
        let mut state = self.0.lock().unwrap();
        state.sequence += 1;
        Ok(format!("{:032x}", state.sequence))
    }
    fn put_channel(&self, id: &str, bytes: &[u8]) -> Result<(), CredentialError> {
        let mut state = self.0.lock().unwrap();
        if state.fail_write {
            return Err(CredentialError::Unavailable);
        }
        state.pictures.insert(id.to_owned(), bytes.to_owned());
        Ok(())
    }
    fn remove_channel(&self, id: &str) -> Result<(), CredentialError> {
        let mut state = self.0.lock().unwrap();
        if state.fail_write {
            return Err(CredentialError::Unavailable);
        }
        state.pictures.remove(id);
        Ok(())
    }
}

struct FakeClock(Arc<AtomicU64>);

impl Clock for FakeClock {
    fn now_ms(&self) -> EpochMillis {
        EpochMillis::from_millis(self.0.load(Ordering::Relaxed))
    }
    fn monotonic_elapsed(&self) -> Duration {
        Duration::from_millis(self.now_ms().get() - START_MS)
    }
}

struct FakeHttp {
    calls: Arc<Mutex<Vec<Request>>>,
    started: Arc<Notify>,
    online: Arc<AtomicBool>,
    hold: bool,
}

impl AlertHttp for FakeHttp {
    type Credential = WebhookSecret;
    type Request = AlertMessage;

    async fn send(&mut self, credential: &WebhookSecret, request: AlertMessage) -> HttpOutcome {
        self.calls
            .lock()
            .unwrap()
            .push(capture_request(credential, &request));
        self.started.notify_one();
        if self.hold {
            pending::<()>().await;
        }
        if self.online.load(Ordering::Relaxed) {
            HttpOutcome::Confirmed
        } else {
            HttpOutcome::Uncertain
        }
    }
}

fn secret(id: u32) -> WebhookSecret {
    WebhookSecret::parse(&format!("https://discord.com/api/webhooks/{id}/fixture")).unwrap()
}

/// Synthetic channels used by the native picture integration tests.
#[cfg(windows)]
pub(crate) struct TestChannels(Fixture, FakeStore);
#[cfg(windows)]
impl TestChannels {
    pub(crate) async fn new() -> Self {
        let store = FakeStore::default();
        let f = create(store.clone(), false);
        f.save().await;
        f.service.channels(add("Guild", 2)).await.unwrap();
        f.service.channels(add("Kitchen", 3)).await.unwrap();
        assert!(f.calls.lock().unwrap().is_empty());
        Self(f, store)
    }

    pub(crate) fn gateway(&self) -> impl super::upload::Gateway {
        self.0.service.clone()
    }
    pub(crate) fn advance(&self, ms: u64) {
        self.0.now_ms.fetch_add(ms, Ordering::Relaxed);
    }
    pub(crate) async fn cooled(&self) -> Vec<String> {
        use crate::session_sharing::SharingChannelState;
        self.0
            .service
            .channels(Action::List)
            .await
            .unwrap()
            .into_iter()
            .filter(|row| {
                assert_eq!(
                    row.retry_at_ms.is_some(),
                    row.state == SharingChannelState::Cooldown
                );
                row.state == SharingChannelState::Cooldown
            })
            .map(|row| row.label.as_str().to_owned())
            .collect()
    }
    pub(crate) async fn replace(&self) {
        self.0
            .service
            .channels(Action::Replace {
                id: format!("{:032x}", 1),
                revision: 1.try_into().unwrap(),
                secret: secret(4),
            })
            .await
            .unwrap();
    }
    pub(crate) fn private_conflict(&self) {
        self.1 .0.lock().unwrap().record = Some(CredentialRecord::new(secret(2)));
    }
    pub(crate) async fn alert_test_blocked(&self) -> bool {
        let revision = self.0.service.status().await.revision;
        let result = self
            .0
            .service
            .test(revision, DiscordLocale::En)
            .await
            .unwrap();
        result.last_result == DeliveryState::Cooldown && self.0.calls.lock().unwrap().is_empty()
    }
    pub(crate) async fn hold_config(&self) -> tokio::sync::OwnedMutexGuard<()> {
        let lock = self.1 .0.lock().unwrap().config.clone();
        lock.lock_owned().await
    }
}

struct Fixture {
    service: Arc<Service<FakeStore, FakeHttp, FakeClock>>,
    calls: Arc<Mutex<Vec<Request>>>,
    started: Arc<Notify>,
    online: Arc<AtomicBool>,
    now_ms: Arc<AtomicU64>,
    status: watch::Receiver<DiscordStatus>,
}

fn create(store: FakeStore, hold: bool) -> Fixture {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let started = Arc::new(Notify::new());
    let online = Arc::new(AtomicBool::new(true));
    let now_ms = Arc::new(AtomicU64::new(START_MS));
    let (publish, status) = watch::channel(DiscordStatus::default());
    let transport = FakeHttp {
        calls: calls.clone(),
        started: started.clone(),
        online: online.clone(),
        hold,
    };
    let service = Arc::new(Service::new(
        store,
        transport,
        FakeClock(now_ms.clone()),
        move |status| {
            publish.send_replace(status);
        },
    ));
    Fixture {
        service,
        calls,
        started,
        online,
        now_ms,
        status,
    }
}

impl Fixture {
    async fn save(&self) -> DiscordStatus {
        let revision = self.service.status().await.revision;
        self.service
            .change(revision, Change::Save(secret(1)))
            .await
            .unwrap()
    }

    async fn choose(&self, choices: DiscordChoices) -> PrivateAlertRevision {
        let current = self.service.status().await;
        self.service
            .change(current.revision, Change::Choices(choices))
            .await
            .unwrap()
            .revision
    }

    async fn wait_for(&mut self, state: DeliveryState) -> DiscordStatus {
        let status = tokio::time::timeout(
            Duration::from_secs(2),
            self.status.wait_for(|status| status.last_result == state),
        )
        .await
        .unwrap()
        .unwrap();
        *status
    }
}

fn assert_requests(calls: &[Request], endpoint: &str, expected_content: &[&str]) {
    assert_eq!(calls.len(), expected_content.len());
    for (request, content) in calls.iter().zip(expected_content) {
        assert_eq!(request.method(), Method::POST);
        assert_eq!(request.url().as_str(), format!("{endpoint}?wait=true"));
        assert_eq!(request.headers().len(), 1);
        assert_eq!(request.headers()[header::CONTENT_TYPE], "application/json");
        let body = request.body().unwrap().as_bytes().unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(body).unwrap(),
            json!({"content": content, "allowed_mentions": {"parse": []}, "flags": 4}),
        );
    }
}

fn add(label: &str, id: u32) -> Action {
    Action::Add {
        label: label.to_owned(),
        secret: secret(id),
    }
}

#[test]
fn picture_changes_are_scoped_versioned_and_survive_restart() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let f = create(store.clone(), false);
        assert_eq!(store.0.lock().unwrap().scans, 0);
        let rows = f
            .service
            .channels(add("  Guild  ", 87654321))
            .await
            .unwrap();
        let row = &rows[0];
        let id = row.id.as_str().to_owned();
        let rev = row.revision;
        assert_eq!(row.label.as_str(), "Guild");
        let wire = serde_json::to_value(row).unwrap();
        assert_eq!(
            wire,
            json!({"label":"Guild","id":id,"revision":1,"state":"ready"})
        );
        for marker in ["87654321", "fixture", "webhook", "https:"] {
            assert!(!wire.to_string().contains(marker));
        }
        let restart = create(store.clone(), false);
        assert_eq!(restart.service.channels(Action::List).await.unwrap(), rows);
        assert!(create(FakeStore::default(), false)
            .service
            .channels(Action::List)
            .await
            .unwrap()
            .is_empty());
        let check = |label: &str| {
            f.service.channels(Action::CheckLabel {
                label: label.to_owned(),
            })
        };
        assert_eq!(check(" Fishing ").await.unwrap(), rows);
        assert_eq!(check("GUILD").await, Err(ChannelError::DuplicateLabel));
        assert_eq!(check("a/b").await, Err(ChannelError::InvalidLabel));
        assert_eq!(
            f.service.channels(add("gUiLd", 2)).await,
            Err(ChannelError::DuplicateLabel)
        );
        assert_eq!(
            f.service.channels(add("Different", 87654321)).await,
            Err(ChannelError::DuplicateWebhook)
        );
        let renamed = f
            .service
            .channels(Action::Rename {
                id: id.clone(),
                revision: rev,
                label: "Cocina".into(),
            })
            .await
            .unwrap();
        assert_eq!(renamed[0].id, row.id);
        assert_eq!(renamed[0].revision.get(), 2);
        let remove = |revision| Action::Remove {
            id: id.clone(),
            revision,
        };
        assert_eq!(
            restart.service.channels(remove(rev)).await,
            Err(ChannelError::Stale)
        );
        let replace = || Action::Replace {
            id: id.clone(),
            revision: renamed[0].revision,
            secret: secret(4),
        };
        let original = store.0.lock().unwrap().pictures.clone();
        store.0.lock().unwrap().fail_write = true;
        assert_eq!(
            f.service.channels(replace()).await,
            Err(ChannelError::Unavailable)
        );
        assert_eq!(
            f.service.channels(remove(renamed[0].revision)).await,
            Err(ChannelError::Unavailable)
        );
        assert_eq!(store.0.lock().unwrap().pictures, original);
        store.0.lock().unwrap().fail_write = false;
        let replaced = f.service.channels(replace()).await.unwrap();
        assert_eq!(replaced[0].revision.get(), 3);
        assert_eq!(replaced[0].label.as_str(), "Cocina");
        assert_eq!(replaced[0].id, row.id);
        assert!(restart
            .service
            .channels(remove(replaced[0].revision))
            .await
            .unwrap()
            .is_empty());
        assert!(f.service.channels(Action::List).await.unwrap().is_empty());
        assert!(f.calls.lock().unwrap().is_empty());
    });
}

#[test]
fn duplicate_ids_in_both_roles_preserve_opt_ins_and_private_delivery() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let f = create(store.clone(), false);
        f.save().await;
        f.choose(DiscordChoices {
            timer_expiry: true,
            ..Default::default()
        })
        .await;
        let previous = f.service.status().await;
        assert_eq!(store.0.lock().unwrap().scans, 1);
        let changed_token = |id| {
            WebhookSecret::parse(&format!("https://discord.com/api/webhooks/{id}/rotated")).unwrap()
        };
        assert_eq!(
            f.service
                .channels(Action::Add {
                    label: "Taken".into(),
                    secret: changed_token(1)
                })
                .await,
            Err(ChannelError::DuplicateWebhook)
        );
        let channels = f.service.channels(add("Guild", 2)).await.unwrap();
        let row = &channels[0];
        let replace = |secret| Action::Replace {
            id: row.id.as_str().into(),
            revision: row.revision,
            secret,
        };
        assert_eq!(
            f.service.channels(replace(secret(1))).await,
            Err(ChannelError::DuplicateWebhook)
        );
        assert_eq!(
            f.service
                .change(previous.revision, Change::Save(changed_token(2)))
                .await,
            Err(CommandError::DuplicateWebhook)
        );
        assert_eq!(f.service.status().await, previous);
        assert!(previous.choices.timer_expiry);
        let rotated = f.service.channels(replace(changed_token(2))).await.unwrap();
        assert_eq!(rotated[0].revision.get(), 2);
        assert!(f.calls.lock().unwrap().is_empty());
        let scans = store.0.lock().unwrap().scans;
        store.0.lock().unwrap().fail_scan = true;
        let status = f
            .service
            .test(previous.revision, DiscordLocale::En)
            .await
            .unwrap();
        assert_eq!(status.last_result, DeliveryState::Sent);
        assert_eq!(store.0.lock().unwrap().scans, scans);
        assert_eq!(
            f.calls.lock().unwrap()[0].url().as_str(),
            format!("{}?wait=true", secret(1).endpoint())
        );
        assert_eq!(
            f.service.channels(Action::List).await,
            Err(ChannelError::Unavailable)
        );
        assert_eq!(
            f.service
                .change(status.revision, Change::Save(secret(3)))
                .await,
            Err(CommandError::Unavailable)
        );
        assert_eq!(f.service.status().await, status);
    });
}

#[test]
fn configuration_lock_failure_keeps_healthy_personal_alerts_running() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let f = create(store.clone(), false);
        f.save().await;
        f.choose(DiscordChoices {
            timer_expiry: true,
            ..Default::default()
        })
        .await;
        let before = f.service.status().await;
        store.0.lock().unwrap().fail_lock = true;
        for change in [
            Change::Save(secret(4)),
            Change::Disconnect,
            Change::Choices(DiscordChoices::default()),
        ] {
            assert_eq!(
                f.service.change(before.revision, change).await,
                Err(CommandError::Unavailable)
            );
            assert_eq!(f.service.status().await, before);
        }
        assert_eq!(
            f.service.channels(add("Guild", 3)).await,
            Err(ChannelError::Unavailable)
        );
        assert_eq!(
            f.service
                .test(before.revision, DiscordLocale::En)
                .await
                .unwrap()
                .last_result,
            DeliveryState::Sent
        );
    });
}

#[test]
fn corrupted_destinations_are_removable_but_never_used_for_configuration() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let f = create(store.clone(), false);
        for label in [
            "",
            "  ",
            "line\nfeed",
            "https://discord.com/api/webhooks/1/private",
            "example.com",
            "\u{202e}name",
            &"Á".repeat(65),
        ] {
            assert_eq!(
                f.service.channels(add(label, 1)).await,
                Err(ChannelError::InvalidLabel)
            );
        }
        let id = "b".repeat(32);
        store
            .0
            .lock()
            .unwrap()
            .pictures
            .insert(id.clone(), b"private-unreadable".to_vec());
        let list = f.service.channels(Action::List).await.unwrap();
        assert_eq!(
            serde_json::to_value(&list[0]).unwrap(),
            json!({"id":id,"revision":0,"state":"unavailable","label":"Unavailable"})
        );
        assert_eq!(
            f.service.channels(add("New", 4)).await,
            Err(ChannelError::Unavailable)
        );
        let rev = f.service.status().await.revision;
        assert_eq!(
            f.service.change(rev, Change::Save(secret(1))).await,
            Err(CommandError::Unavailable)
        );
        f.service
            .channels(Action::Remove {
                id,
                revision: list[0].revision,
            })
            .await
            .unwrap();
        assert_eq!(f.service.channels(add("Nueva", 4)).await.unwrap().len(), 1);
    });
}

#[test]
fn overlapping_processes_cannot_claim_one_webhook_or_restore_a_stale_endpoint() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let a = create(store.clone(), false);
        let b = create(store.clone(), false);
        let rev = a.service.status().await.revision;
        let alert = tauri::async_runtime::spawn(async move {
            a.service.change(rev, Change::Save(secret(7))).await
        });
        let picture =
            tauri::async_runtime::spawn(async move { b.service.channels(add("Other", 7)).await });
        assert!(matches!(
            (alert.await.unwrap(), picture.await.unwrap()),
            (Ok(_), Err(ChannelError::DuplicateWebhook))
                | (Err(CommandError::DuplicateWebhook), Ok(_))
        ));
        let store = FakeStore::default();
        let first = create(store.clone(), false);
        let saved = first.save().await;
        let other = create(store.clone(), false);
        let rev = other.service.status().await.revision;
        other
            .service
            .change(rev, Change::Save(secret(2)))
            .await
            .unwrap();
        other
            .service
            .channels(add("Old personal", 1))
            .await
            .unwrap();
        let stale = first
            .service
            .change(
                saved.revision,
                Change::Choices(DiscordChoices {
                    reminders: true,
                    ..Default::default()
                }),
            )
            .await
            .unwrap();
        assert_eq!(stale.last_result, DeliveryState::StorageUnavailable);
        assert!(store
            .0
            .lock()
            .unwrap()
            .record
            .as_ref()
            .unwrap()
            .secret
            .same_endpoint(&secret(2)));
    });
}

#[test]
fn read_failure_can_be_retried_and_failed_mutations_stay_suspended() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        {
            let mut stored = store.0.lock().unwrap();
            stored.record = Some(CredentialRecord::new(secret(1)));
            stored.unavailable = true;
        }
        let Fixture { service, calls, .. } = create(store.clone(), false);
        assert_eq!(store.0.lock().unwrap().reads, 0);
        assert_eq!(
            service.status().await.last_result,
            DeliveryState::StorageUnavailable
        );
        store.0.lock().unwrap().unavailable = false;
        let recovered = service.status().await;
        assert!(recovered.configured);
        assert_eq!(store.0.lock().unwrap().reads, 2);
        assert!(calls.lock().unwrap().is_empty());

        store.0.lock().unwrap().unavailable = true;
        let choices = DiscordChoices {
            timer_expiry: true,
            ..DiscordChoices::default()
        };
        let failed = service
            .change(recovered.revision, Change::Choices(choices))
            .await
            .unwrap();
        assert_eq!(failed.last_result, DeliveryState::StorageUnavailable);
        assert!(!failed.choices.timer_expiry);
        store.0.lock().unwrap().unavailable = false;
        assert_eq!(service.status().await, failed);
        // Opt-in writes re-read the endpoint under the shared configuration lock.
        assert_eq!(store.0.lock().unwrap().reads, 3);
        assert!(
            service
                .change(failed.revision, Change::Choices(choices))
                .await
                .unwrap()
                .choices
                .timer_expiry
        );

        let enabled = service.status().await;
        store.0.lock().unwrap().unavailable = true;
        let failed = service
            .change(enabled.revision, Change::Disconnect)
            .await
            .unwrap();
        assert_eq!(failed.last_result, DeliveryState::StorageUnavailable);
        assert_eq!(
            service
                .test(failed.revision, DiscordLocale::En)
                .await
                .unwrap(),
            failed
        );
        assert!(calls.lock().unwrap().is_empty());
        store.0.lock().unwrap().unavailable = false;
        assert!(
            !service
                .change(failed.revision, Change::Disconnect)
                .await
                .unwrap()
                .configured
        );
        assert!(store.0.lock().unwrap().record.is_none());
    });
}

#[test]
fn simultaneous_replacements_are_serial_and_test_uses_only_the_winning_destination() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let Fixture { service, calls, .. } = create(store.clone(), false);
        let revision = service.status().await.revision;
        let first = Arc::clone(&service);
        let second = Arc::clone(&service);
        let a = tauri::async_runtime::spawn(async move {
            first.change(revision, Change::Save(secret(1))).await
        });
        let b = tauri::async_runtime::spawn(async move {
            second.change(revision, Change::Save(secret(2))).await
        });
        let (a, b) = (a.await.unwrap(), b.await.unwrap());
        assert_eq!(a.is_ok() as u8 + b.is_ok() as u8, 1);
        assert!(a.err().or(b.err()) == Some(CommandError::StaleRevision));
        assert_eq!(store.0.lock().unwrap().writes, 1);
        assert!(calls.lock().unwrap().is_empty());
        let status = service.status().await;
        assert_eq!(
            service
                .test(status.revision, DiscordLocale::Es)
                .await
                .unwrap()
                .last_result,
            DeliveryState::Sent
        );
        let expected = store
            .0
            .lock()
            .unwrap()
            .record
            .as_ref()
            .unwrap()
            .secret
            .endpoint();
        assert_requests(
            &calls.lock().unwrap(),
            &expected,
            &["BDO Life Companion · Este es un aviso de prueba."],
        );
    });
}

#[test]
fn busy_test_is_rejected_and_policy_change_cancels_the_active_future() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let Fixture {
            service,
            calls,
            started,
            ..
        } = create(store, true);
        let revision = service.status().await.revision;
        let configured = service
            .change(revision, Change::Save(secret(1)))
            .await
            .unwrap();
        let background = Arc::clone(&service);
        let attempt = tauri::async_runtime::spawn(async move {
            background
                .test(configured.revision, DiscordLocale::En)
                .await
        });
        tokio::time::timeout(Duration::from_secs(2), started.notified())
            .await
            .unwrap();
        assert_eq!(
            service.test(configured.revision, DiscordLocale::En).await,
            Err(CommandError::Busy)
        );
        let reset = service
            .change(configured.revision, Change::ResetBoss)
            .await
            .unwrap();
        let cancelled = tokio::time::timeout(Duration::from_secs(2), attempt)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(cancelled, reset);
        assert_eq!(calls.lock().unwrap().len(), 1);
    });
}

#[test]
fn restored_opt_in_dispatches_once_and_a_replacement_clears_consent() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let mut saved = CredentialRecord::new(secret(1));
        saved.choices.timer_expiry = true;
        store.0.lock().unwrap().record = Some(saved);
        let Fixture {
            service,
            calls,
            started,
            ..
        } = create(store, false);
        let status = service.status().await;
        assert!(status.choices.timer_expiry);
        assert!(calls.lock().unwrap().is_empty());
        let expiry = |revision, id: &str| {
            super::models::decode(
                &serde_json::json!({"revision":revision, "observedMs":100_000, "locale":"en",
                "data":{"kind":"timer", "runId":id, "finishedMs":100_000}})
                .to_string(),
            )
            .unwrap()
        };
        service
            .enqueue(expiry(status.revision, "first"))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), started.notified())
            .await
            .unwrap();
        service
            .enqueue(expiry(status.revision, "first"))
            .await
            .unwrap();
        let replaced = service
            .change(status.revision, Change::Save(secret(2)))
            .await
            .unwrap();
        assert_eq!(replaced.choices, DiscordChoices::default());
        let result = service
            .enqueue(expiry(replaced.revision, "second"))
            .await
            .unwrap();
        assert_eq!(result.last_result, DeliveryState::Idle);
        assert_requests(
            &calls.lock().unwrap(),
            &secret(1).endpoint(),
            &["Your Grinding / Hunting timer has finished."],
        );
    });
}

fn candidate(
    revision: PrivateAlertRevision,
    locale: DiscordLocale,
    now_ms: u64,
    data: &Value,
) -> AlertCandidate {
    decode(
        &json!({"revision": revision, "locale": locale, "observedMs": now_ms, "data": data})
            .to_string(),
    )
    .unwrap()
}

#[test]
fn fresh_saved_and_restarted_default_choices_send_zero_requests() {
    async fn assert_silent(fixture: &Fixture, configured: bool) {
        let status = fixture.service.status().await;
        assert_eq!(status.configured, configured);
        assert_eq!(status.choices, DiscordChoices::default());
        for data in [
            json!({"kind": "boss", "region": "EU", "bossIds": ["kzarka"], "spawnMs": START_MS + 300_000}),
            json!({"kind": "reminder", "occurrence": "sample-due", "dueMs": START_MS}),
            json!({"kind": "timer", "runId": "sample-run", "finishedMs": START_MS}),
        ] {
            let result = fixture
                .service
                .enqueue(candidate(
                    status.revision,
                    DiscordLocale::En,
                    START_MS,
                    &data,
                ))
                .await
                .unwrap();
            assert_eq!(result, status);
        }
        assert!(fixture.calls.lock().unwrap().is_empty());
    }

    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let initial = create(store.clone(), false);
        assert_silent(&initial, false).await;
        initial.save().await;
        assert_silent(&initial, true).await;
        drop(initial);
        assert_silent(&create(store, false), true).await;
    });
}

#[test]
fn one_serialized_request_per_eligible_occurrence_matches_both_private_previews() {
    tauri::async_runtime::block_on(async {
        // The channel examples and Settings copy are checked as literal output.
        for (locale, title, expected) in [
            (
                DiscordLocale::En,
                "Feed the horse",
                [
                    "EU · Kzarka spawns in 5 min.",
                    "Your Grinding / Hunting timer has finished.",
                    "You have a Scratchpad reminder.",
                    "Reminder — Feed the horse",
                    "You have 3 Scratchpad reminders.",
                    "BDO Life Companion · This is a test notification.",
                ],
            ),
            (
                DiscordLocale::Es,
                "Alimentar al caballo",
                [
                    "EU · Kzarka aparece en 5 min.",
                    "Ha terminado el temporizador de Farmeo / Caza.",
                    "Tienes un recordatorio en el bloc de notas.",
                    "Recordatorio — Alimentar al caballo",
                    "Tienes 3 recordatorios en el bloc de notas.",
                    "BDO Life Companion · Este es un aviso de prueba.",
                ],
            ),
        ] {
            let mut fixture = create(FakeStore::default(), false);
            fixture.save().await;
            let generic = DiscordChoices {
                reminders: true,
                ..DiscordChoices::default()
            };
            let titled = DiscordChoices {
                include_reminder_titles: true,
                ..generic
            };
            let due_ms = START_MS + 2;
            let cases = [
                (
                    DiscordChoices {
                        boss_warnings: true,
                        ..DiscordChoices::default()
                    },
                    START_MS,
                    json!({"kind": "boss", "region": "EU", "bossIds": ["kzarka"], "spawnMs": START_MS + 300_000}),
                ),
                (
                    DiscordChoices {
                        timer_expiry: true,
                        ..DiscordChoices::default()
                    },
                    START_MS + 1,
                    json!({"kind": "timer", "runId": "sample-opaque-run", "finishedMs": START_MS + 1}),
                ),
                (
                    generic,
                    due_ms,
                    json!({"kind": "reminder", "occurrence": "sample-generic", "dueMs": due_ms, "title": "sample private title"}),
                ),
                (
                    titled,
                    due_ms,
                    json!({"kind": "reminder", "occurrence": "sample-titled", "dueMs": due_ms, "title": title}),
                ),
                (
                    titled,
                    due_ms,
                    json!({"kind": "reminderBatch", "items": [
                        {"occurrence": "sample-group-a", "dueMs": due_ms},
                        {"occurrence": "sample-group-b", "dueMs": due_ms},
                        {"occurrence": "sample-group-c", "dueMs": due_ms}
                    ]}),
                ),
            ];
            for (index, (choices, now_ms, data)) in cases.into_iter().enumerate() {
                let revision = fixture.choose(choices).await;
                fixture.now_ms.store(now_ms, Ordering::Relaxed);
                let event = || candidate(revision, locale, now_ms, &data);
                assert_eq!(
                    fixture.service.enqueue(event()).await.unwrap().last_result,
                    DeliveryState::Queued
                );
                let sent = fixture.wait_for(DeliveryState::Sent).await;
                assert_eq!(fixture.service.enqueue(event()).await.unwrap(), sent);
                assert_eq!(fixture.calls.lock().unwrap().len(), index + 1);
            }
            let revision = fixture.service.status().await.revision;
            assert_eq!(
                fixture
                    .service
                    .test(revision, locale)
                    .await
                    .unwrap()
                    .last_result,
                DeliveryState::Sent
            );
            assert_requests(
                &fixture.calls.lock().unwrap(),
                &secret(1).endpoint(),
                &expected,
            );
        }
    });
}

#[test]
fn offline_attempts_are_not_replayed_and_restart_respects_reminder_consent_and_disconnect() {
    tauri::async_runtime::block_on(async {
        let store = FakeStore::default();
        let mut fixture = create(store.clone(), false);
        fixture.save().await;
        let choices = DiscordChoices {
            reminders: true,
            ..DiscordChoices::default()
        };
        let revision = fixture.choose(choices).await;
        let due = |revision, now, occurrence, due_ms| {
            candidate(
                revision,
                DiscordLocale::En,
                now,
                &json!({"kind": "reminder", "occurrence": occurrence, "dueMs": due_ms}),
            )
        };
        let first_due = START_MS + 1;
        fixture.now_ms.store(first_due, Ordering::Relaxed);
        fixture.online.store(false, Ordering::Relaxed);
        fixture
            .service
            .enqueue(due(revision, first_due, "sample-offline", first_due))
            .await
            .unwrap();
        let failed = fixture.wait_for(DeliveryState::Uncertain).await;
        assert_eq!(
            serde_json::to_value(failed).unwrap(),
            json!({
                "configured": true, "revision": revision, "lastResult": "uncertain",
                "choices": {
                    "bossWarnings": false, "reminders": true,
                    "timerExpiry": false, "includeReminderTitles": false
                }
            }),
        );
        fixture.online.store(true, Ordering::Relaxed);
        assert_eq!(
            fixture
                .service
                .enqueue(due(revision, first_due, "sample-offline", first_due))
                .await
                .unwrap(),
            failed
        );
        fixture
            .service
            .enqueue(due(revision, first_due, "sample-recovered", first_due))
            .await
            .unwrap();
        fixture.wait_for(DeliveryState::Sent).await;
        let reminder = "You have a Scratchpad reminder.";
        assert_requests(
            &fixture.calls.lock().unwrap(),
            &secret(1).endpoint(),
            &[reminder, reminder],
        );
        drop(fixture);

        let mut restarted = create(store.clone(), false);
        let restart_ms = first_due + 1;
        restarted.now_ms.store(restart_ms, Ordering::Relaxed);
        let restored = restarted.service.status().await;
        assert!(restored.configured);
        assert_eq!(restored.choices, choices);
        assert_eq!(
            restarted
                .service
                .enqueue(due(
                    restored.revision,
                    restart_ms,
                    "sample-offline",
                    first_due
                ))
                .await
                .unwrap(),
            restored
        );
        assert!(restarted.calls.lock().unwrap().is_empty());
        let next_due = restart_ms + 1;
        restarted.now_ms.store(next_due, Ordering::Relaxed);
        restarted
            .service
            .enqueue(due(
                restored.revision,
                next_due,
                "sample-after-restart",
                next_due,
            ))
            .await
            .unwrap();
        restarted.wait_for(DeliveryState::Sent).await;
        let disconnected = restarted
            .service
            .change(restored.revision, Change::Disconnect)
            .await
            .unwrap();
        assert!(!disconnected.configured);
        assert_eq!(disconnected.choices, DiscordChoices::default());
        assert!(store.0.lock().unwrap().record.is_none());
        assert_eq!(
            restarted
                .service
                .enqueue(due(
                    disconnected.revision,
                    next_due,
                    "sample-after-disconnect",
                    next_due
                ))
                .await
                .unwrap(),
            disconnected
        );
        assert_requests(
            &restarted.calls.lock().unwrap(),
            &secret(1).endpoint(),
            &[reminder],
        );
        let disconnected_restart = create(store, false);
        assert!(!disconnected_restart.service.status().await.configured);
        assert!(disconnected_restart.calls.lock().unwrap().is_empty());
    });
}
