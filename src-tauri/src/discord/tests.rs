use super::boundaries::*;
use super::models::*;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use std::future::{ready, Future};
use std::time::Duration;

const FIXTURES: &str = include_str!("../../tests/fixtures/discord-private-alerts.json");

fn fixtures() -> Value {
    serde_json::from_str(FIXTURES).unwrap()
}

fn assert_round_trip<T: DeserializeOwned + Serialize>(value: &Value) {
    let decoded = decode::<T>(&value.to_string()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), *value);
}

#[test]
fn shared_fixtures_round_trip_in_both_locales() {
    let fixtures = fixtures();
    for candidate in fixtures["candidates"].as_object().unwrap().values() {
        assert_round_trip::<AlertCandidate>(candidate);
    }

    for last_result in fixtures["deliveryStates"].as_array().unwrap() {
        let mut status = fixtures["cooldownStatus"].clone();
        status["lastResult"] = last_result.clone();
        assert_round_trip::<DiscordStatus>(&status);
    }
    assert_round_trip::<DiscordStatus>(&fixtures["freshStatus"]);

    let mut boss_group = fixtures["candidates"]["bossGroup"].clone();
    boss_group["data"]["bossIds"] = fixtures["bossIds"].clone();
    for region in fixtures["regions"].as_array().unwrap() {
        boss_group["data"]["region"] = region.clone();
        assert_round_trip::<AlertCandidate>(&boss_group);
    }
}

#[test]
fn unknown_bosses_use_an_opaque_fallback() {
    let mut candidate = fixtures()["candidates"]["bossGroup"].clone();
    candidate["data"]["bossIds"] = json!(["kzarka", "fixture-future-boss"]);
    let decoded = decode::<AlertCandidate>(&candidate.to_string()).unwrap();
    assert!(matches!(
        &decoded.data,
        AlertData::Boss { boss_ids, .. }
            if boss_ids == &[BossId::Kzarka, BossId::Unknown]
    ));
    assert_eq!(
        serde_json::to_value(decoded).unwrap()["data"]["bossIds"],
        json!(["kzarka", "unknown"])
    );
}

