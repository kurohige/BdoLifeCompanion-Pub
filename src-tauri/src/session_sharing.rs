//! Wire and persisted record contracts for session pictures.

use serde::{de::Error, Deserialize, Deserializer, Serialize};
use std::{collections::HashSet, hash::Hash};

pub const MAX_SESSION_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_PREVIEW_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct SessionInteger<const MIN: u64>(u64);

impl<const MIN: u64> TryFrom<u64> for SessionInteger<MIN> {
    type Error = &'static str;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if (MIN..=MAX_SESSION_INTEGER).contains(&value) {
            Ok(Self(value))
        } else {
            Err("integer outside the session record bounds")
        }
    }
}

impl<const MIN: u64> SessionInteger<MIN> {
    pub fn get(self) -> u64 {
        self.0
    }
}

impl<'de, const MIN: u64> Deserialize<'de> for SessionInteger<MIN> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::try_from(u64::deserialize(deserializer)?).map_err(D::Error::custom)
    }
}

pub type NonNegative = SessionInteger<0>;
pub type Positive = SessionInteger<1>;

pub fn checked_session_sum(values: impl IntoIterator<Item = u64>) -> Result<u64, &'static str> {
    values.into_iter().try_fold(0_u64, |total, value| {
        NonNegative::try_from(total.checked_add(value).ok_or("session total overflow")?)
            .map(NonNegative::get)
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct NonBlank(String);

impl TryFrom<String> for NonBlank {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.trim().is_empty() {
            Err("missing identity or display text")
        } else {
            Ok(Self(value))
        }
    }
}

impl NonBlank {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for NonBlank {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::try_from(String::deserialize(deserializer)?).map_err(D::Error::custom)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CraftKind {
    Cooking,
    Alchemy,
    Draughts,
    Processing,
    Furniture,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecipeKey {
    pub category: CraftKind,
    pub recipe_id: NonBlank,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecipeClock {
    pub category: CraftKind,
    pub recipe_id: NonBlank,
    pub timer_id: NonBlank,
    pub mixed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PictureSource {
    Recipe {
        category: CraftKind,
        recipe_id: NonBlank,
    },
    Craft {
        category: CraftKind,
        recipe_id: NonBlank,
        entry_id: NonBlank,
    },
    TimedRecipe {
        category: CraftKind,
        recipe_id: NonBlank,
        timer_id: NonBlank,
    },
    Gathering {
        entry_id: NonBlank,
    },
    Fishing {
        entry_id: NonBlank,
    },
    Grinding {
        entry_id: NonBlank,
    },
    Hunting {
        entry_id: NonBlank,
    },
    Barter {
        entry_id: NonBlank,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PictureLocale {
    En,
    Es,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewItem {
    pub item_id: NonBlank,
    pub count: Positive,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PictureRequest {
    pub source: PictureSource,
    pub locale: PictureLocale,
    pub include_location: bool,
    pub include_silver: bool,
    #[serde(
        default,
        deserialize_with = "preview_items",
        skip_serializing_if = "Option::is_none"
    )]
    pub preview_items: Option<Vec<PreviewItem>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PicturePreview {
    pub preview_id: NonBlank,
    pub description: NonBlank,
    #[serde(deserialize_with = "preview_bytes")]
    pub png: Vec<u8>,
    pub expires_at_ms: NonNegative,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SharingChannelState {
    Ready,
    Unavailable,
    Cooldown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SharingChannel {
    pub id: NonBlank,
    pub label: NonBlank,
    pub revision: NonNegative,
    pub state: SharingChannelState,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub retry_at_ms: Option<NonNegative>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendChoice {
    pub preview_id: NonBlank,
    pub channel_id: NonBlank,
    pub revision: NonNegative,
}

/// One-use handle issued for the selected preview and channel revision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendAuthorization {
    pub ticket: NonBlank,
    pub label: NonBlank,
    pub expires_at_ms: NonNegative,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PictureOutcome {
    Saved,
    Cancelled,
    Sent,
    Stale,
    Invalid,
    Unavailable,
    Cooldown,
    Rejected,
    Unconfirmed,
    Offline,
    SaveFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordedOutput {
    pub item_id: NonBlank,
    pub name: NonBlank,
    pub count: Positive,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FinishedRecipeTiming {
    pub elapsed_ms: NonNegative,
    pub original_rows: Positive,
    pub original_yield: NonNegative,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecipeTiming {
    pub timer_id: NonBlank,
    #[serde(
        rename = "final",
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub finished: Option<FinishedRecipeTiming>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordingState {
    Running,
    Paused,
    Review,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GatheringEntry {
    pub id: NonBlank,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub elapsed_ms: Option<NonNegative>,
    #[serde(deserialize_with = "gathering_entry_items")]
    pub items: Vec<RecordedOutput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GatheringDraft {
    pub id: NonBlank,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub elapsed_ms: Option<NonNegative>,
    #[serde(deserialize_with = "gathering_items")]
    pub items: Vec<RecordedOutput>,
    pub state: RecordingState,
    /// Wall-clock timestamp of the last checkpoint. The saved elapsed_ms is the active time at that point.
    pub checkpoint_at_ms: NonNegative,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FishCatch {
    // The null is explicit for an unknown fish. A missing field is invalid.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub fish_id: Option<Positive>,
    pub name: NonBlank,
    pub count: Positive,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FishingZone {
    pub key: NonBlank,
    pub name: NonBlank,
}

// Each wire record is flat. Keeping the common fields here avoids duplicating the serde rules.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FishingResult {
    pub id: NonBlank,
    pub started_at_ms: NonNegative,
    pub elapsed_ms: NonNegative,
    #[serde(deserialize_with = "fish_catches")]
    pub catches: Vec<FishCatch>,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub zone: Option<FishingZone>,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub silver_received: Option<NonNegative>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FishingDraft {
    #[serde(flatten)]
    pub result: FishingResult,
    pub state: RecordingState,
    pub checkpoint_at_ms: NonNegative,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FishingEntry {
    #[serde(flatten)]
    pub result: FishingResult,
    pub ended_at_ms: NonNegative,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct SessionFileVersion;

impl TryFrom<u8> for SessionFileVersion {
    type Error = &'static str;

    fn try_from(version: u8) -> Result<Self, Self::Error> {
        if version == 1 {
            Ok(Self)
        } else {
            Err("unknown session file version")
        }
    }
}

impl From<SessionFileVersion> for u8 {
    fn from(_: SessionFileVersion) -> Self {
        1
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFile<Draft, Entry> {
    pub version: SessionFileVersion,
    pub draft: Option<Draft>,
    pub history: Vec<Entry>,
}

pub type FishingFile = SessionFile<FishingDraft, FishingEntry>;
pub type GatheringFile = SessionFile<GatheringDraft, GatheringEntry>;

impl<Draft, Entry> Default for SessionFile<Draft, Entry> {
    fn default() -> Self {
        Self {
            version: SessionFileVersion,
            draft: None,
            history: Vec::new(),
        }
    }
}

trait SessionRecord {
    fn entry_id(&self) -> &NonBlank;
    fn validate(&self) -> Result<(), &'static str> {
        Ok(())
    }
}

impl SessionRecord for GatheringDraft {
    fn entry_id(&self) -> &NonBlank {
        &self.id
    }

    fn validate(&self) -> Result<(), &'static str> {
        if self.state != RecordingState::Review && self.elapsed_ms.is_none() {
            return Err("timed gathering draft is missing elapsed time");
        }
        Ok(())
    }
}

impl SessionRecord for GatheringEntry {
    fn entry_id(&self) -> &NonBlank {
        &self.id
    }
}

impl SessionRecord for FishingDraft {
    fn entry_id(&self) -> &NonBlank {
        &self.result.id
    }
}

impl SessionRecord for FishingEntry {
    fn entry_id(&self) -> &NonBlank {
        &self.result.id
    }
}

impl<'de, Draft, Entry> Deserialize<'de> for SessionFile<Draft, Entry>
where
    Draft: Deserialize<'de> + SessionRecord,
    Entry: Deserialize<'de> + SessionRecord,
{
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(
            deny_unknown_fields,
            bound(deserialize = "Draft: Deserialize<'de>, Entry: Deserialize<'de>")
        )]
        struct Wire<Draft, Entry> {
            version: SessionFileVersion,
            #[serde(deserialize_with = "Deserialize::deserialize")]
            draft: Option<Draft>,
            history: Vec<Entry>,
        }

        let Wire {
            version,
            draft,
            history,
        } = Wire::<Draft, Entry>::deserialize(deserializer)?;
        unique(history.iter().map(|entry| entry.entry_id().as_str())).map_err(D::Error::custom)?;
        if let Some(draft) = &draft {
            draft.validate().map_err(D::Error::custom)?;
            if history
                .iter()
                .any(|entry| entry.entry_id() == draft.entry_id())
            {
                return Err(D::Error::custom("draft and history share an entry ID"));
            }
        }
        Ok(Self {
            version,
            draft,
            history,
        })
    }
}

fn unique<T: Eq + Hash>(keys: impl IntoIterator<Item = T>) -> Result<(), &'static str> {
    let mut seen = HashSet::new();
    if keys.into_iter().all(|key| seen.insert(key)) {
        Ok(())
    } else {
        Err("duplicate session record ID")
    }
}

/// An omitted field uses serde's default. An explicit null is invalid.
pub(crate) fn optional<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

fn preview_items<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Vec<PreviewItem>>, D::Error> {
    let items = Vec::<PreviewItem>::deserialize(d)?;
    unique(items.iter().map(|item| item.item_id.as_str())).map_err(D::Error::custom)?;
    Ok(Some(items))
}

fn preview_bytes<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
    let png = Vec::<u8>::deserialize(d)?;
    if png.is_empty() || png.len() > MAX_PREVIEW_BYTES {
        return Err(D::Error::custom("preview byte count outside bounds"));
    }
    Ok(png)
}

fn outputs<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<RecordedOutput>, D::Error> {
    let items = Vec::<RecordedOutput>::deserialize(d)?;
    unique(items.iter().map(|item| item.item_id.as_str())).map_err(D::Error::custom)?;
    Ok(items)
}

pub(crate) fn additional_outputs<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<RecordedOutput>>, D::Error> {
    outputs(d).map(Some)
}

fn gathering_items<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<RecordedOutput>, D::Error> {
    let items = outputs(d)?;
    checked_session_sum(items.iter().map(|item| item.count.get())).map_err(D::Error::custom)?;
    Ok(items)
}

fn gathering_entry_items<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<RecordedOutput>, D::Error> {
    let items = gathering_items(d)?;
    if items.is_empty() {
        return Err(D::Error::custom("saved gathering entry has no items"));
    }
    Ok(items)
}

fn fish_catches<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<FishCatch>, D::Error> {
    let catches = Vec::<FishCatch>::deserialize(d)?;
    unique(catches.iter().map(|item| item.fish_id)).map_err(D::Error::custom)?;
    checked_session_sum(catches.iter().map(|item| item.count.get())).map_err(D::Error::custom)?;
    Ok(catches)
}

#[cfg(test)]
mod tests;
