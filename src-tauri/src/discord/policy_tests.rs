use super::boundaries::{AlertHttp, Clock, HttpOutcome};
use super::formatter::{boss_name, format_alert, MAX_REMINDERS};
use super::models::*;
use super::policy::{AlertWorker, EnqueueResult, PolicyChange};
use serde_json::{json, Value};
use std::future::{ready, Future};
use std::time::Duration;

const NOW: u64 = 1_800_000_000_000;

struct FakeClock {
    wall: u64,
    monotonic: Duration,
}

impl FakeClock {
    fn advance(&mut self, millis: u64) {
        self.wall += millis;
        self.monotonic += Duration::from_millis(millis);
    }
}

impl Clock for FakeClock {
    fn now_ms(&self) -> EpochMillis {
        EpochMillis::from_millis(self.wall)
    }

    fn monotonic_elapsed(&self) -> Duration {
        self.monotonic
    }
}

#[derive(Default)]
struct FakeHttp {
    messages: Vec<String>,
}

impl AlertHttp for FakeHttp {
    type Credential = ();
    type Request = super::formatter::AlertMessage;

    fn send(&mut self, _: &(), request: Self::Request) -> impl Future<Output = HttpOutcome> + Send {
        self.messages.push(request.as_str().into());
        ready(HttpOutcome::Confirmed)
    }
}

fn all_enabled() -> DiscordChoices {
    DiscordChoices {
        boss_warnings: true,
        reminders: true,
        timer_expiry: true,
        include_reminder_titles: true,
    }
}

fn setup(choices: DiscordChoices) -> (AlertWorker, FakeClock) {
    let mut worker = AlertWorker::default();
    let mut clock = FakeClock {
        wall: NOW - 1,
        monotonic: Duration::ZERO,
    };
    assert!(worker.change_policy(
        PrivateAlertRevision::default(),
        PolicyChange::Connection { configured: true },
        &clock,
    ));
    let revision = worker.status(&clock).revision;
    assert!(worker.change_policy(revision, PolicyChange::Choices(choices), &clock));
    clock.advance(1);
    (worker, clock)
}

fn candidate(revision: PrivateAlertRevision, observed: u64, data: Value) -> AlertCandidate {
    decode(
        &json!({"revision": revision, "observedMs": observed, "locale": "en", "data": data})
            .to_string(),
    )
    .unwrap()
}

fn timer(revision: PrivateAlertRevision, now: u64, run: &str) -> AlertCandidate {
    candidate(
        revision,
        now,
        json!({"kind": "timer", "runId": run, "finishedMs": now}),
    )
}

fn reminder(revision: PrivateAlertRevision, now: u64, key: &str, due: u64) -> AlertCandidate {
    candidate(
        revision,
        now,
        json!({"kind": "reminder", "occurrence": key, "dueMs": due, "title": "Synthetic title"}),
    )
}

fn batch(revision: PrivateAlertRevision, now: u64, items: &[(&str, u64)]) -> AlertCandidate {
    let items: Vec<_> = items
        .iter()
        .map(|(key, due)| json!({"occurrence": key, "dueMs": due}))
        .collect();
    candidate(
        revision,
        now,
        json!({"kind": "reminderBatch", "items": items}),
    )
}

#[test]
fn each_switch_is_independent_and_configuration_alone_is_silent() {
    for (choices, allowed) in [
        (DiscordChoices::default(), [false, false, false]),
        (
            DiscordChoices {
                boss_warnings: true,
                ..DiscordChoices::default()
            },
            [true, false, false],
        ),
        (
            DiscordChoices {
                reminders: true,
                ..DiscordChoices::default()
            },
            [false, true, false],
        ),
        (
            DiscordChoices {
                timer_expiry: true,
                ..DiscordChoices::default()
            },
            [false, false, true],
        ),
    ] {
        let (mut worker, clock) = setup(choices);
        assert!(worker.begin_dispatch(&clock).is_none());
        let revision = worker.status(&clock).revision;
        let choices = [
            candidate(
                revision,
                NOW,
                json!({"kind": "boss", "region": "EU", "bossIds": ["kzarka"], "spawnMs": NOW + 60_000}),
            ),
            reminder(revision, NOW, "a", NOW),
            timer(revision, NOW, "a"),
        ];
        let mut http = FakeHttp::default();
        for (candidate, allowed) in choices.into_iter().zip(allowed) {
            assert_eq!(
                worker.enqueue(candidate, &clock) == EnqueueResult::Queued,
                allowed
            );
        }
        while let Some(dispatch) = worker.begin_dispatch(&clock) {
            assert!(worker.begin_dispatch(&clock).is_none());
            let outcome = tauri::async_runtime::block_on(http.send(&(), dispatch.message));
            worker.complete_dispatch(dispatch.id, outcome, &clock);
        }
        assert_eq!(
            http.messages.len(),
            allowed.into_iter().filter(|enabled| *enabled).count()
        );
    }
}