#[test]
fn candidates_reject_wrong_shapes_and_extra_fields() {
    let fixtures = fixtures();
    let timer = &fixtures["candidates"]["firstTimer"];
    let mut missing_revision = timer.clone();
    missing_revision.as_object_mut().unwrap().remove("revision");
    let positional = json!([2, "en", timer["observedMs"], timer["data"]]);
    let mut bad_candidates = vec![missing_revision, positional, json!(null)];

    for (field, invalid) in [
        ("destination", json!("fixture-destination")),
        ("webhookUrl", json!("fixture-credential")),
        ("locale", json!("fr")),
        ("locale", json!({"en": null})),
        ("revision", json!(-1)),
        ("revision", json!(1.5)),
        ("revision", json!(9_007_199_254_740_992_u64)),
        ("observedMs", json!("1800000000000")),
        ("observedMs", json!(9_007_199_254_740_992_u64)),
        ("data", json!(["timer", "fixture-run-a", 1])),
    ] {
        let mut invalid_candidate = timer.clone();
        invalid_candidate[field] = invalid;
        bad_candidates.push(invalid_candidate);
    }

    for (sample, field, invalid) in [
        ("firstTimer", "runId", json!(7)),
        ("firstTimer", "finishedMs", json!(-1)),
        ("firstTimer", "kind", json!("share")),
        ("firstTimer", "content", json!("fixture-body")),
        (
            "firstTimer",
            "sessionResults",
            json!({"loot": ["fixture-item"], "silver": 99}),
        ),
        ("bossGroup", "region", json!("APAC")),
        ("bossGroup", "region", json!({"EU": null})),
        ("bossGroup", "bossIds", json!([17])),
        ("bossGroup", "bossIds", json!([{"kzarka": null}])),
        ("bossGroup", "bossIds", json!([""])),
        ("bossGroup", "bossIds", json!(["unknown id"])),
        ("genericReminder", "occurrence", json!({})),
        ("genericReminder", "title", json!(null)),
        ("genericReminder", "title", json!(15)),
        ("genericReminder", "noteBody", json!("fixture-note")),
        ("reminderBatch", "title", json!("fixture-title")),
        ("reminderBatch", "items", json!([["fixture-id", 1]])),
        (
            "reminderBatch",
            "items",
            json!([{"occurrence": "fixture-id", "dueMs": 1, "title": "fixture-title"}]),
        ),
    ] {
        let mut invalid_candidate = fixtures["candidates"][sample].clone();
        invalid_candidate["data"][field] = invalid;
        bad_candidates.push(invalid_candidate);
    }

    for candidate in bad_candidates {
        assert_eq!(
            decode::<AlertCandidate>(&candidate.to_string()).unwrap_err(),
            DecodeError::InvalidData,
            "{candidate}"
        );
    }

    let timer_json = timer.to_string();
    let duplicate = format!(r#"{{"revision":2,{}"#, &timer_json[1..]);
    assert_eq!(
        decode::<AlertCandidate>(&duplicate).unwrap_err(),
        DecodeError::InvalidData
    );
}

#[test]
fn status_rejects_malformed_and_unsanitized_data() {
    let mut fresh = fixtures()["freshStatus"].clone();
    for (field, invalid) in [
        ("lastResult", json!("fixture-raw-error")),
        ("lastResult", json!({"idle": null})),
        ("retryAtMs", json!(null)),
        ("credential", json!("fixture-only")),
        ("choices", json!([false, false, false, false])),
        (
            "choices",
            json!({"bossWarnings": false, "reminders": false, "timerExpiry": false}),
        ),
    ] {
        let mut status = fresh.clone();
        status[field] = invalid;
        assert_eq!(
            decode::<DiscordStatus>(&status.to_string()).unwrap_err(),
            DecodeError::InvalidData
        );
    }
    fresh["choices"]["includeReminderTitles"] = json!("false");
    assert_eq!(
        decode::<DiscordStatus>(&fresh.to_string()).unwrap_err(),
        DecodeError::InvalidData
    );
}

#[test]
fn diagnostics_contain_only_safe_information() {
    let fixtures = fixtures();
    let candidate = &fixtures["candidates"]["titledReminder"];
    let decoded = decode::<AlertCandidate>(&candidate.to_string()).unwrap();
    assert_eq!(format!("{decoded:?}"), "AlertCandidate { .. }");

    let mut invalid = candidate.clone();
    invalid["locale"] = json!("fixture-private-text");
    let error = decode::<AlertCandidate>(&invalid.to_string()).unwrap_err();
    assert_eq!(error.to_string(), "Invalid Discord data");
    assert_eq!(format!("{error:?}"), "InvalidData");
    assert!(std::error::Error::source(&error).is_none());
}

struct FakeClock {
    now_ms: EpochMillis,
    elapsed: Duration,
}

impl Clock for FakeClock {
    fn now_ms(&self) -> EpochMillis {
        self.now_ms
    }

    fn monotonic_elapsed(&self) -> Duration {
        self.elapsed
    }
}

#[derive(Default)]
struct FakeCredentials {
    record: Option<()>,
    unavailable: bool,
    writes: usize,
    removals: usize,
}

impl CredentialStore for FakeCredentials {
    type Record = ();

    fn read(&mut self, _: PrivateAlertCredentialScope) -> Result<Option<()>, CredentialError> {
        if self.unavailable {
            return Err(CredentialError::Unavailable);
        }
        Ok(self.record)
    }

    fn write(
        &mut self,
        _: PrivateAlertCredentialScope,
        record: Self::Record,
    ) -> Result<(), CredentialError> {
        if self.unavailable {
            return Err(CredentialError::Unavailable);
        }
        self.writes += 1;
        self.record = Some(record);
        Ok(())
    }

    fn remove(&mut self, _: PrivateAlertCredentialScope) -> Result<(), CredentialError> {
        if self.unavailable {
            return Err(CredentialError::Unavailable);
        }
        self.removals += 1;
        self.record = None;
        Ok(())
    }
}

struct FakeHttp {
    requests: usize,
    outcome: HttpOutcome,
}

impl AlertHttp for FakeHttp {
    type Credential = ();
    type Request = ();

    fn send(&mut self, _: &(), _: ()) -> impl Future<Output = HttpOutcome> + Send {
        self.requests += 1;
        ready(self.outcome)
    }
}

#[test]
fn fresh_status_is_disconnected_with_all_choices_off() {
    assert_eq!(
        serde_json::to_value(DiscordStatus::default()).unwrap(),
        fixtures()["freshStatus"]
    );
}

#[test]
fn fake_boundaries_control_time_availability_and_delivery() {
    let mut clock = FakeClock {
        now_ms: serde_json::from_value(json!(1_800_000_000_000_u64)).unwrap(),
        elapsed: Duration::ZERO,
    };
    let initial_wall_time = clock.now_ms();
    clock.elapsed += Duration::from_secs(2);
    assert_eq!(clock.now_ms(), initial_wall_time);
    assert_eq!(clock.monotonic_elapsed(), Duration::from_secs(2));

    let scope = PrivateAlertCredentialScope;
    let mut credentials = FakeCredentials::default();
    assert_eq!(credentials.read(scope), Ok(None));
    assert_eq!(credentials.write(scope, ()), Ok(()));
    assert_eq!(credentials.read(scope), Ok(Some(())));
    credentials.unavailable = true;
    assert_eq!(credentials.remove(scope), Err(CredentialError::Unavailable));
    assert_eq!(credentials.removals, 0);
    credentials.unavailable = false;
    assert_eq!(credentials.read(scope), Ok(Some(())));
    assert_eq!(credentials.remove(scope), Ok(()));
    assert_eq!(credentials.read(scope), Ok(None));
    assert_eq!(credentials.writes, 1);
    assert_eq!(credentials.removals, 1);

    for outcome in [
        HttpOutcome::Confirmed,
        HttpOutcome::RateLimited {
            retry_after: Some(Duration::from_secs(10)),
        },
        HttpOutcome::Uncertain,
        HttpOutcome::ReplaceRequired,
    ] {
        let mut http = FakeHttp {
            requests: 0,
            outcome,
        };
        assert_eq!(tauri::async_runtime::block_on(http.send(&(), ())), outcome);
        assert_eq!(http.requests, 1);
    }
}
