//! Picture destinations have their own namespace. No sending or alert policy lives here.
use super::{
    boundaries::{CredentialError, CredentialStore, PrivateAlertCredentialScope},
    credentials::{CredentialRecord, WebhookSecret},
    models::{decode, json_object},
};
use crate::session_sharing::{NonNegative, Positive, SharingChannel, SharingChannelState};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ChannelError {
    Forbidden,
    InvalidLabel,
    InvalidWebhook,
    DuplicateLabel,
    DuplicateWebhook,
    Stale,
    Unavailable,
    Cancelled,
    TimedOut,
    Offline,
    PortInUse,
}

impl From<CredentialError> for ChannelError {
    fn from(_: CredentialError) -> Self {
        Self::Unavailable
    }
}

pub(super) enum Action {
    List,
    /// The label could be added now. Asked before a login, so a bad one costs nothing.
    CheckLabel {
        label: String,
    },
    Add {
        label: String,
        secret: WebhookSecret,
    },
    Rename {
        id: String,
        revision: NonNegative,
        label: String,
    },
    Replace {
        id: String,
        revision: NonNegative,
        secret: WebhookSecret,
    },
    Remove {
        id: String,
        revision: NonNegative,
    },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Destination {
    version: u8,
    id: String,
    pub(super) label: String,
    pub(super) revision: Positive,
    #[serde(deserialize_with = "json_object")]
    pub(super) secret: WebhookSecret,
}

/// An unreadable record is visible for explicit removal but never usable as a destination.
pub(super) type Records = BTreeMap<String, Option<Destination>>;

pub(super) trait ChannelStore: CredentialStore<Record = CredentialRecord> {
    type Guard;
    fn lock_configuration(&self) -> Result<Self::Guard, CredentialError>;
    fn destinations(&self) -> Result<Records, CredentialError>;
    fn new_id(&self) -> Result<String, CredentialError>;
    fn put_channel(&self, id: &str, bytes: &[u8]) -> Result<(), CredentialError>;
    fn remove_channel(&self, id: &str) -> Result<(), CredentialError>;
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn checked_label(input: &str) -> Result<String, ChannelError> {
    static LINK: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i-u)[/\\]|www\.|\b[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b").unwrap()
    });
    let label = input.trim();
    if label.is_empty()
        || label.chars().count() > 64
        || input.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        || LINK.is_match(label)
    {
        return Err(ChannelError::InvalidLabel);
    }
    Ok(label.to_owned())
}

impl Destination {
    pub(super) fn decode(id: &str, bytes: &[u8]) -> Option<Self> {
        if bytes.is_empty() || bytes.len() > super::credentials::MAX_RECORD_BYTES {
            return None;
        }
        let value: Self = decode(std::str::from_utf8(bytes).ok()?).ok()?;
        (value.version == 1
            && valid_id(id)
            && value.id == id
            && value.secret.valid()
            && checked_label(&value.label).ok()? == value.label)
            .then_some(value)
    }

    fn advance(&mut self, revision: NonNegative) -> Result<(), ChannelError> {
        if self.revision.get() != revision.get() {
            return Err(ChannelError::Stale);
        }
        self.revision = (revision.get() + 1)
            .try_into()
            .map_err(|_| ChannelError::Unavailable)?;
        Ok(())
    }
}

fn summaries(
    records: Records,
    retry_at: impl Fn(&str) -> Option<NonNegative>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    let mut list = Vec::with_capacity(records.len());
    for (id, value) in records {
        let retry_at_ms = value
            .as_ref()
            .and_then(|row| retry_at(row.secret.webhook_id()));
        let (label, revision, state) = match value {
            Some(record) => (
                record.label,
                record.revision.get(),
                if retry_at_ms.is_some() {
                    SharingChannelState::Cooldown
                } else {
                    SharingChannelState::Ready
                },
            ),
            None => (
                "Unavailable".to_owned(),
                0,
                SharingChannelState::Unavailable,
            ),
        };
        list.push(SharingChannel {
            id: id.try_into().map_err(|_| ChannelError::Unavailable)?,
            label: label.try_into().map_err(|_| ChannelError::Unavailable)?,
            revision: revision.try_into().map_err(|_| ChannelError::Unavailable)?,
            state,
            retry_at_ms,
        });
    }
    list.sort_by_cached_key(|row| row.label.as_str().to_lowercase());
    Ok(list)
}

fn free_label(records: &Records, label: &str) -> Result<(), ChannelError> {
    let folded = label.to_lowercase();
    if records
        .values()
        .flatten()
        .any(|v| v.label.to_lowercase() == folded)
    {
        return Err(ChannelError::DuplicateLabel);
    }
    Ok(())
}

/// Also used by private alert setup. Unknown records cannot prove that an ID is free.
pub(super) fn check_endpoint(
    records: &Records,
    secret: &WebhookSecret,
) -> Result<(), ChannelError> {
    for entry in records.values() {
        let other = entry.as_ref().ok_or(ChannelError::Unavailable)?;
        if other.secret.same_webhook(secret) {
            return Err(ChannelError::DuplicateWebhook);
        }
    }
    Ok(())
}

pub(super) fn manage(
    store: &mut impl ChannelStore,
    action: Action,
    retry_at: impl Fn(&str) -> Option<NonNegative>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    let _guard = store.lock_configuration()?;
    let mut records = store.destinations()?;
    let mut take = |id: &str, revision| {
        let mut row = records
            .remove(id)
            .ok_or(ChannelError::Stale)?
            .ok_or(ChannelError::Unavailable)?;
        row.advance(revision)?;
        Ok::<_, ChannelError>(row)
    };
    let row = match action {
        Action::List => return summaries(records, retry_at),
        Action::CheckLabel { label } => {
            free_label(&records, &checked_label(&label)?)?;
            return summaries(records, retry_at);
        }
        Action::Remove { id, revision } => {
            let item = records.remove(&id).ok_or(ChannelError::Stale)?;
            if item.as_ref().map_or(0, |row| row.revision.get()) != revision.get() {
                return Err(ChannelError::Stale);
            }
            store.remove_channel(&id)?;
            return summaries(records, retry_at);
        }
        Action::Add { label, secret } => {
            let id = store.new_id()?;
            if !valid_id(&id) || records.contains_key(&id) {
                return Err(ChannelError::Unavailable);
            }
            Destination {
                version: 1,
                id,
                label: checked_label(&label)?,
                revision: 1.try_into().unwrap(),
                secret,
            }
        }
        Action::Rename {
            id,
            revision,
            label,
        } => {
            let mut item = take(&id, revision)?;
            item.label = checked_label(&label)?;
            item
        }
        Action::Replace {
            id,
            revision,
            secret,
        } => {
            let mut item = take(&id, revision)?;
            item.secret = secret;
            item
        }
    };
    check_endpoint(&records, &row.secret)?;
    free_label(&records, &row.label)?;
    if store
        .read(PrivateAlertCredentialScope)?
        .is_some_and(|p| p.secret.same_webhook(&row.secret))
    {
        return Err(ChannelError::DuplicateWebhook);
    }
    let bytes = serde_json::to_vec(&row).map_err(|_| ChannelError::Unavailable)?;
    if bytes.len() > super::credentials::MAX_RECORD_BYTES {
        return Err(ChannelError::InvalidLabel);
    }
    // A replacement is exactly one write to the same target. Never delete the old record first.
    store.put_channel(&row.id, &bytes)?;
    records.insert(row.id.clone(), Some(row));
    summaries(records, retry_at)
}
