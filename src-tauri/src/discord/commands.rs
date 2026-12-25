use super::{
    channels::{valid_id, Action, ChannelError},
    connect::{self, Login},
    credentials::{PlatformCredentials, WebhookSecret},
    models::{
        decode, json_object, string_enum, AlertCandidate, DeliveryState, DiscordChoices,
        DiscordLocale, DiscordStatus, PrivateAlertRevision,
    },
    service::{Change, CommandError, Service, SystemClock},
    transport::DiscordHttp,
};
use crate::session_sharing::{NonNegative, SharingChannel};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{
    ipc::{Channel, InvokeBody, JavaScriptChannelId, Request},
    State, Webview,
};

const MAIN: &str = "main";
const MAX_IPC_BYTES: usize = 96 * 1024;
type Updates = Arc<Mutex<Option<Channel<DiscordStatus>>>>;

pub(crate) struct Runtime {
    service: Arc<Service<PlatformCredentials, DiscordHttp, SystemClock>>,
    updates: Updates,
    login: Login,
}

impl Runtime {
    pub(crate) fn gateway(&self) -> impl super::upload::Gateway {
        self.service.clone()
    }

    pub fn new(identifier: String) -> Self {
        // Only a verified main webview can install a channel. A listener-supplied
        // event target is not proof of the subscribing webview's identity.
        let updates: Updates = Arc::default();
        let receiver = updates.clone();
        let service = Service::new(
            PlatformCredentials::new(identifier),
            DiscordHttp::default(),
            SystemClock::default(),
            move |status| {
                let channel = receiver.lock().ok().and_then(|slot| slot.clone());
                if let Some(channel) = channel {
                    let _ = channel.send(status);
                }
            },
        );
        Self {
            service: Arc::new(service),
            updates,
            login: Login::default(),
        }
    }
}

enum Subscription {
    Keep,
    Attach(JavaScriptChannelId),
    Detach,
}

fn subscription(body: &InvokeBody) -> Result<Subscription, CommandError> {
    let InvokeBody::Json(Value::Object(args)) = body else {
        return Err(CommandError::InvalidInput);
    };
    if args.is_empty() {
        return Ok(Subscription::Keep);
    }
    if args.len() != 1 {
        return Err(CommandError::InvalidInput);
    }
    match args.get("onStatus") {
        Some(Value::Null) => Ok(Subscription::Detach),
        Some(Value::String(id)) => id
            .parse()
            .map(Subscription::Attach)
            .map_err(|_| CommandError::InvalidInput),
        _ => Err(CommandError::InvalidInput),
    }
}

fn authorize(webview_label: &str, window_label: &str) -> Result<(), CommandError> {
    if webview_label != MAIN || window_label != MAIN {
        return Err(CommandError::MainWindowRequired);
    }
    Ok(())
}

fn check_caller(webview: &Webview) -> Result<(), CommandError> {
    authorize(webview.label(), webview.window().label())
}