#[test]
fn delays_measure_freshness_from_due_finish_or_capture_until_spawn() {
    let (mut worker, mut clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(reminder(revision, NOW, "before-consent", NOW - 1), &clock),
        EnqueueResult::Expired
    );
    let old_finish = candidate(
        revision,
        NOW,
        json!({"kind": "timer", "runId": "late", "finishedMs": NOW - 60_000}),
    );
    assert_eq!(worker.enqueue(old_finish, &clock), EnqueueResult::Expired);
    let boss = candidate(
        revision,
        NOW,
        json!({"kind": "boss", "region": "EU", "bossIds": ["kzarka"], "spawnMs": NOW + 20_000}),
    );
    assert_eq!(worker.enqueue(boss, &clock), EnqueueResult::Queued);
    assert_eq!(
        worker.enqueue(reminder(revision, NOW, "old", NOW), &clock),
        EnqueueResult::Queued
    );
    clock.monotonic += Duration::from_secs(60);
    assert!(worker.begin_dispatch(&clock).is_none());
    assert_eq!(worker.status(&clock).last_result, DeliveryState::Expired);
}

#[test]
fn boss_dispatch_keys_use_region_and_spawn_and_expire_at_spawn() {
    let (mut worker, mut clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    let boss = |region, name| {
        candidate(
            revision,
            NOW,
            json!({"kind": "boss", "region": region, "bossIds": [name], "spawnMs": NOW + 2_000}),
        )
    };
    assert_eq!(
        worker.enqueue(boss("EU", "kzarka"), &clock),
        EnqueueResult::Queued
    );
    assert_eq!(
        worker.enqueue(boss("EU", "karanda"), &clock),
        EnqueueResult::Duplicate
    );
    assert_eq!(
        worker.enqueue(boss("NA", "kzarka"), &clock),
        EnqueueResult::Queued
    );
    clock.advance(2_000);
    assert!(worker.begin_dispatch(&clock).is_none());
    assert_eq!(worker.status(&clock).last_result, DeliveryState::Expired);
}

#[test]
fn valid_rate_limit_retries_one_fresh_automatic_alert_but_never_a_test() {
    let (mut worker, mut clock) = setup(all_enabled());
    let delayed = HttpOutcome::RateLimited {
        retry_after: Some(Duration::from_secs(1)),
    };
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "retry"), &clock),
        EnqueueResult::Queued
    );
    let first = worker.begin_dispatch(&clock).unwrap();
    worker.complete_dispatch(first.id, delayed, &clock);
    assert!(worker.begin_dispatch(&clock).is_none());
    clock.advance(1000);
    let retry = worker.begin_dispatch(&clock).unwrap();
    worker.complete_dispatch(retry.id, delayed, &clock);
    clock.advance(1000);
    assert!(worker.begin_dispatch(&clock).is_none());
    let test = worker.begin_test(DiscordLocale::En, &clock).unwrap();
    worker.complete_dispatch(test.id, delayed, &clock);
    clock.advance(1000);
    assert!(worker.begin_dispatch(&clock).is_none());
    assert!(worker.begin_test(DiscordLocale::En, &clock).is_some());
}

