//! Main-window-only picture commands. No arbitrary path or image crosses IPC.
use super::{render, source, Card};
pub(crate) mod delivery;
use crate::{data_file::*, get_app_data_dir, session_sharing::*};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager, State, Webview,
};
use tauri_plugin_dialog::DialogExt;

const LIFETIME: Duration = Duration::from_secs(300);
const MAX_LOG: u64 = 32 * 1024 * 1024;
const INVALID: &str = "pictureInvalid";
const UNAVAILABLE: &str = "pictureUnavailable";
const STALE: &str = "pictureStale";
const TOO_LARGE: &str = "pictureTooLarge";
const LOG_TOO_LARGE: &str = "pictureLogTooLarge";

fn authorize(webview: &str, window: &str) -> Result<(), String> {
    if webview == "main" && window == "main" {
        Ok(())
    } else {
        Err(UNAVAILABLE.into())
    }
}

// Tauri normally ignores extra top-level arguments. Reject them here, too.
fn argument<'a>(body: &'a InvokeBody, name: &str) -> Result<&'a Value, String> {
    let InvokeBody::Json(Value::Object(args)) = body else {
        return Err(INVALID.into());
    };
    if args.len() != 1 {
        return Err(INVALID.into());
    }
    args.get(name).ok_or_else(|| INVALID.into())
}
fn preview_id(body: &InvokeBody) -> Result<String, String> {
    argument(body, "previewId")?
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .map(str::to_owned)
        .ok_or_else(|| INVALID.into())
}
fn input(body: &InvokeBody) -> Result<PictureRequest, String> {
    let value = argument(body, "request")?;
    let source = value
        .get("source")
        .and_then(Value::as_object)
        .ok_or(INVALID)?;
    if source.len() > 4
        || source
            .values()
            .any(|v| v.as_str().is_none_or(|s| s.len() > 256))
    {
        return Err(INVALID.into());
    }
    if let Some(items) = value.get("previewItems") {
        let items = items.as_array().ok_or(INVALID)?;
        if items.len() > 256 {
            return Err(TOO_LARGE.into());
        }
        if items.iter().any(|row| {
            row.get("itemId")
                .and_then(Value::as_str)
                .is_none_or(|id| id.len() > 256)
        }) {
            return Err(INVALID.into());
        }
    }
    let request = PictureRequest::deserialize(value).map_err(|_| INVALID)?;
    // Reject serde's alternate representations (e.g. externally tagged unit variants).
    if serde_json::to_value(&request).map_err(|_| INVALID)? != *value {
        return Err(INVALID.into());
    }
    Ok(request)
}

fn history(source: &PictureSource) -> Option<&'static DataFile> {
    use PictureSource::*;
    Some(match source {
        Recipe { .. } => return None,
        Craft { .. } | TimedRecipe { .. } => &CRAFTING_LOG,
        Gathering { .. } => &GATHERING_SESSIONS,
        Fishing { .. } => &FISHING_SESSIONS,
        Grinding { .. } => &GRINDING_LOG,
        Hunting { .. } => &HUNTING_LOG,
        Barter { .. } => &BARTER_ROUTE_LOG,
    })
}

fn asset(app: &AppHandle, path: &str) -> Option<Vec<u8>> {
    if !(path.ends_with(".json") || path.ends_with(".png"))
        || path.contains(['\\', ':', '%', '?', '#'])
        || path.split('/').any(|p| matches!(p, "" | "." | ".."))
    {
        return None;
    }
    let data = app.asset_resolver().get(path.to_owned())?;
    (!data.mime_type.starts_with("text/html")).then_some(data.bytes)
}

