use super::boundaries::{Clock, HttpOutcome};
use super::formatter::{format_alert, format_test, AlertMessage, MAX_REMINDERS};
use super::models::{
    AlertCandidate, AlertData, DeliveryState, DiscordChoices, DiscordLocale, DiscordStatus,
    EpochMillis, PrivateAlertRevision, Region,
};
use std::collections::{HashSet, VecDeque};
use std::time::Duration;

const FRESH_MS: u64 = 60_000;
const MAX_BOSS_LEAD_MS: u64 = 30 * 60_000;
const MAX_PENDING: usize = 16;
const MAX_RECENT_KEYS: usize = 256;
const RECENT_WINDOW: Duration = Duration::from_secs(2 * 60 * 60);
const FALLBACK_COOLDOWN: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum EnqueueResult {
    Queued,
    Ineligible,
    Expired,
    Duplicate,
    Full,
}

pub(super) enum PolicyChange {
    Connection { configured: bool },
    Choices(DiscordChoices),
    Schedule,
    StorageUnavailable,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct DispatchId(u64);

pub(super) struct Dispatch {
    pub id: DispatchId,
    pub message: AlertMessage,
}

struct InFlight {
    id: DispatchId,
    policy_revision: PrivateAlertRevision,
    connection_revision: PrivateAlertRevision,
    retry: Option<Pending>,
}

#[derive(PartialEq, Eq, Hash)]
enum OccurrenceKey {
    Boss(Region, u64),
    Reminder(String),
    Timer(String),
}

#[derive(Clone, Copy)]
struct ClockReading {
    wall_ms: u64,
    elapsed: Duration,
}

impl ClockReading {
    fn read(clock: &impl Clock) -> Self {
        Self {
            wall_ms: clock.now_ms().get(),
            elapsed: clock.monotonic_elapsed(),
        }
    }

    fn elapsed_wall_ms(self, earlier: Self) -> u64 {
        let age_ms = self.elapsed.saturating_sub(earlier.elapsed).as_millis();
        let monotonic_wall_ms = earlier
            .wall_ms
            .saturating_add(u64::try_from(age_ms).unwrap_or(u64::MAX));
        self.wall_ms.max(monotonic_wall_ms)
    }
}

struct Pending {
    candidate: AlertCandidate,
    received_at: ClockReading,
    retry: bool,
}

#[derive(Default)]
pub(super) struct AlertWorker {
    status: DiscordStatus,
    reminder_opt_in: Option<u64>,
    pending: VecDeque<Pending>,
    recent: VecDeque<(OccurrenceKey, Duration)>,
    cooldown_until: Option<Duration>,
    replace_required: bool,
    storage_unavailable: bool,
    connection_revision: PrivateAlertRevision,
    in_flight: Option<InFlight>,
    next_id: u64,
}

impl AlertWorker {
    pub fn status(&mut self, clock: &impl Clock) -> DiscordStatus {
        self.refresh_cooldown(ClockReading::read(clock));
        self.status
    }

    pub(super) fn defer_until(&mut self, until: Duration) {
        self.cooldown_until = Some(
            self.cooldown_until
                .map_or(until, |existing| existing.max(until)),
        );
    }

    pub fn cooldown_remaining(&self, clock: &impl Clock) -> Option<Duration> {
        self.cooldown_until
            .map(|until| until.saturating_sub(clock.monotonic_elapsed()))
    }

