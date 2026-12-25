use serde::{
    de::{
        value::{MapAccessDeserializer, StringDeserializer},
        DeserializeOwned, MapAccess, Visitor,
    },
    Deserialize, Deserializer, Serialize,
};
use std::fmt;
use std::marker::PhantomData;

const MAX_JS_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u64")]
struct JsSafeInteger(u64);

impl TryFrom<u64> for JsSafeInteger {
    type Error = DecodeError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if value > MAX_JS_SAFE_INTEGER {
            return Err(DecodeError::InvalidData);
        }
        Ok(Self(value))
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct EpochMillis(JsSafeInteger);

impl EpochMillis {
    pub fn from_millis(millis: u64) -> Self {
        Self(JsSafeInteger(millis.min(MAX_JS_SAFE_INTEGER)))
    }

    pub fn get(self) -> u64 {
        self.0 .0
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct PrivateAlertRevision(JsSafeInteger);

impl PrivateAlertRevision {
    pub fn next(self) -> Self {
        Self(JsSafeInteger((self.0 .0 + 1).min(MAX_JS_SAFE_INTEGER)))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct DiscordChoices {
    pub boss_warnings: bool,
    pub reminders: bool,
    pub timer_expiry: bool,
    pub include_reminder_titles: bool,
}

impl DiscordChoices {
    pub fn normalized(mut self) -> Self {
        self.include_reminder_titles &= self.reminders;
        self
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum DeliveryState {
    #[default]
    Idle,
    Queued,
    Sent,
    Cooldown,
    Uncertain,
    Expired,
    Rejected,
    StorageUnavailable,
    ReplaceRequired,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DiscordStatus {
    pub(super) configured: bool,
    #[serde(deserialize_with = "json_object")]
    pub(super) choices: DiscordChoices,
    pub(super) revision: PrivateAlertRevision,
    #[serde(deserialize_with = "string_enum")]
    pub(super) last_result: DeliveryState,
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    pub(super) retry_at_ms: Option<EpochMillis>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum DiscordLocale {
    En,
    Es,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum Region {
    Eu,
    Na,
    Sea,
    Sa,
    Mena,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum BossId {
    Garmoth,
    Bulgasal,
    Sangoon,
    Karanda,
    Kutum,
    Kzarka,
    Nouver,
    PigKing,
    Uturi,
    Offin,
    Quint,
    Muraka,
    RawrRawr,
    Vell,
    #[serde(other)]
    Unknown,
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReminderOccurrence {
    pub occurrence: String,
    pub due_ms: EpochMillis,
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum AlertData {
    Boss {
        #[serde(deserialize_with = "string_enum")]
        region: Region,
        #[serde(deserialize_with = "boss_ids")]
        boss_ids: Vec<BossId>,
        spawn_ms: EpochMillis,
    },
    Reminder {
        occurrence: String,
        due_ms: EpochMillis,
        #[serde(
            default,
            deserialize_with = "present_value",
            skip_serializing_if = "Option::is_none"
        )]
        title: Option<String>,
    },
    ReminderBatch {
        #[serde(deserialize_with = "reminder_items")]
        items: Vec<ReminderOccurrence>,
    },
    Timer {
        run_id: String,
        finished_ms: EpochMillis,
    },
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AlertCandidate {
    pub revision: PrivateAlertRevision,
    #[serde(deserialize_with = "string_enum")]
    pub locale: DiscordLocale,
    pub observed_ms: EpochMillis,
    #[serde(deserialize_with = "json_object")]
    pub data: AlertData,
}

impl fmt::Debug for AlertCandidate {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AlertCandidate")
            .finish_non_exhaustive()
    }
}

/// JSON enum discriminants on this contract are strings.
pub(super) fn string_enum<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    T::deserialize(StringDeserializer::new(String::deserialize(deserializer)?))
}

fn boss_ids<'de, D>(deserializer: D) -> Result<Vec<BossId>, D::Error>
where
    D: Deserializer<'de>,
{
    Vec::<String>::deserialize(deserializer)?
        .into_iter()
        .map(|id| {
            let mut chars = id.bytes();
            if !chars.next().is_some_and(|byte| byte.is_ascii_lowercase())
                || !chars.all(|byte| {
                    byte.is_ascii_lowercase()
                        || byte.is_ascii_digit()
                        || matches!(byte, b'-' | b'_')
                })
            {
                return Err(serde::de::Error::custom("invalid boss identifier"));
            }
            BossId::deserialize(StringDeserializer::new(id))
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(transparent, bound(deserialize = "T: Deserialize<'de>"))]
struct JsonObject<T>(#[serde(deserialize_with = "json_object")] T);

/// Keep duplicate-field detection while rejecting positional arrays for structs.
pub(super) fn json_object<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct ObjectVisitor<T>(PhantomData<T>);

    impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
        type Value = T;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a Discord object")
        }

        fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }

    deserializer.deserialize_map(ObjectVisitor(PhantomData))
}

fn reminder_items<'de, D>(deserializer: D) -> Result<Vec<ReminderOccurrence>, D::Error>
where
    D: Deserializer<'de>,
{
    Vec::<JsonObject<ReminderOccurrence>>::deserialize(deserializer)
        .map(|items| items.into_iter().map(|item| item.0).collect())
}

/// Match TypeScript optional properties: a value or an omitted field.
fn present_value<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum DecodeError {
    InvalidData,
}

impl fmt::Display for DecodeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Invalid Discord data")
    }
}

impl std::error::Error for DecodeError {}

/// Decode wire data without retaining diagnostic text from the underlying parser.
pub(super) fn decode<T: DeserializeOwned>(json: &str) -> Result<T, DecodeError> {
    serde_json::from_str::<JsonObject<T>>(json)
        .map(|object| object.0)
        .map_err(|_| DecodeError::InvalidData)
}