// Read only. A preview must never run the application's repair/archival path.
#[derive(PartialEq, Eq, Clone, Copy)]
struct Revision {
    length: u64,
    modified: SystemTime,
}
fn revision(meta: fs::Metadata) -> Result<Revision, String> {
    Ok(Revision {
        length: meta.len(),
        modified: meta.modified().map_err(|_| UNAVAILABLE)?,
    })
}
fn read_log(dir: &Path, file: &DataFile) -> Result<(Vec<u8>, Revision), String> {
    let f = File::open(dir.join(file.name)).map_err(|_| STALE)?;
    let rev = revision(f.metadata().map_err(|_| UNAVAILABLE)?)?;
    let len = rev.length;
    if len > MAX_LOG {
        return Err(LOG_TOO_LARGE.into());
    }
    let mut bytes = Vec::with_capacity(len as usize);
    f.take(MAX_LOG + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 != len {
        return Err(STALE.into());
    }
    Ok((bytes, rev))
}

fn description(card: &Card) -> String {
    let mut parts = vec![card.category.clone()];
    if card.title != card.category && !card.rows.first().is_some_and(|r| r.name == card.title) {
        parts.push(card.title.clone());
    }
    parts.extend(card.details.iter().cloned());
    parts.extend(card.rows.iter().map(|r| {
        if r.quantity.is_empty() {
            r.name.clone()
        } else if r.quantity.starts_with('×') {
            format!("{} {}", r.name, r.quantity)
        } else {
            format!("{} × {}", r.name, r.quantity)
        }
    }));
    parts.retain(|p| !p.is_empty());
    let mut text = parts.join(" · ");
    // Discord file descriptions allow 1024 characters. Bound the text before
    // publishing it so the visible description and the attachment always agree.
    if text.encode_utf16().count() > 1024 {
        let mut units = 0;
        text = text
            .chars()
            .take_while(|c| {
                units += c.len_utf16();
                units <= 1023
            })
            .collect();
        text.push('…');
    }
    text
}

// Serialize only the S1 wire preview, borrowing the single retained byte buffer.
pub(crate) struct Ready(Arc<Prepared>);
impl serde::Serialize for Ready {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        serde::Serialize::serialize(&self.0.preview, s)
    }
}
struct Prepared {
    revision: Option<Revision>,
    request: Option<PictureRequest>,
    card: Card,
    preview: PicturePreview,
    expires: Instant,
}
impl Prepared {
    fn history(&self) -> Option<&'static DataFile> {
        self.request.as_ref().and_then(|r| history(&r.source))
    }

    /// Use the same guarded re-resolution for saving and uploading.
    fn revalidate(&self, dir: &Path, assets: &Assets) -> Result<(), String> {
        let Some(request) = &self.request else {
            return Ok(());
        }; // Native test card.
        let saved = if let Some(file) = self.history() {
            let (bytes, stamp) = read_log(dir, file)?;
            if Some(stamp) != self.revision {
                return Err(STALE.into());
            }
            Some(bytes)
        } else {
            None
        };
        let card =
            source::resolve(request, saved.as_deref(), assets.as_ref()).map_err(|_| STALE)?;
        if card != self.card {
            return Err(STALE.into());
        }
        Ok(())
    }
}
#[derive(Default)]
struct Slot {
    delivery: delivery::Selection,
    clears: usize,
    generation: u64,
    current: Option<Arc<Prepared>>,
    expiry: Option<tokio::task::JoinHandle<()>>,
}
impl Slot {
    fn invalidate(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.current = None;
        self.delivery = Default::default();
        if let Some(task) = self.expiry.take() {
            task.abort()
        }
    }
    fn matching(&self, id: &str) -> Option<&Arc<Prepared>> {
        self.current
            .as_ref()
            .filter(|p| p.preview.preview_id.as_str() == id && Instant::now() < p.expires)
    }
}
#[derive(Default, Clone)]
pub(crate) struct Pictures {
    slot: Arc<Mutex<Slot>>,
    render: Arc<tokio::sync::Mutex<()>>,
    dialog: Arc<tokio::sync::Mutex<()>>,
    sending: Arc<tokio::sync::Mutex<()>>,
}
// A clear can overlap an in-flight render or another clear. Refuse all
// new previews until the last clear has finished, even on cancellation.
pub(crate) struct Clearing(Pictures);
impl Drop for Clearing {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0.lock() {
            slot.clears -= 1;
        }
    }
}
impl Pictures {
    pub(crate) fn clearing(&self) -> Clearing {
        if let Ok(mut slot) = self.lock() {
            slot.invalidate();
            slot.clears += 1;
        }
        Clearing(self.clone())
    }
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Slot>, String> {
        self.slot.lock().map_err(|_| UNAVAILABLE.into())
    }
    pub(crate) fn clear(&self) {
        if let Ok(mut slot) = self.lock() {
            slot.invalidate()
        }
    }
    fn begin(&self) -> Result<u64, String> {
        let mut slot = self.lock()?;
        if slot.clears > 0 {
            return Err(UNAVAILABLE.into());
        }
        slot.invalidate();
        Ok(slot.generation)
    }
    fn check(&self, generation: u64) -> Result<(), String> {
        if self.lock()?.generation != generation {
            Err(STALE.into())
        } else {
            Ok(())
        }
    }
    fn dispose(&self, id: &str) -> Result<(), String> {
        let mut slot = self.lock()?;
        if slot
            .current
            .as_ref()
            .is_some_and(|p| p.preview.preview_id.as_str() == id)
        {
            slot.invalidate()
        }
        Ok(())
    }
    fn publish(&self, generation: u64, prepared: Arc<Prepared>) -> Result<(), String> {
        let mut slot = self.lock()?;
        if slot.generation != generation {
            return Err(STALE.into());
        }
        let weak = Arc::downgrade(&self.slot);
        let deadline = prepared.expires;
        slot.current = Some(prepared);
        slot.expiry = Some(tokio::spawn(async move {
            tokio::time::sleep_until(deadline.into()).await;
            if let Some(state) = weak.upgrade() {
                if let Ok(mut slot) = state.lock() {
                    if slot.generation == generation {
                        slot.current = None;
                        slot.delivery = Default::default();
                        slot.expiry = None;
                    }
                }
            }
        }));
        Ok(())
    }
}