    pub fn change_policy(
        &mut self,
        expected_revision: PrivateAlertRevision,
        change: PolicyChange,
        clock: &impl Clock,
    ) -> bool {
        if expected_revision != self.status.revision {
            return false;
        }
        let now = ClockReading::read(clock);
        match change {
            PolicyChange::Connection { configured } => {
                self.status.configured = configured;
                self.status.choices = DiscordChoices::default();
                self.reminder_opt_in = None;
                self.replace_required = false;
                self.storage_unavailable = false;
                self.connection_revision = self.status.revision.next();
            }
            PolicyChange::Choices(choices) => {
                if !self.status.configured {
                    return false;
                }
                let choices = choices.normalized();
                if self.status.choices == choices && !self.storage_unavailable {
                    return true;
                }
                if choices.reminders && !self.status.choices.reminders {
                    self.reminder_opt_in = Some(now.wall_ms);
                } else if !choices.reminders {
                    self.reminder_opt_in = None;
                }
                self.status.choices = choices;
                self.storage_unavailable = false;
            }
            PolicyChange::Schedule => {}
            PolicyChange::StorageUnavailable => self.storage_unavailable = true,
        }
        self.status.revision = self.status.revision.next();
        self.pending.clear();
        self.status.last_result = DeliveryState::Idle;
        self.refresh_cooldown(now);
        true
    }

    pub fn enqueue(&mut self, mut candidate: AlertCandidate, clock: &impl Clock) -> EnqueueResult {
        if !self.permits(&candidate) || !valid_data(&candidate.data) {
            return EnqueueResult::Ineligible;
        }
        if !self.status.choices.include_reminder_titles {
            if let AlertData::Reminder { title, .. } = &mut candidate.data {
                *title = None;
            }
        }
        let now = ClockReading::read(clock);
        self.prune(now);
        if !retain_fresh(
            &mut candidate,
            now.wall_ms,
            now.wall_ms,
            self.reminder_opt_in,
        ) {
            return EnqueueResult::Expired;
        }

        let mut occupied: HashSet<_> = self.recent.iter().map(|(key, _)| key).collect();
        let queued_keys: Vec<_> = self
            .pending
            .iter()
            .flat_map(|pending| occurrence_keys(&pending.candidate.data))
            .collect();
        occupied.extend(queued_keys.iter());
        if !retain_unseen(&mut candidate.data, occupied) {
            return EnqueueResult::Duplicate;
        }
        if self.pending.len() == MAX_PENDING {
            if self.cooldown_until.is_none() {
                self.status.last_result = DeliveryState::Rejected;
            }
            return EnqueueResult::Full;
        }
        self.pending.push_back(Pending {
            candidate,
            received_at: now,
            retry: false,
        });
        if self.cooldown_until.is_none() {
            self.status.last_result = DeliveryState::Queued;
        }
        EnqueueResult::Queued
    }

    pub fn begin_dispatch(&mut self, clock: &impl Clock) -> Option<Dispatch> {
        let now = ClockReading::read(clock);
        self.prune(now);
        if self.in_flight.is_some() || self.cooldown_until.is_some() {
            return None;
        }
        while let Some(mut pending) = self.pending.pop_front() {
            if !self.permits(&pending.candidate) {
                continue;
            }
            if !pending.retry {
                let attempted = self.recent.iter().map(|(key, _)| key).collect();
                if !retain_unseen(&mut pending.candidate.data, attempted) {
                    continue;
                }
                for key in occurrence_keys(&pending.candidate.data) {
                    self.recent.push_back((key, now.elapsed));
                    if self.recent.len() > MAX_RECENT_KEYS {
                        self.recent.pop_front();
                    }
                }
            }
            let message = format_alert(
                pending.candidate.locale,
                &pending.candidate.data,
                now.wall_ms,
                self.status.choices.include_reminder_titles,
            );
            let retry = (!pending.retry).then_some(pending);
            return Some(self.claim(message, retry));
        }
        None
    }

    pub fn begin_test(&mut self, locale: DiscordLocale, clock: &impl Clock) -> Option<Dispatch> {
        self.refresh_cooldown(ClockReading::read(clock));
        if !self.status.configured
            || self.storage_unavailable
            || self.replace_required
            || self.cooldown_until.is_some()
            || self.in_flight.is_some()
        {
            return None;
        }
        self.status.last_result = DeliveryState::Queued;
        Some(self.claim(format_test(locale), None))
    }