#[test]
fn batch_deduplication_preserves_only_fresh_new_occurrences() {
    let (mut worker, mut clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    clock.advance(10_000);
    let pending = reminder(revision, clock.wall, "a", NOW);
    assert_eq!(worker.enqueue(pending, &clock), EnqueueResult::Queued);
    let overlapping = batch(
        revision,
        clock.wall,
        &[("a", NOW), ("b", NOW), ("b", NOW), ("c", clock.wall)],
    );
    assert_eq!(worker.enqueue(overlapping, &clock), EnqueueResult::Queued);
    assert_eq!(
        worker.enqueue(reminder(revision, clock.wall, "b", NOW), &clock),
        EnqueueResult::Duplicate
    );
    let sent = worker.begin_dispatch(&clock).unwrap();
    assert_eq!(sent.message.as_str(), "Reminder — Synthetic title");
    worker.complete_dispatch(sent.id, HttpOutcome::Uncertain, &clock);
    clock.advance(50_000);
    let next = worker.begin_dispatch(&clock).unwrap();
    assert_eq!(next.message.as_str(), "You have a Scratchpad reminder.");
    worker.complete_dispatch(next.id, HttpOutcome::Confirmed, &clock);
    let overlap_recent = batch(
        revision,
        clock.wall,
        &[("a", clock.wall), ("c", clock.wall), ("d", clock.wall)],
    );
    assert_eq!(
        worker.enqueue(overlap_recent, &clock),
        EnqueueResult::Queued
    );
    assert_eq!(
        worker.begin_dispatch(&clock).unwrap().message.as_str(),
        "You have a Scratchpad reminder."
    );
}

#[test]
fn pending_queue_is_bounded_and_recent_attempts_expire() {
    let (mut worker, mut clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    for index in 0..16 {
        assert_eq!(
            worker.enqueue(timer(revision, NOW, &index.to_string()), &clock),
            EnqueueResult::Queued
        );
    }
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "16"), &clock),
        EnqueueResult::Full
    );
    let first = worker.begin_dispatch(&clock).unwrap();
    worker.complete_dispatch(first.id, HttpOutcome::Uncertain, &clock);
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "0"), &clock),
        EnqueueResult::Duplicate
    );
    clock.advance(2 * 60 * 60 * 1000);
    assert_eq!(
        worker.enqueue(timer(revision, clock.wall, "0"), &clock),
        EnqueueResult::Queued
    );
    assert!(worker.begin_dispatch(&clock).is_some());
}

#[test]
fn recent_keys_are_capped_and_large_batches_stay_generic() {
    let (mut worker, clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(reminder(revision, NOW, "old", NOW), &clock),
        EnqueueResult::Queued
    );
    let oldest = worker.begin_dispatch(&clock).unwrap();
    worker.complete_dispatch(oldest.id, HttpOutcome::Confirmed, &clock);
    let keys: Vec<_> = (0..=MAX_REMINDERS).map(|key| key.to_string()).collect();
    let entries: Vec<_> = keys.iter().map(|key| (key.as_str(), NOW)).collect();
    assert_eq!(
        worker.enqueue(batch(revision, NOW, &entries), &clock),
        EnqueueResult::Ineligible
    );
    assert_eq!(
        worker.enqueue(batch(revision, NOW, &entries[..MAX_REMINDERS]), &clock),
        EnqueueResult::Queued
    );
    let dispatch = worker.begin_dispatch(&clock).unwrap();
    assert_eq!(
        dispatch.message.as_str(),
        "You have 256+ Scratchpad reminders."
    );
    worker.complete_dispatch(dispatch.id, HttpOutcome::Confirmed, &clock);
    assert_eq!(
        worker.enqueue(reminder(revision, NOW, "0", NOW), &clock),
        EnqueueResult::Duplicate
    );
    assert_eq!(
        worker.enqueue(reminder(revision, NOW, "old", NOW), &clock),
        EnqueueResult::Queued
    );
}

#[test]
fn policy_change_drops_pending_work_rejects_stale_arrivals_and_clears_title_consent() {
    let (mut worker, clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "queued"), &clock),
        EnqueueResult::Queued
    );
    assert!(worker.change_policy(revision, PolicyChange::Schedule, &clock));
    assert!(worker.begin_dispatch(&clock).is_none());
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "late"), &clock),
        EnqueueResult::Ineligible
    );
    assert!(!worker.change_policy(
        revision,
        PolicyChange::Connection { configured: false },
        &clock
    ));
    let revision = worker.status(&clock).revision;
    let choices = DiscordChoices {
        reminders: false,
        ..all_enabled()
    };
    assert!(worker.change_policy(revision, PolicyChange::Choices(choices), &clock));
    assert!(!worker.status(&clock).choices.include_reminder_titles);
}