type Assets = Arc<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync>;
fn assets(app: &AppHandle) -> Assets {
    let app = app.clone();
    Arc::new(move |path| asset(&app, path))
}
pub(super) fn icon_path(id: &str) -> Option<String> {
    if id.is_empty()
        || id.len() > 255
        || id.contains(['/', '\\'])
        || id.chars().any(char::is_control)
    {
        return None;
    }
    for scope in ["grinding", "gathering", "hunting"] {
        if let Some(stem) = id.strip_prefix(&format!("@{scope}:")) {
            return Some(format!("{scope}/items/{stem}.png"));
        }
    }
    if id.len() <= 8 && id.bytes().all(|b| b.is_ascii_digit()) {
        return Some(format!("items/{id:0>8}.png"));
    }
    let stem = id.replace(' ', "_").replace(['\'', '’', ':'], "");
    Some(format!("items/{stem}.png"))
}

async fn guarded<T: Send + 'static>(
    file: Option<&'static DataFile>,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    match file {
        Some(file) => file.in_turn(move |_| work()).await,
        None => off_ui_thread("picture", work).await,
    }
    .map_err(|e| match e.as_str() {
        INVALID | STALE | TOO_LARGE | LOG_TOO_LARGE => e,
        _ => UNAVAILABLE.into(),
    })
}

impl Pictures {
    async fn prepare(
        &self,
        request: PictureRequest,
        dir: PathBuf,
        assets: Assets,
    ) -> Result<Ready, String> {
        let locale = request.locale;
        self.prepare_card(Some(request), locale, dir, assets).await
    }

    async fn prepare_card(
        &self,
        request: Option<PictureRequest>,
        locale: PictureLocale,
        dir: PathBuf,
        assets: Assets,
    ) -> Result<Ready, String> {
        let generation = self.begin()?;
        // At most one renderer. Superseded waiters leave before reading the log.
        let _turn = self.render.lock().await;
        self.check(generation)?;
        let file = request.as_ref().and_then(|r| history(&r.source));
        let (saved, stamp) = if let Some(file) = file {
            let folder = dir.clone();
            let (bytes, stamp) = guarded(Some(file), move || read_log(&folder, file)).await?;
            (Some(bytes), Some(stamp))
        } else {
            (None, None)
        };
        let state = self.clone();
        let prepared = guarded(None, move || {
            state.check(generation)?;
            let card = match &request {
                Some(r) => source::resolve(r, saved.as_deref(), assets.as_ref())?,
                None => test_card(locale),
            };
            drop(saved);
            state.check(generation)?;
            let png = render::render_with_icons(&card, |id| {
                icon_path(id).and_then(|path| assets(&path))
            })?;
            if png.is_empty() || png.len() > 4 * 1024 * 1024 {
                return Err(TOO_LARGE.into());
            }
            let expires_at = (SystemTime::now() + LIFETIME)
                .duration_since(UNIX_EPOCH)
                .map_err(|_| UNAVAILABLE)?
                .as_millis() as u64;
            let preview = PicturePreview {
                preview_id: format!("p{generation}-{expires_at}").try_into()?,
                description: description(&card).try_into()?,
                png,
                expires_at_ms: expires_at.try_into()?,
            };
            Ok(Arc::new(Prepared {
                revision: stamp,
                request,
                card,
                preview,
                expires: Instant::now() + LIFETIME,
            }))
        })
        .await?;
        self.check(generation)?;
        let state = self.clone();
        guarded(file, move || {
            if let Some(f) = file {
                let current = revision(fs::metadata(dir.join(f.name)).map_err(|_| STALE)?)?;
                if Some(current) != prepared.revision {
                    return Err(STALE.into());
                }
            }
            state.publish(generation, prepared.clone())?;
            Ok(Ready(prepared))
        })
        .await
    }