    fn claim(&mut self, message: AlertMessage, retry: Option<Pending>) -> Dispatch {
        let id = DispatchId(self.next_id);
        self.next_id += 1;
        self.in_flight = Some(InFlight {
            id,
            policy_revision: self.status.revision,
            connection_revision: self.connection_revision,
            retry,
        });
        Dispatch { id, message }
    }

    pub fn cancel_dispatch(&mut self, id: DispatchId) {
        if self
            .in_flight
            .as_ref()
            .is_some_and(|active| active.id == id)
        {
            self.in_flight = None;
        }
    }

    pub fn complete_dispatch(&mut self, id: DispatchId, outcome: HttpOutcome, clock: &impl Clock) {
        let Some(active) = &self.in_flight else {
            return;
        };
        if id != active.id {
            return;
        }
        let active = self.in_flight.take().expect("checked active dispatch");
        let same_connection = active.connection_revision == self.connection_revision;
        let same_policy = active.policy_revision == self.status.revision && same_connection;
        if !same_connection && !matches!(outcome, HttpOutcome::GlobalRateLimited { .. }) {
            return;
        }
        match outcome {
            HttpOutcome::Confirmed | HttpOutcome::Uncertain => {
                if same_policy {
                    self.status.last_result = if outcome == HttpOutcome::Confirmed {
                        DeliveryState::Sent
                    } else {
                        DeliveryState::Uncertain
                    };
                }
            }
            HttpOutcome::Rejected => {
                if same_policy {
                    self.status.last_result = DeliveryState::Rejected;
                }
            }
            HttpOutcome::ReplaceRequired => {
                self.pending.clear();
                self.replace_required = true;
                self.status.last_result = DeliveryState::ReplaceRequired;
            }
            HttpOutcome::RateLimited { retry_after }
            | HttpOutcome::GlobalRateLimited { retry_after } => {
                let now = ClockReading::read(clock);
                let valid_delay = retry_after.filter(|delay| !delay.is_zero());
                let delay = valid_delay.unwrap_or(FALLBACK_COOLDOWN);
                let until = now.elapsed.saturating_add(delay);
                self.defer_until(until);
                if same_policy && valid_delay.is_some() && self.pending.len() < MAX_PENDING {
                    if let Some(mut pending) = active.retry {
                        pending.retry = true;
                        self.pending.push_front(pending);
                    }
                }
                self.refresh_cooldown(now);
            }
        }
    }

    fn permits(&self, candidate: &AlertCandidate) -> bool {
        self.status.configured
            && !self.storage_unavailable
            && !self.replace_required
            && candidate.revision == self.status.revision
            && match candidate.data {
                AlertData::Boss { .. } => self.status.choices.boss_warnings,
                AlertData::Reminder { .. } | AlertData::ReminderBatch { .. } => {
                    self.status.choices.reminders
                }
                AlertData::Timer { .. } => self.status.choices.timer_expiry,
            }
    }

    fn prune(&mut self, now: ClockReading) {
        self.refresh_cooldown(now);
        self.recent
            .retain(|(_, attempted)| now.elapsed.saturating_sub(*attempted) < RECENT_WINDOW);
        let before = self.pending.len();
        self.pending.retain_mut(|pending| {
            retain_fresh(
                &mut pending.candidate,
                now.wall_ms,
                now.elapsed_wall_ms(pending.received_at),
                self.reminder_opt_in,
            )
        });
        if self.pending.len() < before && self.cooldown_until.is_none() {
            self.status.last_result = DeliveryState::Expired;
        }
    }