fn payload<T: DeserializeOwned>(body: &InvokeBody) -> Result<T, CommandError> {
    let InvokeBody::Json(Value::Object(args)) = body else {
        return Err(CommandError::InvalidInput);
    };
    let Some(value) = args.get("payload").and_then(Value::as_str) else {
        return Err(CommandError::InvalidInput);
    };
    if args.len() != 1 || value.len() > MAX_IPC_BYTES {
        return Err(CommandError::InvalidInput);
    }
    decode(value).map_err(|_| CommandError::InvalidInput)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionInput {
    revision: PrivateAlertRevision,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SaveInput {
    revision: PrivateAlertRevision,
    webhook_url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChoicesInput {
    revision: PrivateAlertRevision,
    #[serde(deserialize_with = "json_object")]
    choices: DiscordChoices,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestInput {
    revision: PrivateAlertRevision,
    #[serde(deserialize_with = "string_enum")]
    locale: DiscordLocale,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConnectInput {
    #[serde(deserialize_with = "string_enum")]
    locale: DiscordLocale,
}

#[tauri::command]
pub(crate) async fn discord_status(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    match subscription(request.body())? {
        Subscription::Keep => {}
        Subscription::Attach(channel) => {
            let channel = channel.channel_on(webview);
            *state
                .updates
                .lock()
                .map_err(|_| CommandError::Unavailable)? = Some(channel);
        }
        Subscription::Detach => {
            state
                .updates
                .lock()
                .map_err(|_| CommandError::Unavailable)?
                .take();
            return Ok(state.service.snapshot().await);
        }
    }
    Ok(state.service.status().await)
}

#[tauri::command]
pub(crate) async fn discord_save_webhook(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    let input: SaveInput = payload(request.body())?;
    let secret = WebhookSecret::parse(&input.webhook_url).ok_or(CommandError::InvalidWebhook)?;
    state
        .service
        .change(input.revision, Change::Save(secret))
        .await
}

#[tauri::command]
pub(crate) async fn discord_update_choices(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    let input: ChoicesInput = payload(request.body())?;
    state
        .service
        .change(input.revision, Change::Choices(input.choices))
        .await
}

#[tauri::command]
pub(crate) async fn discord_disconnect(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    let input: RevisionInput = payload(request.body())?;
    state
        .service
        .change(input.revision, Change::Disconnect)
        .await
}

#[tauri::command]
pub(crate) async fn discord_test(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    let input: TestInput = payload(request.body())?;
    state.service.test(input.revision, input.locale).await
}

#[tauri::command]
pub(crate) async fn discord_enqueue(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    let input: AlertCandidate = payload(request.body())?;
    state.service.enqueue(input).await
}

#[tauri::command]
pub(crate) async fn discord_reset_boss(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    let input: RevisionInput = payload(request.body())?;
    state
        .service
        .change(input.revision, Change::ResetBoss)
        .await
}

fn open_browser(url: &str) -> bool {
    tauri_plugin_opener::open_url(url, None::<&str>).is_ok()
}

/// Personal alerts. Like a pasted link, a new connection starts with every alert off.
#[tauri::command]
pub(crate) async fn discord_connect(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<DiscordStatus, CommandError> {
    check_caller(&webview)?;
    let input: ConnectInput = payload(request.body())?;
    let secret = state.login.run(input.locale, open_browser).await?;
    // The login can take minutes, and a boss reset moves the revision in that time.
    let revision = state.service.status().await.revision;
    let result = state
        .service
        .change(revision, Change::Save(secret.clone()))
        .await;
    if !matches!(&result, Ok(status) if status.last_result != DeliveryState::StorageUnavailable) {
        connect::discard(&secret).await;
    }
    result
}

#[tauri::command]
pub(crate) fn cancel_discord_connect(webview: Webview, state: State<'_, Runtime>) {
    if check_caller(&webview).is_ok() {
        state.login.cancel();
    }
}

#[derive(Clone, Copy)]
enum Operation {
    List,
    Add,
    Rename,
    Replace,
    Remove,
}

// Read the raw body so Tauri argument errors cannot echo a pasted webhook.
fn channel_action(body: &InvokeBody, operation: Operation) -> Result<Action, ChannelError> {
    let InvokeBody::Json(Value::Object(args)) = body else {
        return Err(ChannelError::Forbidden);
    };
    let label = || {
        args.get("label")
            .and_then(Value::as_str)
            .filter(|text| text.len() <= 512)
            .map(str::to_owned)
            .ok_or(ChannelError::InvalidLabel)
    };
    let secret = || {
        args.get("url")
            .and_then(Value::as_str)
            .filter(|text| text.len() <= 320)
            .and_then(WebhookSecret::parse)
            .ok_or(ChannelError::InvalidWebhook)
    };
    let id = || {
        args.get("id")
            .and_then(Value::as_str)
            .filter(|id| valid_id(id))
            .map(str::to_owned)
            .ok_or(ChannelError::Stale)
    };
    let revision = || {
        args.get("revision")
            .and_then(Value::as_u64)
            .and_then(|v| NonNegative::try_from(v).ok())
            .ok_or(ChannelError::Stale)
    };
    match (operation, args.len()) {
        (Operation::List, 0) => Ok(Action::List),
        (Operation::Add, 2) => Ok(Action::Add {
            label: label()?,
            secret: secret()?,
        }),
        (Operation::Rename, 3) => Ok(Action::Rename {
            id: id()?,
            revision: revision()?,
            label: label()?,
        }),
        (Operation::Replace, 3) => Ok(Action::Replace {
            id: id()?,
            revision: revision()?,
            secret: secret()?,
        }),
        (Operation::Remove, 2) => Ok(Action::Remove {
            id: id()?,
            revision: revision()?,
        }),
        _ => Err(ChannelError::Forbidden),
    }
}

async fn channel_command(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
    operation: Operation,
) -> Result<Vec<SharingChannel>, ChannelError> {
    check_caller(&webview).map_err(|_| ChannelError::Forbidden)?;
    let action = channel_action(request.body(), operation)?;
    state.service.channels(action).await
}

#[tauri::command]
pub(crate) async fn list_picture_channels(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    channel_command(webview, state, request, Operation::List).await
}

#[tauri::command]
pub(crate) async fn add_picture_channel(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    channel_command(webview, state, request, Operation::Add).await
}

fn connect_input(body: &InvokeBody) -> Result<(String, DiscordLocale), ChannelError> {
    let InvokeBody::Json(Value::Object(args)) = body else {
        return Err(ChannelError::Forbidden);
    };
    let locale = match args.get("locale").and_then(Value::as_str) {
        Some("en") => DiscordLocale::En,
        Some("es") => DiscordLocale::Es,
        _ => return Err(ChannelError::Forbidden),
    };
    let label = args
        .get("label")
        .and_then(Value::as_str)
        .filter(|text| text.len() <= 512)
        .ok_or(ChannelError::InvalidLabel)?;
    if args.len() != 2 {
        return Err(ChannelError::Forbidden);
    }
    Ok((label.to_owned(), locale))
}

#[tauri::command]
pub(crate) async fn connect_picture_channel(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    check_caller(&webview).map_err(|_| ChannelError::Forbidden)?;
    let (label, locale) = connect_input(request.body())?;
    let check = Action::CheckLabel {
        label: label.clone(),
    };
    state.service.channels(check).await?;
    let secret = state.login.run(locale, open_browser).await?;
    let add = Action::Add {
        label,
        secret: secret.clone(),
    };
    let saved = state.service.channels(add).await;
    if saved.is_err() {
        connect::discard(&secret).await;
    }
    saved
}

#[tauri::command]
pub(crate) async fn rename_picture_channel(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    channel_command(webview, state, request, Operation::Rename).await
}

#[tauri::command]
pub(crate) async fn replace_picture_channel(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    channel_command(webview, state, request, Operation::Replace).await
}

#[tauri::command]
pub(crate) async fn remove_picture_channel(
    webview: Webview,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<Vec<SharingChannel>, ChannelError> {
    channel_command(webview, state, request, Operation::Remove).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn channels_reject_extra_arguments_and_never_serialize_input_errors() {
        let id = "a".repeat(32);
        let url = "https://discord.com/api/webhooks/123/fixture";
        for (op, args) in [
            (Operation::List, json!({})),
            (Operation::Add, json!({"label":"Guild","url":url})),
            (Operation::Replace, json!({"id":id,"revision":1,"url":url})),
            (
                Operation::Rename,
                json!({"id":id,"revision":1,"label":"New"}),
            ),
            (Operation::Remove, json!({"id":id,"revision":1})),
        ] {
            assert!(channel_action(&InvokeBody::Json(args.clone()), op).is_ok());
            let mut extra = args;
            extra["destination"] = json!(url);
            assert!(channel_action(&InvokeBody::Json(extra), op).is_err());
        }
        let invalid = |op, args| channel_action(&InvokeBody::Json(args), op).err().unwrap();
        assert_eq!(
            invalid(Operation::Remove, json!({"id":"*","revision":1})),
            ChannelError::Stale
        );
        assert_eq!(
            invalid(
                Operation::Rename,
                json!({"id":id,"revision":-1,"label":"Guild"})
            ),
            ChannelError::Stale
        );
        let error = invalid(Operation::Add, json!({"label":"Test","url":"private-text"}));
        assert_eq!(serde_json::to_value(error).unwrap(), "invalidWebhook");
    }

    #[test]
    fn a_login_takes_a_label_and_a_known_language_only() {
        let parse = |value| connect_input(&InvokeBody::Json(value)).err();
        assert!(parse(json!({"label":"Guild","locale":"es"})).is_none());
        for (value, error) in [
            (json!({"locale":"en"}), ChannelError::InvalidLabel),
            (json!({"label":"Guild"}), ChannelError::Forbidden),
            (
                json!({"label":"Guild","locale":"fr"}),
                ChannelError::Forbidden,
            ),
            (
                json!({"label":"Guild","locale":"en","url":"x"}),
                ChannelError::Forbidden,
            ),
        ] {
            assert_eq!(parse(value), Some(error));
        }
        let error = |e| serde_json::to_value(e).unwrap();
        assert_eq!(error(ChannelError::PortInUse), "portInUse");
        assert_eq!(
            serde_json::to_value(CommandError::TimedOut).unwrap(),
            "timedOut"
        );
    }

    #[test]
    fn both_caller_labels_must_identify_the_main_webview() {
        assert_eq!(authorize("main", "main"), Ok(()));
        for (webview, window) in [
            ("scratchpad", "scratchpad"),
            ("child", "main"),
            ("main", "other"),
        ] {
            assert_eq!(
                authorize(webview, window),
                Err(CommandError::MainWindowRequired)
            );
        }
    }

    #[test]
    fn raw_ipc_keeps_duplicate_checks_and_redacts_parse_failure() {
        for body in [
            json!({"payload": r#"{"revision":7,"revision":9}"#}),
            json!({"payload": r#"{"revision":7,"fixtureSecret":"synthetic"}"#}),
            json!({"payload": r#"{"revision":7}"#, "destination": "fixture"}),
            json!({"payload": {"revision": 7}}),
            json!({"payload": "x".repeat(MAX_IPC_BYTES + 1)}),
        ] {
            let result = payload::<RevisionInput>(&InvokeBody::Json(body)).err();
            assert_eq!(result, Some(CommandError::InvalidInput));
        }
        assert!(payload::<RevisionInput>(&InvokeBody::Json(
            json!({"payload": r#"{"revision":7}"#})
        ))
        .is_ok());
    }

    #[test]
    fn status_accepts_only_an_optional_callback_on_the_invoking_webview() {
        let parse = |value| subscription(&InvokeBody::Json(value));
        assert!(matches!(parse(json!({})), Ok(Subscription::Keep)));
        assert!(matches!(
            parse(json!({"onStatus":null})),
            Ok(Subscription::Detach)
        ));
        assert!(matches!(
            parse(json!({"onStatus":"__CHANNEL__:42"})),
            Ok(Subscription::Attach(_))
        ));
        for args in [
            json!({"onStatus":"fixture-private-text"}),
            json!({"onStatus":"__CHANNEL__:42","window":"main"}),
            json!({"onStatus":{"label":"main"}}),
        ] {
            assert!(matches!(parse(args), Err(CommandError::InvalidInput)));
        }
    }
}