    async fn save(
        &self,
        id: String,
        path: Option<PathBuf>,
        dir: PathBuf,
        assets: Assets,
    ) -> PictureOutcome {
        use PictureOutcome::*;
        let Some(path) = path else { return Cancelled };
        if !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
        {
            return Invalid;
        }
        let Some(picture) = self.lock().ok().and_then(|s| s.matching(&id).cloned()) else {
            return Stale;
        };
        let file = picture.history();
        let state = self.clone();
        // A slow destination (e.g. a USB stick) must not hold up the log writer.
        let image = picture.clone();
        let staged = guarded(None, move || {
            let original = destination(&path)?;
            let tmp = Staged::new(&path, &image.preview.png).map_err(|_| UNAVAILABLE)?;
            Ok((tmp, path, original))
        })
        .await;
        let Ok((tmp, path, original)) = staged else {
            return SaveFailed;
        };
        // Re-resolve after the dialog and staging. Keep the final check and atomic
        // replacement in one source turn, without holding the UI mutex across I/O.
        guarded(file, move || {
            picture.revalidate(&dir, &assets)?;
            if !matches!(destination(&path), Ok(now) if now==original) {
                return Ok(SaveFailed);
            }
            // Claim this save while the preview is live. Closing later cannot cancel
            // an already committed save. The dialog gate excludes a second save.
            if state.lock()?.matching(&id).is_none() {
                return Ok(Stale);
            }
            Ok(if fs::rename(&tmp.0, &path).is_ok() {
                Saved
            } else {
                SaveFailed
            })
        })
        .await
        .unwrap_or(Stale)
    }
}

// Create exclusively in the chosen directory. The sole destination change is
// the final rename after the last preview check. Failed writes leave no partial PNG.
fn destination(path: &Path) -> Result<Option<Revision>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => revision(meta).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(UNAVAILABLE.into()),
    }
}
struct Staged(PathBuf);
impl Staged {
    fn new(path: &Path, bytes: &[u8]) -> std::io::Result<Self> {
        let nonce = crate::TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let tmp = path.with_file_name(format!(".picture.{}-{nonce}.tmp", std::process::id()));
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        let cleanup = Self(tmp);
        let result = f.write_all(bytes).and_then(|_| f.sync_all());
        drop(f);
        result.map(|_| cleanup)
    }
}
impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn test_card(locale: PictureLocale) -> Card {
    let (title, line) = match locale {
        PictureLocale::En => ("Test picture", "Picture sharing works!"),
        PictureLocale::Es => ("Imagen de prueba", "¡Puedes compartir imágenes!"),
    };
    Card {
        locale,
        category: "BDO Life Companion".into(),
        title: title.into(),
        details: vec![],
        rows: vec![super::Row {
            name: line.into(),
            quantity: String::new(),
            icon: None,
        }],
        recipe: false,
    }
}

#[tauri::command]
pub(crate) async fn prepare_test_picture(
    webview: Webview,
    state: State<'_, Pictures>,
    request: Request<'_>,
) -> Result<Ready, String> {
    authorize(webview.label(), webview.window().label())?;
    let locale =
        PictureLocale::deserialize(argument(request.body(), "locale")?).map_err(|_| INVALID)?;
    state
        .prepare_card(None, locale, PathBuf::new(), Arc::new(|_| None))
        .await
}

#[tauri::command]
pub(crate) async fn prepare_picture(
    webview: Webview,
    state: State<'_, Pictures>,
    request: Request<'_>,
) -> Result<Ready, String> {
    authorize(webview.label(), webview.window().label())?;
    state
        .prepare(
            input(request.body())?,
            get_app_data_dir(),
            assets(webview.app_handle()),
        )
        .await
}
#[tauri::command]
pub(crate) async fn dispose_picture(
    webview: Webview,
    state: State<'_, Pictures>,
    request: Request<'_>,
) -> Result<(), String> {
    authorize(webview.label(), webview.window().label())?;
    state.dispose(&preview_id(request.body())?)
}
#[tauri::command]
pub(crate) async fn save_picture(
    webview: Webview,
    state: State<'_, Pictures>,
    request: Request<'_>,
) -> Result<PictureOutcome, String> {
    authorize(webview.label(), webview.window().label())?;
    let id = preview_id(request.body())?;
    let Ok(_one) = state.dialog.try_lock() else {
        return Ok(PictureOutcome::Unavailable);
    };
    if state.lock()?.matching(&id).is_none() {
        return Ok(PictureOutcome::Stale);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    webview
        .app_handle()
        .dialog()
        .file()
        .set_parent(&webview.window())
        .set_file_name("picture.png")
        .add_filter("PNG", &["png"])
        .save_file(move |path| {
            let _ = tx.send(path);
        });
    let path = rx
        .await
        .map_err(|_| UNAVAILABLE)?
        .map(|p| p.into_path())
        .transpose()
        .map_err(|_| INVALID)?;
    Ok(state
        .save(id, path, get_app_data_dir(), assets(webview.app_handle()))
        .await)
}

#[cfg(test)]
mod tests;
