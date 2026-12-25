//! One current selection, one explicit claim, no durable queue.
use super::*;
use crate::discord::{
    commands::Runtime,
    upload::{self, Gateway, Http, Route},
};
use PictureOutcome as Outcome;

#[derive(Default)]
pub(super) struct Selection {
    intent: u64,
    ticket: Option<(NonBlank, Route)>,
    pub(super) claimed: bool,
}

impl AsRef<[u8]> for Ready {
    fn as_ref(&self) -> &[u8] {
        &self.0.preview.png
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectionInput {
    choice: SendChoice,
    intent: Positive,
}

fn selection(body: &InvokeBody) -> Result<SelectionInput, Outcome> {
    let InvokeBody::Json(value) = body else {
        return Err(Outcome::Invalid);
    };
    let args = SelectionInput::deserialize(value).map_err(|_| Outcome::Invalid)?;
    if args.choice.preview_id.as_str().len() > 64 || args.choice.channel_id.as_str().len() != 32 {
        return Err(Outcome::Invalid);
    }
    Ok(args)
}

fn ticket(body: &InvokeBody) -> Result<String, Outcome> {
    argument(body, "ticket")
        .ok()
        .and_then(Value::as_str)
        .filter(|s| s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .map(str::to_owned)
        .ok_or(Outcome::Invalid)
}

impl Pictures {
    pub(super) async fn select(
        &self,
        gateway: impl Gateway,
        choice: SendChoice,
        intent: u64,
    ) -> Result<SendAuthorization, Outcome> {
        {
            let mut slot = self.lock().map_err(|_| Outcome::Unavailable)?;
            if slot.matching(choice.preview_id.as_str()).is_none()
                || slot.delivery.claimed
                || intent <= slot.delivery.intent
            {
                return Err(Outcome::Stale);
            }
            slot.delivery.intent = intent;
            slot.delivery.ticket = None;
        }
        let state = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            gateway.with_route(&choice, |route| {
                let ticket = gateway.ticket()?;
                let mut slot = state.lock().map_err(|_| Outcome::Unavailable)?;
                if slot.delivery.intent != intent || slot.delivery.claimed {
                    return Err(Outcome::Stale);
                }
                let picture = slot
                    .matching(choice.preview_id.as_str())
                    .ok_or(Outcome::Stale)?;
                let auth = SendAuthorization {
                    ticket: ticket.clone(),
                    label: route.label.clone(),
                    expires_at_ms: picture.preview.expires_at_ms,
                };
                slot.delivery.ticket = Some((ticket, route));
                Ok(auth)
            })
        })
        .await
        .map_err(|_| Outcome::Unavailable)?
    }

    pub(super) fn revoke(&self, ticket: &str) -> Result<(), Outcome> {
        let mut slot = self.lock().map_err(|_| Outcome::Unavailable)?;
        if slot
            .delivery
            .ticket
            .as_ref()
            .is_some_and(|(key, _)| key.as_str() == ticket)
        {
            slot.delivery.ticket = None;
        }
        Ok(())
    }

    pub(super) async fn send(
        &self,
        gateway: impl Gateway,
        ticket: String,
        dir: PathBuf,
        assets: Assets,
        http: impl Http,
    ) -> Outcome {
        // No waiter can silently turn into a queued send after a cooldown or a slow upload.
        let Ok(_one) = self.sending.try_lock() else {
            return Outcome::Unavailable;
        };
        let (picture, route) = {
            let Ok(mut slot) = self.lock() else {
                return Outcome::Unavailable;
            };
            let Some((key, route)) = &slot.delivery.ticket else {
                return Outcome::Stale;
            };
            if slot.delivery.claimed || key.as_str() != ticket {
                return Outcome::Stale;
            }
            let Some(picture) = slot.matching(route.choice.preview_id.as_str()).cloned() else {
                return Outcome::Stale;
            };
            let route = route.clone();
            slot.delivery.claimed = true;
            (picture, route)
        };
        let state = self.clone();
        let image = picture.clone();
        let target = route.clone();
        let check = gateway.clone();
        let commit = guarded(picture.history(), move || {
            image.revalidate(&dir, &assets)?;
            Ok(check.with_route(&target.choice, |current| {
                if !current.matches(&target) {
                    return Err(Outcome::Stale);
                }
                let mut slot = state.lock().map_err(|_| Outcome::Unavailable)?;
                if !slot
                    .matching(target.choice.preview_id.as_str())
                    .is_some_and(|p| Arc::ptr_eq(p, &image))
                    || !slot
                        .delivery
                        .ticket
                        .as_ref()
                        .is_some_and(|(key, _)| key.as_str() == ticket)
                {
                    return Err(Outcome::Cancelled);
                }
                // Dispatch commits here while both the source and configuration
                // are guarded. Release both before awaiting any network I/O.
                slot.delivery.ticket = None;
                Ok(())
            }))
        })
        .await;
        match commit {
            Ok(Ok(())) => (),
            Ok(Err(reason)) => return reason,
            Err(_) => return Outcome::Stale,
        }
        let bytes = bytes::Bytes::from_owner(Ready(picture.clone()));
        upload::upload(
            &gateway,
            &route,
            bytes,
            picture.preview.description.as_str(),
            http,
        )
        .await
    }
}

#[tauri::command]
pub(crate) async fn select_picture_channel(
    webview: Webview,
    state: State<'_, Pictures>,
    discord: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<SendAuthorization, Outcome> {
    authorize(webview.label(), webview.window().label()).map_err(|_| Outcome::Unavailable)?;
    let args = selection(request.body())?;
    state
        .select(discord.gateway(), args.choice, args.intent.get())
        .await
}

#[tauri::command]
pub(crate) fn revoke_picture_consent(
    webview: Webview,
    state: State<'_, Pictures>,
    request: Request<'_>,
) -> Result<(), Outcome> {
    authorize(webview.label(), webview.window().label()).map_err(|_| Outcome::Unavailable)?;
    state.revoke(&ticket(request.body())?)
}

#[tauri::command]
pub(crate) async fn send_picture(
    webview: Webview,
    state: State<'_, Pictures>,
    discord: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<Outcome, Outcome> {
    authorize(webview.label(), webview.window().label()).map_err(|_| Outcome::Unavailable)?;
    let key = ticket(request.body())?;
    let pictures = state.inner().clone();
    let gateway = discord.gateway();
    let assets = assets(webview.app_handle());
    // Complete response classification and cooldown bookkeeping even if IPC detaches.
    tauri::async_runtime::spawn(async move {
        pictures
            .send(gateway, key, get_app_data_dir(), assets, upload::Discord)
            .await
    })
    .await
    .map_err(|_| Outcome::Unconfirmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_a_choice_and_intent_or_one_ticket_are_accepted() {
        let choice = json!({"previewId":"p","revision":1,"channelId":"a".repeat(32)});
        assert!(selection(&InvokeBody::Json(json!({"choice":choice,"intent":1}))).is_ok());
        for value in [
            json!({"choice":choice,"intent":0}),
            json!({"choice":choice,"intent":1,"url":"no"}),
            json!({"choice":{"previewId":"p","channelId":"a".repeat(32),"revision":1,"png":[1]},"intent":1}),
        ] {
            assert!(selection(&InvokeBody::Json(value)).is_err());
        }
        let key = "a".repeat(32);
        assert!(ticket(&InvokeBody::Json(json!({"ticket":key}))).is_ok());
        for extra in ["content", "url", "bytes", "recipient", "label", "channelId"] {
            let mut value = json!({"ticket":key});
            value[extra] = json!("disallowed");
            assert!(ticket(&InvokeBody::Json(value)).is_err());
        }
    }
}