#[test]
fn late_rate_limit_and_rejection_apply_to_the_same_connection_only() {
    let (mut worker, mut clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "in-flight"), &clock),
        EnqueueResult::Queued
    );
    let first = worker.begin_dispatch(&clock).unwrap();
    assert!(worker.change_policy(revision, PolicyChange::Schedule, &clock));
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "next"), &clock),
        EnqueueResult::Queued
    );
    assert!(worker.begin_dispatch(&clock).is_none());
    worker.complete_dispatch(
        first.id,
        HttpOutcome::RateLimited {
            retry_after: Some(Duration::from_secs(70)),
        },
        &clock,
    );
    assert_eq!(worker.status(&clock).last_result, DeliveryState::Cooldown);
    clock.advance(60_000);
    assert!(worker.begin_dispatch(&clock).is_none());
    assert_eq!(worker.status(&clock).last_result, DeliveryState::Cooldown);
    clock.advance(10_000);
    assert!(worker.begin_dispatch(&clock).is_none());

    assert_eq!(
        worker.enqueue(timer(revision, clock.wall, "rejected"), &clock),
        EnqueueResult::Queued
    );
    let rejected = worker.begin_dispatch(&clock).unwrap();
    assert!(worker.change_policy(revision, PolicyChange::Schedule, &clock));
    worker.complete_dispatch(rejected.id, HttpOutcome::ReplaceRequired, &clock);
    assert_eq!(
        worker.status(&clock).last_result,
        DeliveryState::ReplaceRequired
    );
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(timer(revision, clock.wall, "blocked"), &clock),
        EnqueueResult::Ineligible
    );

    let (mut worker, clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "old-connection"), &clock),
        EnqueueResult::Queued
    );
    let old = worker.begin_dispatch(&clock).unwrap();
    assert!(worker.change_policy(
        revision,
        PolicyChange::Connection { configured: true },
        &clock
    ));
    worker.complete_dispatch(old.id, HttpOutcome::ReplaceRequired, &clock);
    assert_eq!(worker.status(&clock).last_result, DeliveryState::Idle);
    assert_eq!(worker.status(&clock).choices, DiscordChoices::default());
}

#[test]
fn format_uses_catalog_names_and_actual_remaining_minutes() {
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/discord-private-alerts.json"
    ))
    .unwrap();
    for (key, name) in fixtures["bossNames"].as_object().unwrap() {
        let id = serde_json::from_value::<BossId>(json!(key)).unwrap();
        assert_eq!(boss_name(id), name.as_str());
    }
    let (mut worker, mut clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    let mut boss = candidate(
        revision,
        NOW,
        json!({"kind": "boss", "region": "EU", "bossIds": ["kzarka"], "spawnMs": NOW + 300_001}),
    );
    let message = |candidate: &AlertCandidate| {
        format_alert(candidate.locale, &candidate.data, NOW + 1, false)
    };
    assert_eq!(message(&boss).as_str(), "EU · Kzarka spawns in 5 min.");
    boss.locale = DiscordLocale::Es;
    assert_eq!(message(&boss).as_str(), "EU · Kzarka aparece en 5 min.");
    assert_eq!(worker.enqueue(boss, &clock), EnqueueResult::Queued);
    clock.advance(2);
    assert_eq!(
        worker.begin_dispatch(&clock).unwrap().message.as_str(),
        "EU · Kzarka aparece en 5 min."
    );
    let unknown = candidate(
        revision,
        NOW,
        json!({"kind": "boss", "region": "EU", "bossIds": ["fixture-unknown"], "spawnMs": NOW + 60_000}),
    );
    assert_eq!(
        message(&unknown).as_str(),
        "EU · A world boss spawns in 1 min."
    );
}

#[test]
fn localized_messages_and_safe_titles_are_bounded() {
    let revision = PrivateAlertRevision::default();
    let ref_timer = timer(revision, NOW, "fixture-not-in-message");
    assert_eq!(
        format_alert(DiscordLocale::Es, &ref_timer.data, NOW, false).as_str(),
        "Ha terminado el temporizador de Farmeo / Caza."
    );
    let multiple = batch(revision, NOW, &[("a", NOW), ("b", NOW), ("c", NOW)]);
    assert_eq!(
        format_alert(DiscordLocale::Es, &multiple.data, NOW, true).as_str(),
        "Tienes 3 recordatorios en el bloc de notas."
    );

    let render = |title: &str, consent| {
        let data = candidate(
            revision,
            NOW,
            json!({"kind": "reminder", "occurrence": "a", "dueMs": NOW, "title": title}),
        )
        .data;
        format_alert(DiscordLocale::Es, &data, NOW, consent)
    };
    for title in [
        "",
        " \r\n\t ",
        "https://example.test",
        "discord.gg/example",
        "[link](https://example.test)",
        r"Revisar C:\Users\Example\Documents",
        r"\\server\folder",
        "Abrir D:/Documents",
        "Copiar /home/example",
        "Ver ~/Documents",
    ] {
        assert_eq!(
            render(title, true).as_str(),
            "Tienes un recordatorio en el bloc de notas."
        );
    }
    assert_eq!(
        render("Preparar la poción", true).as_str(),
        "Recordatorio — Preparar la poción"
    );
    assert_eq!(
        render("  @everyone\n **poción**\u{0000} <@123>  ", true).as_str(),
        "Recordatorio — ＠everyone \\*\\*poción\\*\\* \\<＠123\\>"
    );
    assert_eq!(
        render("fixture-private-title", false).as_str(),
        "Tienes un recordatorio en el bloc de notas."
    );
    assert_eq!(
        render(&"🐎".repeat(150), true).as_str(),
        format!("Recordatorio — {}", "🐎".repeat(100))
    );
}