    fn refresh_cooldown(&mut self, now: ClockReading) {
        let Some(until) = self.cooldown_until else {
            self.status.retry_at_ms = None;
            if self.storage_unavailable {
                self.status.last_result = DeliveryState::StorageUnavailable;
            } else if self.replace_required {
                self.status.last_result = DeliveryState::ReplaceRequired;
            }
            return;
        };
        let remaining = until.saturating_sub(now.elapsed);
        if remaining.is_zero() {
            self.cooldown_until = None;
            self.status.retry_at_ms = None;
            if self.storage_unavailable {
                self.status.last_result = DeliveryState::StorageUnavailable;
            } else if self.replace_required {
                self.status.last_result = DeliveryState::ReplaceRequired;
            } else if self.status.last_result == DeliveryState::Cooldown {
                self.status.last_result = if self.pending.is_empty() {
                    DeliveryState::Idle
                } else {
                    DeliveryState::Queued
                };
            }
        } else {
            self.status.last_result = if self.storage_unavailable {
                DeliveryState::StorageUnavailable
            } else if self.replace_required {
                DeliveryState::ReplaceRequired
            } else {
                DeliveryState::Cooldown
            };
            let millis = u64::try_from(remaining.as_millis()).unwrap_or(u64::MAX);
            self.status.retry_at_ms =
                Some(EpochMillis::from_millis(now.wall_ms.saturating_add(millis)));
        }
    }
}

fn valid_data(data: &AlertData) -> bool {
    match data {
        AlertData::Boss { boss_ids, .. } => !boss_ids.is_empty(),
        AlertData::Reminder { occurrence, .. } => !occurrence.trim().is_empty(),
        AlertData::ReminderBatch { items } => {
            !items.is_empty()
                && items.len() <= MAX_REMINDERS
                && items.iter().all(|item| !item.occurrence.trim().is_empty())
        }
        AlertData::Timer { run_id, .. } => !run_id.trim().is_empty(),
    }
}

fn retain_fresh(
    candidate: &mut AlertCandidate,
    actual_ms: u64,
    effective_ms: u64,
    reminder_opt_in: Option<u64>,
) -> bool {
    let observed = candidate.observed_ms.get();
    if observed > actual_ms || effective_ms - observed >= FRESH_MS {
        return false;
    }
    let fresh_event = |time| time <= observed && effective_ms - time < FRESH_MS;
    let fresh_reminder =
        |time| reminder_opt_in.is_some_and(|opt_in| opt_in < time) && fresh_event(time);
    match &mut candidate.data {
        AlertData::Boss { spawn_ms, .. } => {
            let spawn_ms = spawn_ms.get();
            spawn_ms > effective_ms && spawn_ms - observed <= MAX_BOSS_LEAD_MS
        }
        AlertData::Reminder { due_ms, .. } => fresh_reminder(due_ms.get()),
        AlertData::ReminderBatch { items } => {
            items.retain(|item| fresh_reminder(item.due_ms.get()));
            !items.is_empty()
        }
        AlertData::Timer { finished_ms, .. } => fresh_event(finished_ms.get()),
    }
}

fn occurrence_keys(data: &AlertData) -> Vec<OccurrenceKey> {
    match data {
        AlertData::Boss {
            region, spawn_ms, ..
        } => vec![OccurrenceKey::Boss(*region, spawn_ms.get())],
        AlertData::Reminder { occurrence, .. } => vec![OccurrenceKey::Reminder(occurrence.clone())],
        AlertData::ReminderBatch { items } => items
            .iter()
            .map(|item| OccurrenceKey::Reminder(item.occurrence.clone()))
            .collect(),
        AlertData::Timer { run_id, .. } => vec![OccurrenceKey::Timer(run_id.clone())],
    }
}

fn retain_unseen(data: &mut AlertData, occupied: HashSet<&OccurrenceKey>) -> bool {
    if let AlertData::ReminderBatch { items } = data {
        let mut seen = HashSet::new();
        items.retain(|item| {
            let key = OccurrenceKey::Reminder(item.occurrence.clone());
            !occupied.contains(&key) && seen.insert(key)
        });
        return !items.is_empty();
    }
    occurrence_keys(data)
        .iter()
        .all(|key| !occupied.contains(key))
}