#[test]
fn title_consent_is_enforced_at_the_queue_boundary() {
    let (mut worker, clock) = setup(DiscordChoices {
        include_reminder_titles: false,
        ..all_enabled()
    });
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(reminder(revision, NOW, "unexpected-title", NOW), &clock),
        EnqueueResult::Queued
    );
    let dispatch = worker.begin_dispatch(&clock).unwrap();
    assert_eq!(dispatch.message.as_str(), "You have a Scratchpad reminder.");
    worker.complete_dispatch(dispatch.id, HttpOutcome::Confirmed, &clock);
    let mut choices = worker.status(&clock).choices;
    choices.include_reminder_titles = true;
    assert!(worker.change_policy(revision, PolicyChange::Choices(choices), &clock));
    let revision = worker.status(&clock).revision;
    let titled = candidate(
        revision,
        NOW,
        json!({
            "kind":"reminder","occurrence":"permitted","dueMs":NOW,"title":"Feed the horse"
        }),
    );
    assert_eq!(worker.enqueue(titled, &clock), EnqueueResult::Queued);
    assert_eq!(
        worker.begin_dispatch(&clock).unwrap().message.as_str(),
        "Reminder — Feed the horse"
    );
}

#[test]
fn missing_or_zero_retry_delay_pauses_new_work_without_replaying_the_attempt() {
    for retry_after in [None, Some(Duration::ZERO)] {
        let (mut worker, mut clock) = setup(all_enabled());
        let revision = worker.status(&clock).revision;
        assert_eq!(
            worker.enqueue(timer(revision, NOW, "limited"), &clock),
            EnqueueResult::Queued
        );
        let sent = worker.begin_dispatch(&clock).unwrap();
        worker.complete_dispatch(sent.id, HttpOutcome::RateLimited { retry_after }, &clock);
        assert_eq!(
            worker.status(&clock).retry_at_ms.unwrap().get(),
            NOW + 60_000
        );
        clock.advance(59_999);
        assert_eq!(
            worker.enqueue(timer(revision, clock.wall, "new"), &clock),
            EnqueueResult::Queued
        );
        assert!(worker.begin_dispatch(&clock).is_none());
        clock.advance(1);
        let next = worker.begin_dispatch(&clock).unwrap();
        assert_eq!(
            next.message.as_str(),
            "Your Grinding / Hunting timer has finished."
        );
        worker.complete_dispatch(next.id, HttpOutcome::Confirmed, &clock);
        assert!(worker.begin_dispatch(&clock).is_none());
        assert_eq!(worker.status(&clock).retry_at_ms, None);
    }
}

#[test]
fn global_limits_follow_replacement_but_never_retry_the_old_alert() {
    let (mut worker, mut clock) = setup(all_enabled());
    let revision = worker.status(&clock).revision;
    assert_eq!(
        worker.enqueue(timer(revision, NOW, "old"), &clock),
        EnqueueResult::Queued
    );
    let old = worker.begin_dispatch(&clock).unwrap();
    assert!(worker.change_policy(
        revision,
        PolicyChange::Connection { configured: true },
        &clock
    ));
    worker.complete_dispatch(
        old.id,
        HttpOutcome::GlobalRateLimited {
            retry_after: Some(Duration::from_secs(2)),
        },
        &clock,
    );
    assert_eq!(worker.status(&clock).last_result, DeliveryState::Cooldown);
    assert!(worker.begin_test(DiscordLocale::Es, &clock).is_none());
    clock.advance(2_000);
    assert!(worker.begin_dispatch(&clock).is_none());
    let test = worker.begin_test(DiscordLocale::Es, &clock).unwrap();
    worker.complete_dispatch(test.id, HttpOutcome::Rejected, &clock);
    assert_eq!(worker.status(&clock).last_result, DeliveryState::Rejected);
    assert!(worker.begin_dispatch(&clock).is_none());
    assert!(worker.begin_test(DiscordLocale::Es, &clock).is_some());
}
