use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};

use data_file::*;

mod data_file;
pub mod diagnostic;
mod discord;
pub mod hotkeys;
pub mod loot;
pub mod map_protocol;
mod picture;
pub mod session_end;
pub mod session_sharing;
mod update_check;

/// Get the app data directory path (portable - next to executable)
fn get_app_data_dir() -> PathBuf {
    // Try to get the executable's directory for portable mode
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let data_dir = exe_dir.join("data");
            return data_dir;
        }
    }
    // Fallback to current directory
    PathBuf::from(".").join("data")
}

/// The real game map folder: `map/` beside the executable, beside `data/` and never inside
/// it, so no data backup or "Export a backup..." ever copies it. Optional: absent means the
/// sketch map. Read only through the `bdomap` scheme (`map_protocol.rs`).
fn get_map_dir() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            return exe_dir.join("map");
        }
    }
    PathBuf::from(".").join("map")
}

/// Ensure app data directory exists
fn ensure_app_data_dir() -> Result<PathBuf, String> {
    let dir = get_app_data_dir();
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {}", e))?;
    }
    Ok(dir)
}

/// Write `content` to `path` atomically: write a temp file in the SAME directory
/// (a rename across volumes is not atomic), flush it to disk, then rename it over
/// the target. A crash mid-write leaves the old file intact (plus a stray
/// `.tmp`), never a truncated one. Every save file goes through here.
fn atomic_write(path: &Path, content: impl AsRef<[u8]>) -> std::io::Result<()> {
    use std::io::Write;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no file name"))?;
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    // Unique per call so two windows saving the same file never share a temp.
    let nonce = TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = parent.join(format!(".{}.{}-{}.tmp", file_name, std::process::id(), nonce));
    let result = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(content.as_ref())?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

static TMP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Damaged files set aside this session: (label, backup path).
/// The frontend asks via `take_recovered_files` so it can tell the user and
/// refuse to auto-save over what it could not read.
static RECOVERED_FILES: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());

fn note_recovered(label: &str, backup: &Path) {
    if let Ok(mut v) = RECOVERED_FILES.lock() {
        v.push((label.to_string(), backup.display().to_string()));
    }
}

#[derive(Serialize)]
pub struct RecoveredFile {
    pub label: String,
    pub backup: String,
}

/// Remove and return the recovered files with this label ("notes", "planner", ...).
fn drain_recovered(label: &str) -> Vec<RecoveredFile> {
    let Ok(mut v) = RECOVERED_FILES.lock() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    v.retain(|(l, backup)| {
        if l == label {
            out.push(RecoveredFile {
                label: l.clone(),
                backup: backup.clone(),
            });
            false
        } else {
            true
        }
    });
    out
}

/// Remove and return every recovered file except the "notes" ones, which the
/// notes store drains itself (in whatever order the startup runs).
fn drain_all_recovered_except_notes() -> Vec<RecoveredFile> {
    let Ok(mut v) = RECOVERED_FILES.lock() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    v.retain(|(l, backup)| {
        if l == "notes" {
            true
        } else {
            out.push(RecoveredFile {
                label: l.clone(),
                backup: backup.clone(),
            });
            false
        }
    });
    out
}

/// Windows "Text size" accessibility setting as a factor (1.0 = 100 %).
/// WebView2 folds it into `devicePixelRatio` while Tauri's `scaleFactor()` stays
/// 1, so a logical-px window lays out at logical / factor CSS px. Read-only
/// registry read of the user's own setting; absent value means 100 %.
fn text_scale_from_percent(percent: Option<u32>) -> f64 {
    match percent {
        Some(p) if (100..=225).contains(&p) => p as f64 / 100.0,
        _ => 1.0,
    }
}

#[cfg(windows)]
fn read_text_scale_percent() -> Option<u32> {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let mut data: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    // SAFETY: data/size point to valid locals sized for one DWORD.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Accessibility"),
            w!("TextScaleFactor"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut data as *mut u32 as *mut core::ffi::c_void),
            Some(&mut size),
        )
    };
    if status.is_ok() { Some(data) } else { None }
}

#[cfg(not(windows))]
fn read_text_scale_percent() -> Option<u32> {
    None
}

#[tauri::command]
fn get_text_scale_factor() -> f64 {
    text_scale_from_percent(read_text_scale_percent())
}

/// Every recovered file except the notes, for the one startup notice.
#[tauri::command]
fn take_all_recovered_files() -> Vec<RecoveredFile> {
    drain_all_recovered_except_notes()
}

/// Files with this label that were unreadable and moved aside at load. The
/// frontend uses it to tell the user and to skip the auto-save of a fallback.
#[tauri::command]
fn take_recovered_files(label: String) -> Vec<RecoveredFile> {
    drain_recovered(&label)
}
/// Where a damaged file is kept: `<name>.corrupt-<unix-ts>` beside it, never the name of an
/// earlier copy (a rename or a copy would replace it).
fn aside_path(path: &Path) -> PathBuf {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let mut aside = path.with_file_name(format!("{}.corrupt-{}", name, ts));
    let mut n = 2;
    while aside.exists() {
        aside = path.with_file_name(format!("{}.corrupt-{}-{}", name, ts, n));
        n += 1;
    }
    aside
}

/// Move a damaged file out of the way and remember it for the startup notice. An error means it
/// is still in place: the load must then fail too, so that nothing is saved over it.
fn set_aside(path: &Path, label: &str) -> Result<(), String> {
    let aside = aside_path(path);
    fs::rename(path, &aside).map_err(|e| format!("Failed to set the damaged {} aside: {}", label, e))?;
    eprintln!("Failed to parse {}; moved to {}.", label, aside.display());
    note_recovered(label, &aside);
    Ok(())
}

fn read_json_text(path: &Path, label: &str) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(Some(content)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
            set_aside(path, label)?;
            Ok(None)
        }
        Err(e) => Err(format!("Failed to read {}: {}", label, e)),
    }
}

/// Load a JSON file with corrupt-file recovery. If the file is missing, returns the
/// default. If present but unparseable, sets it aside and returns the default.
fn load_json_with_recovery<T, F>(path: &Path, label: &str, default: F) -> Result<T, String>
where
    T: serde::de::DeserializeOwned,
    F: FnOnce() -> T,
{
    let Some(content) = read_json_text(path, label)? else {
        return Ok(default());
    };

    match serde_json::from_str::<T>(&content) {
        Ok(data) => Ok(data),
        Err(e) => {
            eprintln!("{}: {}", label, e);
            set_aside(path, label)?;
            Ok(default())
        }
    }
}

// ============== Inventory Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct InventoryItem {
    pub item_id: String,
    pub quantity: i32,
}

/// Load inventory from CSV file
#[tauri::command]
async fn load_inventory() -> Result<Vec<InventoryItem>, String> {
    INVENTORY.in_turn(|_| read_inventory(&ensure_app_data_dir()?)).await
}

fn read_inventory(dir: &Path) -> Result<Vec<InventoryItem>, String> {
    let path = dir.join("inventory.csv");

    if !path.exists() {
        return Ok(Vec::new());
    }

    let mut items = Vec::new();
    let mut reader = csv::ReaderBuilder::new().flexible(true).from_path(&path)
        .map_err(|e| format!("Failed to open inventory file: {}", e))?;
    let mut unreadable = match reader.headers() {
        Ok(_) => false,
        Err(e) if matches!(e.kind(), csv::ErrorKind::Utf8 { .. }) => true,
        Err(e) => return Err(format!("Failed to read inventory header: {}", e)),
    };

    for result in reader.records() {
        let record = match result {
            Ok(record) => record,
            Err(e) if matches!(e.kind(), csv::ErrorKind::Utf8 { .. }) => {
                unreadable = true;
                continue;
            }
            Err(e) => return Err(format!("Failed to read record: {}", e)),
        };
        if record.len() != 2 {
            unreadable = true;
            continue;
        }
        let item_id = record.get(0).unwrap_or("").to_string();
        let amount = record.get(1).unwrap_or("").trim();

        match amount.parse::<i32>() {
            Ok(quantity) if quantity <= 0 => {}
            Ok(quantity) if !item_id.is_empty() => items.push(InventoryItem { item_id, quantity }),
            _ => unreadable |= !(item_id.is_empty() && amount.is_empty()),
        }
    }

    // The frontend keys stock by lowercase name. Combine case variants before they reach it,
    // and leave the last-row behavior for identical spellings in groups without a case clash.
    let mut groups = HashMap::new();
    for (index, item) in items.iter().enumerate() {
        let group = groups
            .entry(item.item_id.to_lowercase())
            .or_insert((index, 0_i32, false));
        group.2 |= item.item_id != items[group.0].item_id;
        group.1 = group.1.saturating_add(item.quantity);
    }
    let has_case_clashes = groups.values().any(|&(_, _, clashes)| clashes);
    if has_case_clashes {
        let mut index = 0;
        items.retain_mut(|item| {
            let (first, total, clashes) = groups[&item.item_id.to_lowercase()];
            let keep = !clashes || first == index;
            if clashes && keep {
                item.quantity = total;
            }
            index += 1;
            keep
        });
    }

    // Keep the original file first, then put the recovered rows in place for the next start.
    if unreadable || has_case_clashes {
        drop(reader);
        let aside = aside_path(&path);
        fs::copy(&path, &aside).map_err(|e| format!("Failed to keep a copy of the inventory: {}", e))?;
        write_inventory(dir, items.clone())?;
        if unreadable {
            note_recovered(INVENTORY.label, &aside);
        }
        if has_case_clashes {
            note_recovered("inventory case clashes", &aside);
        }
    }

    Ok(items)
}

/// Save inventory to CSV file
#[tauri::command]
async fn save_inventory(items: Vec<InventoryItem>) -> Result<(), String> {
    INVENTORY.in_turn(move |_| write_inventory(&ensure_app_data_dir()?, items)).await
}

fn write_inventory(dir: &Path, items: Vec<InventoryItem>) -> Result<(), String> {
    let path = dir.join("inventory.csv");

    // Build the CSV in memory, then write it atomically.
    let mut writer = csv::Writer::from_writer(Vec::new());

    writer
        .write_record(["ItemId", "Quantity"])
        .map_err(|e| format!("Failed to write header: {}", e))?;

    for item in items {
        if item.quantity > 0 {
            writer
                .write_record([&item.item_id, &item.quantity.to_string()])
                .map_err(|e| format!("Failed to write record: {}", e))?;
        }
    }

    let bytes = writer
        .into_inner()
        .map_err(|e| format!("Failed to flush: {}", e))?;
    atomic_write(&path, bytes).map_err(|e| format!("Failed to write inventory file: {}", e))?;
    Ok(())
}

// ============== Settings Commands ==============

// KEEP IN SYNC with `DEFAULT_SETTINGS.window_state` in
// tauri-svelte/src/lib/services/persistence.ts.
#[derive(Serialize, Deserialize, Clone)]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub view_mode: String,
}

impl Default for WindowState {
    fn default() -> Self {
        WindowState {
            width: 560,
            height: 620, // KEEP IN SYNC with DEFAULT_SETTINGS.window_state (persistence.ts)
            x: None,
            y: None,
            view_mode: "full".to_string(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase", from = "serde_json::Value")]
pub enum ThemePreference {
    #[default]
    Parchment,
    Dark,
    System,
}

// An invalid preference must not trigger recovery of an otherwise valid settings file.
impl From<serde_json::Value> for ThemePreference {
    fn from(value: serde_json::Value) -> Self {
        match value.as_str() {
            Some("dark") => Self::Dark,
            Some("system") => Self::System,
            _ => Self::Parchment,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct AppSettings {
    #[serde(default = "default_transparency")]
    pub transparency: f64,
    #[serde(default)]
    pub cooking_total_mastery: i32,
    #[serde(default)]
    pub alchemy_total_mastery: i32,
    #[serde(default = "default_region")]
    pub server_region: String,
    // Empty when absent on purpose: initSettings (settings.ts) fills it from server_region, which
    // defaults to "NA", so a fresh install shows NA and an old file keeps its own server's region.
    #[serde(default)]
    pub market_region: String,
    #[serde(default)]
    pub favorites: Vec<String>,
    #[serde(default)]
    pub window_state: WindowState,
    #[serde(default = "default_true")]
    pub boss_sound_enabled: bool,
    #[serde(default = "default_true")]
    pub timer_sound_enabled: bool,
    #[serde(default = "default_boss_alert_minutes")]
    pub boss_alert_minutes: i32,
    /// Basename of the user-imported boss alert sound (e.g. `boss_alert_sound.mp3`)
    /// living in the app data dir. Empty string = use the built-in synth beep.
    #[serde(default)]
    pub boss_sound_custom_name: String,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default)]
    pub font_bold: bool,
    #[serde(default)]
    pub theme: ThemePreference,
    #[serde(default = "default_font_size")]
    pub font_size: String,
    #[serde(default)]
    pub barter_level: String,
    #[serde(default)]
    pub has_value_pack: bool,
    #[serde(default = "default_true")]
    pub always_on_top: bool,
    #[serde(default)]
    pub hidden_bosses: Vec<String>,
    #[serde(default = "default_true")]
    pub mini_show_clocks: bool,
    #[serde(default = "default_true")]
    pub clock_format_24h: bool,
    #[serde(default = "default_locale")]
    pub locale: String,
    /// Scratchpad floating panel — open state persists across launches.
    #[serde(default = "default_true")]
    pub scratchpad_open: bool,
    /// Scratchpad dragged position (window-space px); None = default corner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scratchpad_pos: Option<ScratchpadPos>,
    /// Scratchpad detached into its own OS window (default since v2.8.2).
    #[serde(default = "default_true")]
    pub scratchpad_detached: bool,
    /// One-time v2.8.2 detached-by-default migration marker. Deliberately
    /// plain `default` (false): a settings.json written before the field
    /// existed triggers the TS-side flip exactly once.
    #[serde(default)]
    pub scratchpad_default_migrated: bool,
    /// Detached scratchpad window bounds in physical px; None = default placement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scratchpad_win: Option<ScratchpadWin>,
    /// Note editor window bounds in physical px; None = default placement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_win: Option<ScratchpadWin>,
    /// Id of the note the single editor window holds; None = editor closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_editing_id: Option<String>,
    /// Layout preferences (Parchment 7.3): status-strip slot ("top"/"bottom"/"hidden"),
    /// which crafting module leads ("list"/"detail"), crafting density
    /// ("comfortable"/"compact"), panel toggles, and full-window UI scale (%).
    #[serde(default = "default_strip_slot")]
    pub strip_slot: String,
    #[serde(default = "default_crafting_lead")]
    pub crafting_lead: String,
    #[serde(default = "default_crafting_density")]
    pub crafting_density: String,
    #[serde(default = "default_true")]
    pub show_last_kill: bool,
    #[serde(default = "default_true")]
    pub show_used_in: bool,
    #[serde(default = "default_ui_scale")]
    pub ui_scale: u32,
    /// Last size of the window in FULL mode, physical px. Kept apart from
    /// `window_state`, which the mini and medium widgets overwrite with their
    /// own sizes, so returning to full restores the user's size. None = default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_window_size: Option<WindowSize>,
    /// My workshops (Furniture W4): furniture.json workshop id -> level the
    /// player set (absent = not theirs). A map so any key round-trips: a house
    /// id the data later drops, and W5's `kind:<type>` keys, are kept as written.
    #[serde(default)]
    pub my_workshops: std::collections::BTreeMap<String, u32>,
    /// Bartering → Routes: height of the trade ledger under the map, CSS px.
    /// None = the default (180, set in TS). Optional so a file written before
    /// the field existed loads; TS clamps it on load and to the window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub barter_ledger_px: Option<u32>,
    /// Look for a new public version at start, at most once a day (update_check.rs).
    #[serde(default = "default_true")]
    pub update_check: bool,
    /// When GitHub last answered, ms since 1970. 0 = never.
    #[serde(default)]
    pub update_checked_at: i64,
    /// Newest public version seen, "2.12.0". Empty = none yet.
    #[serde(default)]
    pub update_latest: String,
    /// Version whose notice the user closed. Empty = none.
    #[serde(default)]
    pub update_dismissed: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct WindowSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ScratchpadPos {
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ScratchpadWin {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

fn default_true() -> bool {
    true
}

fn default_strip_slot() -> String {
    "top".to_string()
}

fn default_crafting_lead() -> String {
    "list".to_string()
}

fn default_crafting_density() -> String {
    "comfortable".to_string()
}

fn default_ui_scale() -> u32 {
    100
}

fn default_boss_alert_minutes() -> i32 {
    5
}

fn default_transparency() -> f64 {
    0.95 // KEEP IN SYNC with DEFAULT_SETTINGS.transparency (persistence.ts)
}

fn default_region() -> String {
    "NA".to_string()
}

fn default_font_family() -> String {
    "system".to_string()
}

fn default_font_size() -> String {
    "default".to_string()
}

/// Empty string marks "never set yet" — TS-side `initSettings` detects this on
/// first launch and applies the system locale (or falls back to "en"). Once
/// resolved it gets saved back, so the empty branch only fires once per install.
fn default_locale() -> String {
    String::new()
}

/// Build an AppSettings via serde so `#[serde(default = "...")]` annotations
/// run. `AppSettings::default()` (from `#[derive(Default)]`) ignores those and
/// would yield `false` for every default-true bool — so a fresh install would
/// have animations/clocks/always-on-top off until the user discovered the
/// toggles. Going through `from_str("{}")` makes every field follow its serde
/// default.
fn defaulted_app_settings() -> AppSettings {
    serde_json::from_str("{}").unwrap_or_default()
}

#[derive(Serialize)]
struct SettingsWithRevision {
    settings: AppSettings,
    revision: u64,
}

/// Load settings plus the revision they reflect. A window subscribes to
/// `settings-changed` first, then calls this, and ignores any buffered event
/// whose revision is not newer than the one returned here.
#[tauri::command]
async fn load_settings_synced() -> Result<SettingsWithRevision, String> {
    SETTINGS.in_turn(|revision| {
        Ok(SettingsWithRevision {
            settings: read_settings_file(&ensure_app_data_dir()?)?,
            revision: *revision,
        })
    })
    .await
}

#[derive(Serialize, Clone)]
struct SettingsChangedPayload {
    source: String,
    revision: u64,
    patch: serde_json::Map<String, serde_json::Value>,
}

/// Merge a partial settings object into the current file.
///
/// Only the keys present in `patch` change; every other field keeps the value
/// on disk. The merged result goes back through the `AppSettings` struct, so a
/// patch key of the wrong type is an error (nothing is written) and an unknown
/// key is dropped. Returns the merged settings and the patch as it was stored
/// (normalised values, unknown keys removed) for the change event.
fn merge_settings_patch(
    current: &AppSettings,
    patch: &serde_json::Value,
) -> Result<(AppSettings, serde_json::Map<String, serde_json::Value>), String> {
    let patch_obj = patch
        .as_object()
        .ok_or_else(|| "Settings patch must be a JSON object".to_string())?;
    let mut merged_value = serde_json::to_value(current)
        .map_err(|e| format!("Failed to serialize settings: {}", e))?;
    let merged_obj = merged_value
        .as_object_mut()
        .ok_or_else(|| "Settings did not serialize to an object".to_string())?;
    for (k, v) in patch_obj {
        merged_obj.insert(k.clone(), v.clone());
    }
    let merged: AppSettings = serde_json::from_value(merged_value)
        .map_err(|e| format!("Invalid settings patch: {}", e))?;

    // Echo what was stored, read back from the merged struct. A key absent
    // after the round trip is either an Option set to None (skipped when
    // serialising: echo null) or a key the struct does not declare (drop it).
    let stored = serde_json::to_value(&merged)
        .map_err(|e| format!("Failed to serialize settings: {}", e))?;
    let stored_obj = stored.as_object().cloned().unwrap_or_default();
    let mut applied = serde_json::Map::new();
    for (k, v) in patch_obj {
        match stored_obj.get(k) {
            Some(sv) => {
                applied.insert(k.clone(), sv.clone());
            }
            None if v.is_null() => {
                applied.insert(k.clone(), serde_json::Value::Null);
            }
            None => {}
        }
    }
    Ok((merged, applied))
}

/// Merge `patch` into the file in `dir`, count the write, then `announce` the
/// revision and what was stored. An error means nothing was written, counted or
/// announced. Runs in the turn of `SETTINGS`, which makes it one step.
fn save_settings_patch(
    dir: &Path,
    patch: &serde_json::Value,
    revision: &mut u64,
    announce: impl FnOnce(u64, serde_json::Map<String, serde_json::Value>),
) -> Result<u64, String> {
    let current = read_settings_file(dir)?;
    let (merged, applied) = merge_settings_patch(&current, patch)?;
    SETTINGS.write(dir, &merged)?;
    *revision += 1;
    if !applied.is_empty() {
        announce(*revision, applied);
    }
    Ok(*revision)
}

/// Write only the given settings keys, then tell every window
/// (`settings-changed`) what changed. A window that saves only the keys it
/// changed can never put back an older value of a key another window changed —
/// the bug a whole-snapshot save had.
#[tauri::command]
async fn update_settings(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    patch: serde_json::Value,
) -> Result<u64, String> {
    let source = webview.label().to_string();
    SETTINGS.in_turn(move |revision| {
        save_settings_patch(&ensure_app_data_dir()?, &patch, revision, |revision, patch| {
            // Still inside the turn, so events leave in revision order.
            let _ = app.emit("settings-changed", SettingsChangedPayload { source, revision, patch });
        })
    })
    .await
}

/// Read settings.json, recovering from a corrupt file. Caller has the turn.
fn read_settings_file(dir: &Path) -> Result<AppSettings, String> {
    SETTINGS.read(dir, defaulted_app_settings)
}

/// Get app data directory path
#[tauri::command]
async fn get_data_path() -> Result<String, String> {
    off_ui_thread("data folder", || Ok(ensure_app_data_dir()?.to_string_lossy().to_string())).await
}

// ============== Crafting Log Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct CraftingSession {
    pub id: String,
    pub timestamp: String,
    #[serde(rename = "recipeId")]
    pub recipe_id: String,
    #[serde(rename = "recipeName")]
    pub recipe_name: String,
    pub category: String,
    pub mastery: i32,
    pub crafted: i32,
    pub yielded: i32,
    #[serde(rename = "canCraft")]
    pub can_craft: i32,
    #[serde(
        rename = "silverEarned",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub silver_earned: Option<i64>,
    #[serde(
        default,
        deserialize_with = "session_sharing::optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub timing: Option<session_sharing::RecipeTiming>,
    #[serde(
        rename = "additionalOutputs",
        default,
        deserialize_with = "session_sharing::additional_outputs",
        skip_serializing_if = "Option::is_none"
    )]
    pub additional_outputs: Option<Vec<session_sharing::RecordedOutput>>,
}

fn validate_crafting_sharing_fields(sessions: &[CraftingSession]) -> Result<(), String> {
    use session_sharing::checked_session_sum;
    use std::collections::HashSet;

    struct Timer<'a> {
        row: &'a CraftingSession,
        timing: &'a session_sharing::RecipeTiming,
        rows: u64,
        yielded: u64,
        extras: HashMap<&'a str, u64>,
    }

    let mut ids = HashSet::new();
    let mut timers = HashMap::new();
    for session in sessions {
        if !ids.insert(&session.id) {
            return Err("Duplicate crafting entry ID".into());
        }
        let Some(timing) = &session.timing else {
            continue;
        };
        if session.recipe_id.trim().is_empty()
            || !matches!(
                session.category.as_str(),
                "cooking" | "alchemy" | "draughts" | "processing" | "furniture"
            )
        {
            return Err("Invalid craft timer".into());
        }
        let timer = timers.entry(timing.timer_id.as_str()).or_insert_with(|| Timer {
            row: session,
            timing,
            rows: 0,
            yielded: 0,
            extras: HashMap::new(),
        });
        if timer.row.recipe_id != session.recipe_id
            || timer.row.category != session.category
            || timer.timing.finished != timing.finished
        {
            return Err("Inconsistent craft timer membership".into());
        }
        timer.rows += 1;
        let yielded = u64::try_from(session.yielded).map_err(|_| "Negative craft timer yield")?;
        timer.yielded = checked_session_sum([timer.yielded, yielded])?;
        for output in session.additional_outputs.iter().flatten() {
            let total = timer.extras.entry(output.item_id.as_str()).or_default();
            *total = checked_session_sum([*total, output.count.get()])?;
        }
    }
    for timer in timers.into_values() {
        if let Some(final_timing) = &timer.timing.finished {
            // Deletions can leave a strict subset of the original timer rows.
            let original_rows = final_timing.original_rows.get();
            let original_yield = final_timing.original_yield.get();
            if timer.rows > original_rows
                || timer.yielded > original_yield
                || (timer.rows == original_rows && timer.yielded != original_yield)
            {
                return Err("Invalid recorded craft timer totals".into());
            }
        }
    }
    Ok(())
}

/// Load crafting log from JSON file
#[tauri::command]
async fn load_crafting_log() -> Result<Vec<CraftingSession>, String> {
    let rows: Vec<CraftingSession> = CRAFTING_LOG.load(Vec::new).await?;
    validate_crafting_sharing_fields(&rows)?;
    Ok(rows)
}

/// Save crafting log to JSON file
#[tauri::command]
async fn save_crafting_log(sessions: Vec<CraftingSession>) -> Result<(), String> {
    validate_crafting_sharing_fields(&sessions)?;
    CRAFTING_LOG.save(sessions).await
}

// ============== Manual Session Commands ==============

#[tauri::command]
async fn load_fishing_sessions() -> Result<session_sharing::FishingFile, String> {
    FISHING_SESSIONS.load_guarded(ensure_app_data_dir).await
}

#[tauri::command]
async fn save_fishing_sessions(data: session_sharing::FishingFile) -> Result<(), String> {
    FISHING_SESSIONS.save_guarded(ensure_app_data_dir, data).await
}

#[tauri::command]
async fn load_gathering_sessions() -> Result<session_sharing::GatheringFile, String> {
    GATHERING_SESSIONS.load_guarded(ensure_app_data_dir).await
}

#[tauri::command]
async fn save_gathering_sessions(data: session_sharing::GatheringFile) -> Result<(), String> {
    GATHERING_SESSIONS.save_guarded(ensure_app_data_dir, data).await
}

// ============== Grinding Log Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct GrindingLootItem {
    #[serde(rename = "itemId")]
    pub item_id: String,
    #[serde(rename = "itemName")]
    pub item_name: String,
    pub count: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<i32>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct GrindingSession {
    pub id: String,
    pub timestamp: String,
    #[serde(rename = "spotId")]
    pub spot_id: String,
    #[serde(rename = "spotName")]
    pub spot_name: String,
    #[serde(rename = "durationSeconds")]
    pub duration_seconds: i64,
    pub loot: Vec<GrindingLootItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ap: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dp: Option<i32>,
}

/// Load grinding log from JSON file
#[tauri::command]
async fn load_grinding_log() -> Result<Vec<GrindingSession>, String> {
    GRINDING_LOG.load(Vec::new).await
}

/// Save grinding log to JSON file
#[tauri::command]
async fn save_grinding_log(sessions: Vec<GrindingSession>) -> Result<(), String> {
    GRINDING_LOG.save(sessions).await
}

// ============== Planner Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct CraftingPlan {
    pub id: String,
    #[serde(rename = "goalRecipeId")]
    pub goal_recipe_id: String,
    #[serde(rename = "goalRecipeName")]
    pub goal_recipe_name: String,
    #[serde(rename = "goalCategory")]
    pub goal_category: String,
    #[serde(rename = "goalQuantity")]
    pub goal_quantity: i32,
    #[serde(rename = "completedSteps")]
    pub completed_steps: Vec<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PlannerData {
    pub plans: Vec<CraftingPlan>,
    #[serde(rename = "activePlanId")]
    pub active_plan_id: Option<String>,
}

/// Load planner data from JSON file (backward compat: plain array → PlannerData)
#[tauri::command]
async fn load_planner() -> Result<PlannerData, String> {
    PLANNER.in_turn(|_| read_planner(&ensure_app_data_dir()?)).await
}

fn read_planner(dir: &Path) -> Result<PlannerData, String> {
    let path = dir.join("planner.json");

    let default = || PlannerData {
        plans: Vec::new(),
        active_plan_id: None,
    };

    let Some(content) = read_json_text(&path, PLANNER.label)? else {
        return Ok(default());
    };

    // Try new format first (PlannerData with activePlanId)
    if let Ok(data) = serde_json::from_str::<PlannerData>(&content) {
        return Ok(data);
    }

    // Fallback: old format was a plain array of plans
    if let Ok(plans) = serde_json::from_str::<Vec<CraftingPlan>>(&content) {
        return Ok(PlannerData {
            plans,
            active_plan_id: None,
        });
    }

    // Neither format parsed.
    set_aside(&path, PLANNER.label)?;
    Ok(default())
}

/// Save planner data to JSON file
#[tauri::command]
async fn save_planner(plans: Vec<CraftingPlan>, active_plan_id: Option<String>) -> Result<(), String> {
    PLANNER
        .save(PlannerData {
            plans,
            active_plan_id,
        })
        .await
}

// ============== Craft Queue Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct CraftQueueBatch {
    pub id: String,
    #[serde(rename = "recipeId")]
    pub recipe_id: String,
    #[serde(rename = "recipeName")]
    pub recipe_name: String,
    pub category: String,
    pub quantity: i32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CraftQueueData {
    #[serde(default)]
    pub batches: Vec<CraftQueueBatch>,
    #[serde(rename = "secPerCraft", default = "default_sec_per_craft")]
    pub sec_per_craft: f64,
}

fn default_sec_per_craft() -> f64 {
    10.0
}

/// Load the craft queue from JSON file
#[tauri::command]
async fn load_craft_queue() -> Result<CraftQueueData, String> {
    CRAFT_QUEUE
        .load(|| CraftQueueData {
            batches: Vec::new(),
            sec_per_craft: default_sec_per_craft(),
        })
        .await
}

/// Save the craft queue to JSON file
#[tauri::command]
async fn save_craft_queue(batches: Vec<CraftQueueBatch>, sec_per_craft: f64) -> Result<(), String> {
    CRAFT_QUEUE
        .save(CraftQueueData {
            batches,
            sec_per_craft,
        })
        .await
}

// ============== Treasure Progress Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct PieceProgress {
    #[serde(rename = "pieceId")]
    pub piece_id: String,
    #[serde(rename = "treasureId")]
    pub treasure_id: String,
    #[serde(rename = "hoursSpent")]
    pub hours_spent: f64,
    pub obtained: bool,
    #[serde(
        rename = "obtainedDate",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub obtained_date: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TreasureProgressData {
    pub pieces: Vec<PieceProgress>,
}

/// Load treasure progress from JSON file
#[tauri::command]
async fn load_treasure_progress() -> Result<TreasureProgressData, String> {
    TREASURE_PROGRESS.load(|| TreasureProgressData {
        pieces: Vec::new(),
    }).await
}

/// Save treasure progress to JSON file
#[tauri::command]
async fn save_treasure_progress(data: TreasureProgressData) -> Result<(), String> {
    TREASURE_PROGRESS.save(data).await
}

// ============== Hunting Log Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct HuntingLootItem {
    #[serde(rename = "itemId")]
    pub item_id: String,
    #[serde(rename = "itemName")]
    pub item_name: String,
    pub count: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<i32>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct HuntingSession {
    pub id: String,
    pub timestamp: String,
    #[serde(rename = "spotId")]
    pub spot_id: String,
    #[serde(rename = "spotName")]
    pub spot_name: String,
    #[serde(rename = "durationSeconds")]
    pub duration_seconds: i64,
    pub loot: Vec<HuntingLootItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mastery: Option<i32>,
    #[serde(
        rename = "matchlockTier",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub matchlock_tier: Option<String>,
    #[serde(
        rename = "butcheringKnife",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub butchering_knife: Option<String>,
}

/// Load hunting log from JSON file
#[tauri::command]
async fn load_hunting_log() -> Result<Vec<HuntingSession>, String> {
    HUNTING_LOG.load(Vec::new).await
}

/// Save hunting log to JSON file
#[tauri::command]
async fn save_hunting_log(sessions: Vec<HuntingSession>) -> Result<(), String> {
    HUNTING_LOG.save(sessions).await
}

// ============== Bartering Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct BarterInventoryData {
    #[serde(default)]
    pub items: std::collections::HashMap<String, i32>,
    #[serde(rename = "crowCoins", default)]
    pub crow_coins: i32,
    #[serde(rename = "lastUpdated", default)]
    pub last_updated: String,
}

/// Load barter inventory from JSON file
#[tauri::command]
async fn load_barter_inventory() -> Result<BarterInventoryData, String> {
    BARTER_INVENTORY.load(|| BarterInventoryData {
        items: std::collections::HashMap::new(),
        crow_coins: 0,
        last_updated: String::new(),
    }).await
}

/// Save barter inventory to JSON file
#[tauri::command]
async fn save_barter_inventory(data: BarterInventoryData) -> Result<(), String> {
    BARTER_INVENTORY.save(data).await
}

#[derive(Serialize, Deserialize, Clone)]
pub struct BarterSessionEntry {
    pub id: String,
    pub date: String,
    pub timestamp: String,
    #[serde(rename = "barterLevel")]
    pub barter_level: String,
    #[serde(rename = "hasValuePack")]
    pub has_value_pack: bool,
    #[serde(rename = "parleyBudget")]
    pub parley_budget: i64,
    #[serde(rename = "parleySpent")]
    pub parley_spent: i64,
    #[serde(rename = "totalBarters")]
    pub total_barters: i32,
    #[serde(rename = "refreshesUsed")]
    pub refreshes_used: i32,
    #[serde(rename = "t1Barters", default, skip_serializing_if = "Option::is_none")]
    pub t1_barters: Option<i32>,
    #[serde(rename = "t2Barters", default, skip_serializing_if = "Option::is_none")]
    pub t2_barters: Option<i32>,
    #[serde(rename = "t3Barters", default, skip_serializing_if = "Option::is_none")]
    pub t3_barters: Option<i32>,
    #[serde(rename = "t4Barters", default, skip_serializing_if = "Option::is_none")]
    pub t4_barters: Option<i32>,
    #[serde(rename = "t5Barters", default, skip_serializing_if = "Option::is_none")]
    pub t5_barters: Option<i32>,
    #[serde(rename = "t6Barters", default, skip_serializing_if = "Option::is_none")]
    pub t6_barters: Option<i32>,
    #[serde(rename = "t7Barters", default, skip_serializing_if = "Option::is_none")]
    pub t7_barters: Option<i32>,
    #[serde(rename = "t5Sold")]
    pub t5_sold: i32,
    #[serde(rename = "t5SoldMargoria")]
    pub t5_sold_margoria: i32,
    #[serde(rename = "t6Sold", default)]
    pub t6_sold: i32,
    #[serde(rename = "t7Sold", default)]
    pub t7_sold: i32,
    #[serde(rename = "crowCoinsEarned")]
    pub crow_coins_earned: i32,
    #[serde(rename = "silverEarned")]
    pub silver_earned: i64,
    #[serde(rename = "silverInvested")]
    pub silver_invested: i64,
    #[serde(rename = "netProfit")]
    pub net_profit: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// Load barter log from JSON file
#[tauri::command]
async fn load_barter_log() -> Result<Vec<BarterSessionEntry>, String> {
    BARTER_LOG.load(Vec::new).await
}

/// Save barter log to JSON file
#[tauri::command]
async fn save_barter_log(sessions: Vec<BarterSessionEntry>) -> Result<(), String> {
    BARTER_LOG.save(sessions).await
}

// ============== Bartering Routes Commands (Routes/Logs feature) ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct TradeEntry {
    pub id: String,
    pub ts: i64,
    #[serde(rename = "nodeId")]
    pub node_id: String,
    #[serde(rename = "receiveName")]
    pub receive_name: String,
    #[serde(rename = "receiveTier")]
    pub receive_tier: i32,
    #[serde(rename = "receiveSp", default, skip_serializing_if = "Option::is_none")]
    pub receive_sp: Option<bool>,
    pub qty: i32,
    #[serde(rename = "silverPerUnit")]
    pub silver_per_unit: i64,
    #[serde(rename = "giveText", default, skip_serializing_if = "Option::is_none")]
    pub give_text: Option<String>,
    #[serde(
        rename = "receiveItemId",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub receive_item_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct RouteSessionData {
    pub id: String,
    #[serde(rename = "startedAt")]
    pub started_at: i64,
    #[serde(default)]
    pub trades: Vec<TradeEntry>,
    #[serde(rename = "parleyMax")]
    pub parley_max: i64,
    #[serde(rename = "parleyRefilled", default)]
    pub parley_refilled: i64,
    #[serde(rename = "barterLevelAtStart")]
    pub barter_level_at_start: String,
    #[serde(rename = "hasValuePackAtStart", default)]
    pub has_value_pack_at_start: bool,
    #[serde(rename = "pausedMs", default)]
    pub paused_ms: i64,
    #[serde(rename = "pausedAt", default)]
    pub paused_at: Option<i64>,
}

/// Load the in-progress route session, or null if none exists
#[tauri::command]
async fn load_barter_route_current() -> Result<Option<RouteSessionData>, String> {
    BARTER_ROUTE_CURRENT.load(|| None).await
}

/// Save (or clear with `null`) the in-progress route session
#[tauri::command]
async fn save_barter_route_current(data: Option<RouteSessionData>) -> Result<(), String> {
    BARTER_ROUTE_CURRENT.save(data).await
}

#[derive(Serialize, Deserialize, Clone)]
pub struct RouteLogEntry {
    pub id: String,
    pub date: String,
    #[serde(rename = "startedAt")]
    pub started_at: i64,
    #[serde(rename = "endedAt")]
    pub ended_at: i64,
    #[serde(rename = "durationSeconds")]
    pub duration_seconds: i64,
    #[serde(default)]
    pub trades: Vec<TradeEntry>,
    #[serde(rename = "totalSilver")]
    pub total_silver: i64,
    #[serde(rename = "totalQty")]
    pub total_qty: i32,
    #[serde(rename = "visitedNodeIds", default)]
    pub visited_node_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(rename = "parleyMax")]
    pub parley_max: i64,
    #[serde(rename = "parleySpent")]
    pub parley_spent: i64,
    #[serde(rename = "parleyRefilled", default)]
    pub parley_refilled: i64,
    #[serde(rename = "barterLevelAtStart")]
    pub barter_level_at_start: String,
    #[serde(rename = "hasValuePackAtStart", default)]
    pub has_value_pack_at_start: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy: Option<bool>,
}

#[tauri::command]
async fn load_barter_route_log() -> Result<Vec<RouteLogEntry>, String> {
    BARTER_ROUTE_LOG.load(Vec::new).await
}

#[tauri::command]
async fn save_barter_route_log(logs: Vec<RouteLogEntry>) -> Result<(), String> {
    BARTER_ROUTE_LOG.save(logs).await
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PositionOverride {
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CustomNodeData {
    pub id: String,
    pub name: String,
    pub tier: i32,
    pub region: String,
    pub x: f64,
    pub y: f64,
    #[serde(rename = "parleyCostKey")]
    pub parley_cost_key: String,
    #[serde(default = "default_true")]
    pub custom: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct BarterMapLayoutData {
    #[serde(
        rename = "schemaVersion",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub schema_version: Option<u32>,
    #[serde(rename = "positionOverrides", default)]
    pub position_overrides: std::collections::HashMap<String, PositionOverride>,
    #[serde(rename = "customNodes", default)]
    pub custom_nodes: Vec<CustomNodeData>,
}

#[tauri::command]
async fn load_barter_map_layout() -> Result<BarterMapLayoutData, String> {
    BARTER_MAP_LAYOUT.load(|| BarterMapLayoutData {
        schema_version: None,
        position_overrides: std::collections::HashMap::new(),
        custom_nodes: Vec::new(),
    }).await
}

#[tauri::command]
async fn save_barter_map_layout(data: BarterMapLayoutData) -> Result<(), String> {
    BARTER_MAP_LAYOUT.save(data).await
}

/// One-shot migration: if the legacy barter_log.json still exists, return its
/// contents to the frontend (which folds them into the new route log) and
/// rename the file to barter_log.legacy.json so it's never read again. Returns
/// None if the file is already migrated or never existed.
#[tauri::command]
async fn migrate_legacy_barter_log() -> Result<Option<Vec<BarterSessionEntry>>, String> {
    BARTER_LOG.in_turn(|_| set_legacy_barter_log_aside(&ensure_app_data_dir()?)).await
}

fn set_legacy_barter_log_aside(dir: &Path) -> Result<Option<Vec<BarterSessionEntry>>, String> {
    let path = dir.join("barter_log.json");
    let Some(content) = read_json_text(&path, BARTER_LOG.label)? else {
        return Ok(None);
    };
    let sessions: Vec<BarterSessionEntry> = match serde_json::from_str(&content) {
        Ok(v) => v,
        Err(e) => {
            // Corrupt file — set it aside and skip migration so the user isn't blocked
            eprintln!("Legacy barter log unparseable: {}", e);
            set_aside(&path, BARTER_LOG.label)?;
            return Ok(None);
        }
    };
    // Rename so we never re-read the legacy file
    let archive = dir.join("barter_log.legacy.json");
    fs::rename(&path, &archive)
        .map_err(|e| format!("Failed to archive legacy barter log: {}", e))?;
    Ok(Some(sessions))
}

// ============== Ship Progress Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct ShipProgressEntry {
    pub variant: String,
    #[serde(default)]
    pub materials: std::collections::HashMap<String, i32>,
    #[serde(rename = "completedStages", default)]
    pub completed_stages: std::collections::HashMap<String, bool>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ShipProgressData {
    #[serde(default)]
    pub paths: Vec<ShipProgressEntry>,
    /// Raw crafting-ingredient counts (Lyngbakr's Bone, Starlight Hardener, ...).
    /// Deliberately NOT per-path: the player has one pile of each, and every
    /// Carrack variant draws from it. Keyed by recipe ingredient id.
    #[serde(default)]
    pub ingredients: std::collections::HashMap<String, i32>,
}

/// Load ship progress from JSON file
#[tauri::command]
async fn load_ship_progress() -> Result<ShipProgressData, String> {
    SHIP_PROGRESS.load(|| ShipProgressData {
        paths: Vec::new(),
        ingredients: std::collections::HashMap::new(),
    }).await
}

/// Save ship progress to JSON file
#[tauri::command]
async fn save_ship_progress(data: ShipProgressData) -> Result<(), String> {
    SHIP_PROGRESS.save(data).await
}

// ============== Sailor Roster Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct SailorEntry {
    pub id: String,
    pub name: String,
    pub level: i32,
    pub speed: f64,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SailorRosterData {
    #[serde(default)]
    pub sailors: Vec<SailorEntry>,
}

/// Load sailor roster from JSON file
#[tauri::command]
async fn load_sailor_roster() -> Result<SailorRosterData, String> {
    SAILOR_ROSTER.load(|| SailorRosterData {
        sailors: Vec::new(),
    }).await
}

/// Save sailor roster to JSON file
#[tauri::command]
async fn save_sailor_roster(data: SailorRosterData) -> Result<(), String> {
    SAILOR_ROSTER.save(data).await
}

// ============== Weekly Tasks Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct WeeklyTaskProgressEntry {
    #[serde(rename = "taskId")]
    pub task_id: String,
    #[serde(rename = "highestStageCleared", default)]
    pub highest_stage_cleared: i32,
    #[serde(rename = "completedThisWeek", default)]
    pub completed_this_week: bool,
    #[serde(rename = "firstClearStages", default)]
    pub first_clear_stages: Vec<i32>,
    #[serde(rename = "weekStartIso", default)]
    pub week_start_iso: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct WeeklyTaskProgressData {
    #[serde(default)]
    pub tasks: Vec<WeeklyTaskProgressEntry>,
    #[serde(rename = "lastResetCheck", default)]
    pub last_reset_check: String,
}

#[tauri::command]
async fn load_weekly_tasks() -> Result<WeeklyTaskProgressData, String> {
    WEEKLY_TASKS.load(|| WeeklyTaskProgressData {
        tasks: Vec::new(),
        last_reset_check: String::new(),
    }).await
}

#[tauri::command]
async fn save_weekly_tasks(data: WeeklyTaskProgressData) -> Result<(), String> {
    WEEKLY_TASKS.save(data).await
}

// ============== Custom Boss Alert Sound Commands ==============

/// Whitelisted audio extensions for the custom boss alert sound.
const BOSS_SOUND_EXTENSIONS: &[&str] = &["mp3", "wav", "ogg", "m4a", "aac", "flac"];

/// Hard cap on the imported sound file size (10 MB). A boss alert is
/// supposed to be a short notification, not a song.
const BOSS_SOUND_MAX_BYTES: u64 = 10 * 1024 * 1024;

/// Copy a user-selected audio file into the app data dir as
/// `boss_alert_sound.<ext>`. Removes any previously imported sound files
/// first so the data dir stays clean. Returns the destination filename so
/// the front-end can persist it in settings.
#[tauri::command]
async fn set_boss_alert_sound(source_path: String) -> Result<String, String> {
    // Read before the turn: the file may be on a network drive, and a boss alert
    // that wants to play must not wait for that one.
    let (dest_name, sound) =
        off_ui_thread(BOSS_SOUND.label, move || read_sound_to_import(Path::new(&source_path))).await?;
    BOSS_SOUND
        .in_turn(move |_| {
            let dir = ensure_app_data_dir()?;
            remove_existing_boss_sound_files(&dir);
            atomic_write(&dir.join(&dest_name), sound)
                .map_err(|e| format!("Failed to copy boss alert sound: {}", e))?;
            Ok(dest_name)
        })
        .await
}

/// The name to store the sound under, and its bytes.
fn read_sound_to_import(source: &Path) -> Result<(String, Vec<u8>), String> {
    if !source.is_file() {
        return Err("Source file does not exist".to_string());
    }

    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .ok_or_else(|| "Source file has no extension".to_string())?;

    if !BOSS_SOUND_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported audio extension '.{}'. Supported: {}",
            ext,
            BOSS_SOUND_EXTENSIONS.join(", ")
        ));
    }

    let metadata =
        fs::metadata(source).map_err(|e| format!("Failed to read source file: {}", e))?;
    if metadata.len() > BOSS_SOUND_MAX_BYTES {
        return Err(format!(
            "File too large ({:.1} MB). Maximum is {} MB.",
            metadata.len() as f64 / (1024.0 * 1024.0),
            BOSS_SOUND_MAX_BYTES / (1024 * 1024)
        ));
    }

    let sound = fs::read(source).map_err(|e| format!("Failed to copy boss alert sound: {}", e))?;
    Ok((format!("boss_alert_sound.{}", ext), sound))
}

/// Remove any previously imported `boss_alert_sound.<ext>` files. Returns
/// silently if none are present.
#[tauri::command]
async fn clear_boss_alert_sound() -> Result<(), String> {
    BOSS_SOUND
        .in_turn(|_| {
            remove_existing_boss_sound_files(&ensure_app_data_dir()?);
            Ok(())
        })
        .await
}

/// Read the bytes of a previously imported boss alert sound by filename.
/// The front-end caches the resulting Blob URL so this is called at most
/// once per session per sound.
#[tauri::command]
async fn load_boss_alert_sound(name: String) -> Result<Vec<u8>, String> {
    // Reject path-traversal — the filename must be a leaf in the data dir.
    if name.contains('/') || name.contains('\\') || name.contains("..") || name.is_empty() {
        return Err("Invalid sound filename".to_string());
    }
    if !name.starts_with("boss_alert_sound.") {
        return Err("Unexpected sound filename".to_string());
    }
    BOSS_SOUND
        .in_turn(move |_| {
            let path = ensure_app_data_dir()?.join(&name);
            fs::read(&path).map_err(|e| format!("Failed to read boss alert sound: {}", e))
        })
        .await
}

fn remove_existing_boss_sound_files(dir: &Path) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with("boss_alert_sound.") {
                if let Err(e) = fs::remove_file(entry.path()) {
                    eprintln!("Failed to remove old boss sound {}: {}", name, e);
                }
            }
        }
    }
}

// ============== Notes (Codex Library) Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct NoteCategory {
    pub key: String,
    pub name: String,
    pub color: String,
    pub order: i32,
    pub created: i64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TodoItem {
    pub t: String,
    pub d: bool,
}

/// Distinguishes "key absent" from "key present and null" — see `Note::when`.
fn deserialize_double_option<'de, D, T>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    Option::deserialize(de).map(Some)
}

/// Notes schema v2: one flat shape carrying every payload field as optional,
/// mirroring the TS `NoteBase`. `type` is kept as data (it drives how the list
/// summarises a note) but no longer selects which fields are legal.
///
/// This was a tagged enum with exact per-variant fields until 2026-09-01. That
/// was lossy in the WRITE direction and silently so: `save_notes` deserializes
/// the payload into this type and re-serializes it, so a text note carrying a
/// checklist had its `items` dropped on every save — the UI kept them (the TS
/// store updates optimistically) right up until the next reload. Any future
/// payload field must be added here as well, or it will not survive a save.
#[derive(Serialize, Deserialize, Clone)]
pub struct Note {
    pub id: String,
    pub category_key: String,
    pub pinned: bool,
    pub title: String,
    pub tag: Option<String>,
    pub created: i64,
    pub updated: i64,
    #[serde(rename = "type")]
    pub note_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<TodoItem>>,
    /// Double Option on purpose: absent (`None`) means the note has no reminder
    /// section at all, `Some(None)` means the section exists with no time set.
    /// Collapsing the two would make a fresh reminder section vanish on reload.
    ///
    /// `deserialize_with` is required, not decoration: serde maps a JSON `null`
    /// straight to `None` on the OUTER Option, so without it an explicit null
    /// is indistinguishable from an absent key and the distinction above is
    /// lost. `deserialize_with` runs only when the key is present, so `default`
    /// still supplies `None` for an absent one.
    #[serde(
        default,
        deserialize_with = "deserialize_double_option",
        skip_serializing_if = "Option::is_none"
    )]
    pub when: Option<Option<i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fired: Option<bool>,
    /// "daily" or "weekly"; absent = the reminder rings once. Text, not an enum:
    /// a value from a newer version must not make the whole file unreadable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct NotesData {
    pub schema_version: u32,
    pub categories: Vec<NoteCategory>,
    pub notes: Vec<Note>,
    /// The text in the "Write a note..." box that was not entered yet, as typed.
    /// Absent in older files and while the box is empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<String>,
}

fn default_notes_data() -> NotesData {
    NotesData {
        schema_version: 2,
        categories: Vec::new(),
        notes: Vec::new(),
        draft: None,
    }
}

#[derive(Serialize)]
struct NotesWithRevision {
    data: NotesData,
    revision: u64,
}

#[derive(Serialize)]
struct SaveNotesResult {
    saved: bool,
    /// The revision of the file now.
    revision: u64,
    /// Only on a refusal: what the file holds, for the window to merge into.
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<NotesData>,
}

#[derive(Serialize, Clone)]
struct NotesChangedPayload {
    source: String,
    revision: u64,
}

/// Write `data` if it is based on the current `revision`, otherwise write
/// nothing and hand back what the file holds. Caller has the turn.
fn save_notes_if_current(
    path: &Path,
    data: &NotesData,
    base_revision: u64,
    revision: &mut u64,
) -> Result<SaveNotesResult, String> {
    if base_revision != *revision {
        // A plain read, not the recovering one: an unreadable file must be an
        // error here, never an empty set the window would merge as "all deleted".
        let current = if path.exists() {
            let content = fs::read_to_string(path).map_err(|e| format!("Failed to read notes: {}", e))?;
            serde_json::from_str(&content).map_err(|e| format!("Failed to parse notes: {}", e))?
        } else {
            default_notes_data()
        };
        return Ok(SaveNotesResult {
            saved: false,
            revision: *revision,
            data: Some(current),
        });
    }

    let content = serde_json::to_string_pretty(data)
        .map_err(|e| format!("Failed to serialize notes: {}", e))?;
    atomic_write(path, content).map_err(|e| format!("Failed to write notes: {}", e))?;
    *revision += 1;
    Ok(SaveNotesResult {
        saved: true,
        revision: *revision,
        data: None,
    })
}

#[tauri::command]
async fn load_notes() -> Result<NotesWithRevision, String> {
    NOTES
        .in_turn(|revision| {
            Ok(NotesWithRevision {
                data: NOTES.read(&ensure_app_data_dir()?, default_notes_data)?,
                revision: *revision,
            })
        })
        .await
}

#[tauri::command]
async fn save_notes(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    data: NotesData,
    base_revision: u64,
) -> Result<SaveNotesResult, String> {
    let source = webview.label().to_string();
    NOTES
        .in_turn(move |revision| {
            let path = ensure_app_data_dir()?.join(NOTES.name);
            let result = save_notes_if_current(&path, &data, base_revision, revision)?;
            if result.saved {
                // Still inside the turn, so events leave in revision order.
                let _ = app.emit("notes-changed", NotesChangedPayload { source, revision: result.revision });
            }
            Ok(result)
        })
        .await
}

// ============== Clear All Data Command ==============

/// Every save file "Clear All Data" deletes, EXCEPT the notes (see `files_to_clear`).
/// Settings (the imported boss sound is one) and loot data are not here: they
/// are kept. KEEP IN SYNC with `CLEAR_PARTS` in `services/clear-data.ts` (its
/// test compares the two lists) and the confirm text in
/// `settings_data_clear_confirm`.
const CLEAR_ALL_DATA_FILES: &[&str] = &[
    "inventory.csv",
    "crafting_log.json",
    "fishing_sessions.json",
    "gathering_sessions.json",
    "grinding_log.json",
    "hunting_log.json",
    "planner.json",
    "craft_queue.json",
    "treasure_progress.json",
    "barter_inventory.json",
    "barter_log.json",
    "barter_log.legacy.json",
    "barter_route_current.json",
    "barter_route_log.json",
    "barter_map_layout.json",
    "ship_progress.json",
    "sailor_roster.json",
    "weekly_tasks.json",
    "announcements_cache.json",
    "market_prices.json",
];

/// How long "Clear All Data" waits for a disk that does not answer. The frontend
/// starts no save meanwhile, so waiting on would leave every other file unsaved.
const CLEAR_LIMIT: Duration = Duration::from_secs(10);

/// What a clear deletes: the notes only when the user ticked "Also delete my notes".
fn files_to_clear(include_notes: bool) -> Vec<(&'static str, &'static DataFile)> {
    let notes: &[&str] = if include_notes { &[NOTES.name] } else { &[] };
    CLEAR_ALL_DATA_FILES
        .iter()
        .chain(notes)
        .filter_map(|name| Some((*name, data_file(name)?)))
        .collect()
}

/// Delete the files, trying every one even after a failure. Returns the names of
/// the files that are still there.
///
/// Each file is deleted in its own turn, none while another turn is held, so a
/// clear can wait for nobody who waits for it. A file that does not answer within
/// `limit` counts as still there. If it had not started by then it never goes; a
/// delete that hangs half-way may still happen later, in its turn, so no save of
/// the file is lost to it.
async fn clear_data(dir: &Path, files: Vec<(&'static str, &'static DataFile)>, limit: Duration) -> Vec<String> {
    let deletes: Vec<_> = files
        .into_iter()
        .map(|(name, file)| {
            // Whoever takes it first decides: the delete that starts, or the clear that gives up.
            let decided = Arc::new(AtomicBool::new(false));
            let delete = file.delete(dir.join(name), decided.clone());
            (name, decided, tauri::async_runtime::spawn(delete))
        })
        .collect();
    let deadline = tokio::time::Instant::now() + limit;
    let mut kept = Vec::new();
    for (name, decided, delete) in deletes {
        let gone = match tokio::time::timeout_at(deadline, delete).await {
            Ok(result) => result.unwrap_or(false),
            Err(_) => {
                let started = decided.swap(true, Ordering::SeqCst);
                eprintln!("Gave up deleting {} (started: {})", name, started);
                false
            }
        };
        if !gone {
            kept.push(name.to_string());
        }
    }
    kept
}

/// Returns the files that could not be deleted (empty: all done).
#[tauri::command]
async fn clear_all_data(include_notes: Option<bool>, app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let _clearing = app.state::<picture::service::Pictures>().clearing();
    let files = files_to_clear(include_notes.unwrap_or(true));
    Ok(clear_data(&get_app_data_dir(), files, CLEAR_LIMIT).await)
}

// ============== Backup of the data folder ==============

/// What a finished backup reports to the UI.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct BackupResult {
    pub path: String,
    pub files: usize,
    pub bytes: u64,
}

/// Every file under `root` as (relative path with '/', size). Stray temp files
/// left by `atomic_write` (`.<name>.<pid>-<n>.tmp`) are skipped: they are
/// half-written scratch, not data. Everything else is data, including the
/// `*.corrupt-*` files set aside by recovery.
fn list_backup_files(root: &Path) -> std::io::Result<Vec<(String, u64)>> {
    fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, u64)>) -> std::io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let meta = entry.metadata()?;
            if meta.is_dir() {
                walk(root, &path, out)?;
            } else if !(name.starts_with('.') && name.ends_with(".tmp")) {
                let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
                out.push((rel, meta.len()));
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(root, root, &mut out)?;
    out.sort();
    Ok(out)
}

/// Copy the whole `src` data folder into a NEW folder
/// `BDO-Companion-backup-<stamp>` (suffix `-2`, `-3`, ... when the name is taken)
/// inside `dest_parent`. Never writes into an existing folder. Refuses a
/// destination inside `src` (the copy would recurse and Clear would delete it).
/// Verifies afterwards that every listed file is in the copy with exactly the byte
/// count `fs::copy` reported for it (not the listed or live source size, which a
/// save during the copy changes); any failure names the file and says the backup is
/// incomplete (the partial folder is left in place, not deleted).
fn copy_data_folder(src: &Path, dest_parent: &Path, stamp: &str) -> Result<BackupResult, String> {
    copy_data_folder_with(src, dest_parent, stamp, &|from, to| fs::copy(from, to))
}

/// `copy_data_folder` with the per-file copy injected, so a test can change the
/// source mid-copy. Returns the bytes written, as `fs::copy` does.
fn copy_data_folder_with(
    src: &Path,
    dest_parent: &Path,
    stamp: &str,
    copy_file: &dyn Fn(&Path, &Path) -> std::io::Result<u64>,
) -> Result<BackupResult, String> {
    if stamp.is_empty() || stamp.len() > 24 || !stamp.chars().all(|c| c.is_ascii_digit() || c == '-') {
        return Err("Invalid backup name".to_string());
    }
    let src_real = fs::canonicalize(src).map_err(|e| format!("Data folder not found: {}", e))?;
    let parent_real = fs::canonicalize(dest_parent)
        .map_err(|e| format!("Backup folder not found: {}", e))?;
    if parent_real.starts_with(&src_real) {
        return Err("Choose a folder outside the app's data folder".to_string());
    }
    let base = format!("BDO-Companion-backup-{}", stamp);
    // Build the destination from the path the user picked, not the canonical one:
    // on Windows `canonicalize` returns a `\\?\` verbatim path the UI must not show.
    let mut dest = dest_parent.join(&base);
    let mut n = 2;
    loop {
        match fs::create_dir(&dest) {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                dest = dest_parent.join(format!("{}-{}", base, n));
                n += 1;
            }
            Err(e) => return Err(format!("Could not create the backup folder: {}", e)),
        }
    }
    let incomplete = |what: String| format!("Backup incomplete in {}: {}", dest.display(), what);

    let files = list_backup_files(&src_real).map_err(|e| incomplete(format!("could not read the data folder: {}", e)))?;
    // The size of each copy is the byte count the copy itself reported: a file saved
    // while it is copied changes size in the source, so the listed or live source
    // size would reject a good copy.
    let mut copied_sizes: Vec<(&String, u64)> = Vec::with_capacity(files.len());
    for (rel, _) in &files {
        let from = src_real.join(rel);
        let to = dest.join(rel);
        if let Some(dir) = to.parent() {
            fs::create_dir_all(dir).map_err(|e| incomplete(format!("{}: {}", rel, e)))?;
        }
        let n = copy_file(&from, &to).map_err(|e| incomplete(format!("{}: {}", rel, e)))?;
        copied_sizes.push((rel, n));
    }
    let copied = list_backup_files(&dest).map_err(|e| incomplete(format!("could not verify: {}", e)))?;
    for (rel, wrote) in &copied_sizes {
        match copied.iter().find(|(r, _)| r == *rel) {
            None => return Err(incomplete(format!("{} is missing from the copy", rel))),
            Some((_, got)) => {
                if got != wrote {
                    return Err(incomplete(format!("{} has the wrong size ({} bytes, expected {})", rel, got, wrote)));
                }
            }
        }
    }
    if copied.len() != files.len() {
        return Err(incomplete(format!("expected {} files, found {}", files.len(), copied.len())));
    }
    Ok(BackupResult {
        path: dest.to_string_lossy().to_string(),
        files: copied.len(),
        bytes: copied.iter().map(|(_, s)| *s).sum(),
    })
}

/// Copy the data folder into a new timestamped folder inside `dest_parent`
/// (chosen by the user). Runs off the UI thread. Takes no file's turn: a save that
/// replaces a file while it is copied works, and the copy then holds the old
/// content whole. With the turn, a backup drive that hangs would block the saves.
#[tauri::command]
async fn backup_app_data(dest_parent: String, stamp: String) -> Result<BackupResult, String> {
    off_ui_thread("backup", move || {
        copy_data_folder(&ensure_app_data_dir()?, Path::new(&dest_parent), &stamp)
    })
    .await
}

// ============== Marketplace Commands ==============

#[derive(Serialize, Deserialize, Clone)]
pub struct MarketPriceEntry {
    pub id: i64,
    pub price: i64,
}

fn market_endpoint(region: &str) -> Result<&'static str, String> {
    let url = match region.to_ascii_uppercase().as_str() {
        "NA" => "https://na-trade.naeu.playblackdesert.com/Trademarket/GetWorldMarketSearchList",
        "EU" => "https://eu-trade.naeu.playblackdesert.com/Trademarket/GetWorldMarketSearchList",
        // SEA docs list trade.sea.playblackdesert.com, but that host 301s to this one.
        // Use the destination directly since POST redirects drop the body on most clients.
        "SEA" => {
            "https://asia-trade.blackdesert.pearlabyss.com/Trademarket/GetWorldMarketSearchList"
        }
        "SA" => "https://trade.sa.playblackdesert.com/Trademarket/GetWorldMarketSearchList",
        "MENA" => "https://tr-trade.blackdesert.pearlabyss.com/Trademarket/GetWorldMarketSearchList",
        _ => return Err(format!("Unsupported market region: {region}")),
    };
    Ok(url)
}

/// Fetch marketplace prices from BDO Central Market API
#[tauri::command]
async fn fetch_market_prices(
    region: String,
    item_ids: String,
) -> Result<Vec<MarketPriceEntry>, String> {
    let url = market_endpoint(&region)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let body = serde_json::json!({ "searchResult": item_ids }).to_string();

    let response = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("User-Agent", "BlackDesert")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch market prices: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("HTTP error: {}", response.status()));
    }

    let resp_text = response
        .text()
        .await
        .map_err(|e| format!("Failed to read response: {}", e))?;

    parse_market_response(&resp_text)
}

/// A refused request or malformed response fails the whole batch so callers
/// can keep the cached prices. An explicit empty message is a valid result.
fn parse_market_response(resp_text: &str) -> Result<Vec<MarketPriceEntry>, String> {
    let resp_json: serde_json::Value = serde_json::from_str(resp_text)
        .map_err(|e| format!("Failed to parse response JSON: {}", e))?;
    let response = resp_json
        .as_object()
        .ok_or("Invalid market response: expected an object")?;

    let result_msg = response
        .get("resultMsg")
        .and_then(serde_json::Value::as_str)
        .ok_or("Invalid market response: resultMsg must be a string")?;

    if let Some(value) = response.get("resultCode") {
        let code = value
            .as_i64()
            .or_else(|| value.as_str()?.parse().ok())
            .ok_or("Invalid market response: resultCode must be an integer")?;
        if code != 0 {
            return Err(format!(
                "Market refused the request: resultCode {} {}",
                code, result_msg
            ));
        }
    }

    // Rows are "itemId-stock-basePrice-totalTrades". Only the ID and price are used.
    let mut entries = Vec::new();
    for (index, row) in result_msg.split_terminator('|').enumerate() {
        let mut fields = row.split('-');
        let id = fields.next().and_then(|field| field.parse::<i64>().ok());
        let price = fields.nth(1).and_then(|field| field.parse::<i64>().ok());
        match (id, price) {
            (Some(id), Some(price)) if id > 0 && price >= 0 => {
                entries.push(MarketPriceEntry { id, price });
            }
            _ => {
                return Err(format!("Invalid market response: invalid ID or price in row {}", index + 1));
            }
        }
    }

    Ok(entries)
}

// ============== Market Price Cache Commands ==============

/// Saved Central Market prices for one region. Keys are strings so the JSON
/// object keys round-trip. `fetchedAt` is the time of each category's last
/// complete refresh (ms since epoch).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RegionPrices {
    #[serde(default)]
    pub prices: std::collections::BTreeMap<String, i64>,
    #[serde(default, rename = "fetchedAt")]
    pub fetched_at: std::collections::BTreeMap<String, i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MarketPricesFile {
    pub version: u32,
    #[serde(default)]
    pub regions: std::collections::BTreeMap<String, RegionPrices>,
}

#[tauri::command]
async fn load_market_prices() -> Result<MarketPricesFile, String> {
    MARKET_PRICES.load(|| MarketPricesFile {
        version: 1,
        regions: std::collections::BTreeMap::new(),
    }).await
}

#[tauri::command]
async fn save_market_prices(data: MarketPricesFile) -> Result<(), String> {
    MARKET_PRICES.save(data).await
}

// ============== Greet Command (legacy) ==============

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

// ============== Loot OCR Commands ==============

#[tauri::command]
fn loot_capture_full_screen(
    monitor_id: Option<String>,
) -> Result<loot::CapturedFramePayload, String> {
    let id = monitor_id.unwrap_or_default();
    loot::capture_full_screen_payload(&id)
}

#[tauri::command]
fn loot_test_ocr(
    region: loot::Region,
    color_mask: bool,
    upscale_factor: Option<f32>,
) -> Result<Vec<loot::OcrEvent>, String> {
    let config = loot::PipelineConfig {
        color_mask,
        upscale_factor: upscale_factor.unwrap_or(3.0),
    };
    loot::test_ocr_once(&region, &config)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri command: user-tunable scanner knobs; refactoring to a struct would force every TS caller to repackage
fn loot_start_scan(
    state: tauri::State<'_, loot::ScannerState>,
    app: tauri::AppHandle,
    region: loot::Region,
    freq_hz: f32,
    min_confidence: f32,
    strict_mode: bool,
    color_mask: bool,
    upscale_factor: Option<f32>,
    temporal_frames: Option<u32>,
) -> Result<(), String> {
    // No panic-stop hotkey, no scanner (OCR carve-out safety bound).
    hotkeys::ensure_panic_stop(&app)?;
    let config = loot::PipelineConfig {
        color_mask,
        upscale_factor: upscale_factor.unwrap_or(3.0),
    };
    loot::start_scan(
        &state,
        app,
        region,
        freq_hz,
        min_confidence,
        strict_mode,
        config,
        temporal_frames.unwrap_or(1),
    )
}

#[tauri::command]
fn loot_stop_scan(state: tauri::State<'_, loot::ScannerState>) -> Result<(), String> {
    loot::stop_scan(&state);
    Ok(())
}

#[tauri::command]
async fn load_loot_settings() -> Result<serde_json::Value, String> {
    LOOT_SETTINGS.load(|| {
        serde_json::json!({
            "freqHz": 6,
            "minConfidence": 0.85,
            "region": null,
            "savedRegions": [],
            "strictMode": true,
            "colorMask": false,
            "upscaleFactor": 3,
            "temporalFrames": 1
        })
    }).await
}

#[tauri::command]
async fn save_loot_settings(settings: serde_json::Value) -> Result<(), String> {
    LOOT_SETTINGS.save(settings).await
}

#[tauri::command]
async fn load_loot_current() -> Result<serde_json::Value, String> {
    LOOT_CURRENT.load(|| serde_json::Value::Null).await
}

#[tauri::command]
async fn save_loot_current(session: serde_json::Value) -> Result<(), String> {
    LOOT_CURRENT.save(session).await
}

#[tauri::command]
async fn load_loot_log() -> Result<serde_json::Value, String> {
    LOOT_LOG.load(|| serde_json::json!([])).await
}

#[tauri::command]
async fn save_loot_log(logs: serde_json::Value) -> Result<(), String> {
    LOOT_LOG.save(logs).await
}

// ============== App Entry ==============

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be the first plugin. A second launch normally hands over to the
        // running copy (which brings its main window forward) and exits before
        // it opens any data file. A launch while the first copy is still
        // starting, or already exiting, can slip through, so this is not a
        // guarantee that two copies never write the same saves. The plugin only
        // talks to this app's own hidden message window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            use tauri::Manager;
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .manage(loot::ScannerState::new())
        .manage(hotkeys::HotkeyState::default())
        .manage(session_end::SaveGate::default())
        .manage(picture::service::Pictures::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<picture::service::Pictures>().clear();
            }
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_os::init())
        .plugin({
            use tauri::Manager;
            use tauri_plugin_global_shortcut::ShortcutState;
            let toggle_ct = hotkeys::toggle_click_through();
            // Loot OCR panic-stop: any time, anywhere, kills the scanner.
            let loot_panic = hotkeys::loot_panic_stop();
            // Scratchpad: shows/focuses our own pad, nothing else.
            let new_note = hotkeys::new_note();
            // No `with_shortcuts` here: the plugin would register them in its
            // own setup and a taken combination would abort the launch. They
            // are registered after startup (see `.setup` and hotkeys.rs).
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, scut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if scut == &toggle_ct {
                        let _ = app.emit("toggle-click-through", ());
                    } else if scut == &loot_panic {
                        // Stop the scanner immediately (no roundtrip through the
                        // frontend), then signal the UI to pause the session +
                        // surface a toast confirming the kill.
                        let state = app.state::<loot::ScannerState>();
                        loot::stop_scan(&state);
                        let _ = app.emit("loot-panic-stop", ());
                    } else if scut == &new_note {
                        hotkeys::summon_scratchpad(app);
                    }
                })
                .build()
        })
        // The real game map (map_protocol.rs). Each request is answered from the blocking
        // pool, never on the UI thread; the path allowlist decides what may be read.
        .register_asynchronous_uri_scheme_protocol(map_protocol::SCHEME, {
            let map_dir = get_map_dir();
            move |_ctx, request, responder| {
                let map_dir = map_dir.clone();
                let method = request.method().clone();
                let path = request.uri().path().to_string();
                tauri::async_runtime::spawn_blocking(move || {
                    responder.respond(map_protocol::respond(&map_dir, &method, &path));
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            get_text_scale_factor,
            load_inventory,
            save_inventory,
            load_settings_synced,
            update_settings,
            hotkeys::hotkey_status,
            get_data_path,
            load_crafting_log,
            save_crafting_log,
            load_fishing_sessions,
            save_fishing_sessions,
            load_gathering_sessions,
            save_gathering_sessions,
            load_grinding_log,
            save_grinding_log,
            load_planner,
            save_planner,
            load_craft_queue,
            save_craft_queue,
            load_treasure_progress,
            save_treasure_progress,
            update_check::latest_release_version,
            fetch_market_prices,
            load_market_prices,
            save_market_prices,
            load_hunting_log,
            save_hunting_log,
            load_barter_inventory,
            save_barter_inventory,
            load_barter_log,
            save_barter_log,
            load_barter_route_current,
            save_barter_route_current,
            load_barter_route_log,
            save_barter_route_log,
            load_barter_map_layout,
            save_barter_map_layout,
            migrate_legacy_barter_log,
            load_ship_progress,
            save_ship_progress,
            load_sailor_roster,
            save_sailor_roster,
            load_weekly_tasks,
            save_weekly_tasks,
            clear_all_data,
            backup_app_data,
            take_recovered_files,
            take_all_recovered_files,
            set_boss_alert_sound,
            clear_boss_alert_sound,
            load_boss_alert_sound,
            load_notes,
            save_notes,
            loot_capture_full_screen,
            loot_test_ocr,
            loot_start_scan,
            loot_stop_scan,
            load_loot_settings,
            save_loot_settings,
            load_loot_current,
            save_loot_current,
            load_loot_log,
            save_loot_log,
            diagnostic::diagnostic_log,
            diagnostic::diagnostic_log_read,
            session_end::session_end_listening,
            session_end::session_end_saved,
            picture::service::prepare_picture,
            picture::service::dispose_picture,
            picture::service::save_picture,
            picture::service::prepare_test_picture,
            picture::service::delivery::select_picture_channel,
            picture::service::delivery::revoke_picture_consent,
            picture::service::delivery::send_picture,
            discord::commands::list_picture_channels,
            discord::commands::add_picture_channel,
            discord::commands::connect_picture_channel,
            discord::commands::rename_picture_channel,
            discord::commands::replace_picture_channel,
            discord::commands::remove_picture_channel,
            discord::commands::discord_status,
            discord::commands::discord_connect,
            discord::commands::cancel_discord_connect,
            discord::commands::discord_save_webhook,
            discord::commands::discord_update_choices,
            discord::commands::discord_disconnect,
            discord::commands::discord_test,
            discord::commands::discord_enqueue,
            discord::commands::discord_reset_boss,
        ])
        .setup(|app| {
            app.manage(discord::commands::Runtime::new(
                app.config().identifier.clone(),
            ));
            // Initialize the diagnostic logger as early as possible — anything
            // that wants to log during boot just calls diagnostic::log().
            diagnostic::init(get_app_data_dir());
            // Global hotkeys go in after startup, off the setup path: a taken
            // combination is logged and reported, never a failed launch.
            let handle = app.handle().clone();
            std::thread::spawn(move || hotkeys::register_all(&handle));
            // A Windows shutdown or sign-out sends no close request.
            session_end::watch(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod text_scale_tests {
    use super::text_scale_from_percent;

    #[test]
    fn absent_or_out_of_range_is_one() {
        assert_eq!(text_scale_from_percent(None), 1.0);
        assert_eq!(text_scale_from_percent(Some(0)), 1.0);
        assert_eq!(text_scale_from_percent(Some(900)), 1.0);
    }

    #[test]
    fn percent_becomes_factor() {
        assert_eq!(text_scale_from_percent(Some(100)), 1.0);
        assert!((text_scale_from_percent(Some(127)) - 1.27).abs() < 1e-9);
        assert_eq!(text_scale_from_percent(Some(225)), 2.25);
    }
}

#[cfg(test)]
mod notes_schema_tests {
    use super::*;

    /// A v1 file must survive load→save byte-for-byte in the fields that
    /// matter. This is the regression that motivated schema v2: the old tagged
    /// enum dropped any field its variant didn't declare, silently, on WRITE.
    #[test]
    fn v1_notes_round_trip_unchanged() {
        let v1 = r#"{"schema_version":1,"categories":[],"notes":[
            {"type":"text","id":"a","category_key":"c1","pinned":false,"title":"T","tag":null,"created":1,"updated":2,"body":"B"},
            {"type":"todo","id":"b","category_key":"c1","pinned":true,"title":"L","tag":"x","created":3,"updated":4,"items":[{"t":"one","d":false}]},
            {"type":"reminder","id":"c","category_key":"c1","pinned":false,"title":"R","tag":null,"created":5,"updated":6,"when":900,"body":"","fired":false}
        ]}"#;
        let data: NotesData = serde_json::from_str(v1).expect("v1 parses");
        let out = serde_json::to_value(&data).unwrap();
        let notes = out["notes"].as_array().unwrap();

        assert_eq!(notes[0]["body"], "B");
        assert!(notes[0].get("items").is_none(), "text note must not gain items");
        assert!(notes[0].get("when").is_none(), "text note must not gain when");
        assert_eq!(notes[1]["items"][0]["t"], "one");
        assert!(notes[1].get("body").is_none(), "todo note must not gain a body");
        assert_eq!(notes[2]["when"], 900);
        assert_eq!(notes[2]["fired"], false);
    }

    /// The v2 case the enum could not represent: one note carrying prose AND a
    /// checklist AND a time at once.
    #[test]
    fn v2_mixed_payload_survives_a_save() {
        let v2 = r#"{"schema_version":2,"categories":[],"notes":[
            {"type":"text","id":"a","category_key":"c1","pinned":false,"title":"T","tag":null,"created":1,"updated":2,
             "body":"prose","items":[{"t":"step","d":true}],"when":1234,"fired":false,"repeat":"daily"},
            {"type":"text","id":"b","category_key":"c1","pinned":false,"title":"","tag":null,"created":1,"updated":1,"when":5}
        ]}"#;
        let data: NotesData = serde_json::from_str(v2).expect("v2 parses");
        let out = serde_json::to_value(&data).unwrap();
        let n = &out["notes"][0];
        assert_eq!(n["repeat"], "daily");
        assert!(out["notes"][1].get("repeat").is_none(), "absent is not written");
        assert_eq!(n["body"], "prose");
        assert_eq!(n["items"][0]["t"], "step");
        assert_eq!(n["items"][0]["d"], true);
        assert_eq!(n["when"], 1234);
        assert_eq!(n["type"], "text", "type is data, not a shape selector");
    }

    /// Absent `when` and null `when` mean different things — no section versus
    /// a section with no time set — so they must not collapse into each other.
    #[test]
    fn absent_and_null_when_stay_distinct() {
        let json = r#"{"schema_version":2,"categories":[],"notes":[
            {"type":"text","id":"a","category_key":"c","pinned":false,"title":"","tag":null,"created":1,"updated":1,"body":""},
            {"type":"text","id":"b","category_key":"c","pinned":false,"title":"","tag":null,"created":1,"updated":1,"body":"","when":null}
        ]}"#;
        let data: NotesData = serde_json::from_str(json).expect("parses");
        assert!(data.notes[0].when.is_none(), "absent stays absent");
        assert_eq!(data.notes[1].when, Some(None), "explicit null is a set section");

        let out = serde_json::to_value(&data).unwrap();
        assert!(out["notes"][0].get("when").is_none(), "absent is not written");
        assert!(out["notes"][1]["when"].is_null(), "null is written back as null");
    }

    /// The text in the "Write a note..." box that was not entered yet. A field
    /// this struct does not declare would be gone with the next save.
    #[test]
    fn the_draft_survives_a_save_exactly_as_typed() {
        let text = "/remind 19:30 Kzarka \n  \"x\" \\n \u{1F41F}";
        let json = serde_json::json!({ "schema_version": 2, "categories": [], "notes": [], "draft": text });
        let data: NotesData = serde_json::from_value(json).expect("parses");
        let out = serde_json::to_string_pretty(&data).unwrap();
        let back: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(back["draft"], text);
    }

    #[test]
    fn a_file_without_a_draft_loads_and_gains_none() {
        for json in [
            r#"{"schema_version":2,"categories":[],"notes":[]}"#,
            r#"{"schema_version":2,"categories":[],"notes":[],"draft":null}"#,
        ] {
            let data: NotesData = serde_json::from_str(json).expect("parses");
            assert!(serde_json::to_value(&data).unwrap().get("draft").is_none());
        }
        assert!(serde_json::to_value(default_notes_data()).unwrap().get("draft").is_none());
    }
}

#[cfg(test)]
mod notes_revision_tests {
    use super::*;

    fn temp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bdo-notes-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join("notes.json")
    }

    fn data(json: &str) -> NotesData {
        serde_json::from_str(json).expect("valid notes json")
    }

    fn one(body: &str) -> NotesData {
        data(&format!(
            r#"{{"schema_version":2,"categories":[],"notes":[{{"type":"text","id":"a","category_key":"c","pinned":false,"title":"","tag":null,"created":1,"updated":1,"body":"{}"}}]}}"#,
            body
        ))
    }

    #[test]
    fn a_current_save_writes_and_counts() {
        let path = temp_path("current");
        let mut rev = 4;
        let r = save_notes_if_current(&path, &one("x"), 4, &mut rev).unwrap();
        assert!(r.saved && r.data.is_none());
        assert_eq!((r.revision, rev), (5, 5));
        assert!(fs::read_to_string(&path).unwrap().contains("\"x\""));
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_stale_save_writes_nothing_and_returns_the_file() {
        let path = temp_path("stale");
        let mut rev = 0;
        save_notes_if_current(&path, &one("newer"), 0, &mut rev).unwrap();
        let before = fs::read(&path).unwrap();
        let r = save_notes_if_current(&path, &one("older"), 0, &mut rev).unwrap();
        assert!(!r.saved);
        assert_eq!((r.revision, rev), (1, 1));
        assert_eq!(r.data.unwrap().notes[0].body.as_deref(), Some("newer"));
        assert_eq!(fs::read(&path).unwrap(), before, "file untouched");
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_stale_save_over_a_missing_file_returns_an_empty_set() {
        let path = temp_path("missing");
        let mut rev = 7;
        let r = save_notes_if_current(&path, &one("x"), 6, &mut rev).unwrap();
        assert!(!r.saved && r.data.unwrap().notes.is_empty());
        assert!(!path.exists());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_stale_save_over_an_unreadable_file_is_an_error_and_leaves_it() {
        let path = temp_path("broken");
        fs::write(&path, "{not json").unwrap();
        let mut rev = 1;
        assert!(save_notes_if_current(&path, &one("x"), 0, &mut rev).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{not json");
        assert_eq!(rev, 1);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_save_from_before_a_clear_is_refused() {
        let path = temp_path("clear");
        let dir = path.parent().unwrap();
        let notes: &'static DataFile = Box::leak(Box::new(DataFile::new("notes.json", "notes")));
        let save = |base_revision: u64| {
            let path = path.clone();
            tauri::async_runtime::block_on(
                notes.in_turn(move |rev| save_notes_if_current(&path, &one("old"), base_revision, rev)),
            )
            .unwrap()
        };
        assert_eq!(save(0).revision, 1);
        let kept = tauri::async_runtime::block_on(clear_data(dir, vec![("notes.json", notes)], CLEAR_LIMIT));
        assert!(kept.is_empty() && !path.exists());
        let r = save(1);
        assert!(!r.saved && r.revision == 2 && r.data.unwrap().notes.is_empty());
        assert!(!path.exists(), "the old notes are not back");
        let _ = fs::remove_dir_all(dir);
    }

    /// The shape the TypeScript store reads (stores/notes.ts).
    #[test]
    fn the_answers_keep_when_absent_and_null_apart() {
        let d = data(r#"{"schema_version":2,"categories":[],"notes":[
            {"type":"text","id":"a","category_key":"c","pinned":false,"title":"","tag":null,"created":1,"updated":1},
            {"type":"text","id":"b","category_key":"c","pinned":false,"title":"","tag":null,"created":1,"updated":1,"when":null}
        ]}"#);
        let loaded = serde_json::to_value(NotesWithRevision { data: d.clone(), revision: 3 }).unwrap();
        let refused = serde_json::to_value(SaveNotesResult { saved: false, revision: 3, data: Some(d) }).unwrap();
        for v in [loaded, refused] {
            assert_eq!(v["revision"], 3);
            assert!(v["data"]["notes"][0].get("when").is_none());
            assert!(v["data"]["notes"][1].get("when").unwrap().is_null());
        }
        let saved = serde_json::to_value(SaveNotesResult { saved: true, revision: 4, data: None }).unwrap();
        assert!(saved.get("data").is_none());
    }
}

#[cfg(test)]
mod settings_merge_tests {
    use super::*;

    fn settings_from(json: &str) -> AppSettings {
        serde_json::from_str(json).expect("valid settings json")
    }

    /// The point of the partial write: keys the patch does not name keep the
    /// value already on disk, whatever the writing window holds in memory.
    #[test]
    fn patch_changes_only_named_keys() {
        let current = settings_from(r#"{"font_size":"large","ui_scale":125,"note_editing_id":"n1"}"#);
        let patch = serde_json::json!({ "scratchpad_open": false });
        let (merged, applied) = merge_settings_patch(&current, &patch).unwrap();
        assert!(!merged.scratchpad_open);
        assert_eq!(merged.font_size, "large");
        assert_eq!(merged.ui_scale, 125);
        assert_eq!(merged.note_editing_id.as_deref(), Some("n1"));
        assert_eq!(applied.len(), 1);
        assert_eq!(applied["scratchpad_open"], serde_json::json!(false));
    }

    #[test]
    fn null_clears_an_optional_field_and_is_echoed() {
        let current = settings_from(r#"{"note_editing_id":"n1","note_win":{"x":1,"y":2,"w":3,"h":4}}"#);
        let patch = serde_json::json!({ "note_editing_id": null });
        let (merged, applied) = merge_settings_patch(&current, &patch).unwrap();
        assert!(merged.note_editing_id.is_none());
        assert!(merged.note_win.is_some());
        assert_eq!(applied["note_editing_id"], serde_json::Value::Null);
    }

    #[test]
    fn empty_settings_take_the_shared_defaults() {
        // Must match DEFAULT_SETTINGS in persistence.ts.
        let s = defaulted_app_settings();
        assert_eq!(s.transparency, 0.95);
        assert_eq!(s.window_state.height, 620);
        // market_region stays empty here; initSettings fills it from server_region ("NA").
        assert_eq!(s.server_region, "NA");
        assert_eq!(s.market_region, "");
    }

    #[test]
    fn saved_settings_values_load_unchanged() {
        let s: AppSettings = serde_json::from_str(
            r#"{"transparency":0.7,"market_region":"EU","window_state":{"width":600,"height":700,"x":null,"y":null,"view_mode":"full"}}"#,
        )
        .unwrap();
        assert_eq!(s.transparency, 0.7);
        assert_eq!(s.market_region, "EU");
        assert_eq!(s.window_state.height, 700);
    }

    #[test]
    fn wrong_type_is_rejected() {
        let current = defaulted_app_settings();
        let patch = serde_json::json!({ "ui_scale": "big" });
        assert!(merge_settings_patch(&current, &patch).is_err());
    }

    #[test]
    fn unknown_key_is_dropped_not_echoed() {
        let current = defaulted_app_settings();
        let patch = serde_json::json!({ "no_such_field": 1, "font_bold": true });
        let (merged, applied) = merge_settings_patch(&current, &patch).unwrap();
        assert!(merged.font_bold);
        assert!(!applied.contains_key("no_such_field"));
        assert_eq!(applied["font_bold"], serde_json::json!(true));
    }

    #[test]
    fn non_object_patch_is_rejected() {
        let current = defaulted_app_settings();
        assert!(merge_settings_patch(&current, &serde_json::json!([1, 2])).is_err());
    }

    /// TS writes `full_window_size`; the struct must declare it or the next
    /// save drops it (project_notes_schema lesson).
    #[test]
    fn full_window_size_round_trips() {
        let s = settings_from(r#"{"full_window_size":{"width":900,"height":1000}}"#);
        let out = serde_json::to_value(&s).unwrap();
        assert_eq!(out["full_window_size"], serde_json::json!({"width":900,"height":1000}));
        let absent = serde_json::to_value(defaulted_app_settings()).unwrap();
        assert!(absent.get("full_window_size").is_none());
        let (merged, _) = merge_settings_patch(
            &defaulted_app_settings(),
            &serde_json::json!({ "full_window_size": {"width": 700, "height": 800} }),
        )
        .unwrap();
        assert_eq!(merged.full_window_size.as_ref().map(|w| w.width), Some(700));
    }

    /// TS writes `my_workshops` as a whole map. Every key must survive a save:
    /// a house id the furniture data no longer has, and a W5 `kind:<type>` key
    /// written by a later build, are kept, never dropped by the struct.
    #[test]
    fn my_workshops_round_trips_every_key() {
        let s = settings_from(
            r#"{"my_workshops":{"serendia-heidel-5-3":5,"kind:costume":3,"gone-house-id":2}}"#,
        );
        assert_eq!(s.my_workshops.get("serendia-heidel-5-3"), Some(&5));
        assert_eq!(s.my_workshops.get("kind:costume"), Some(&3));
        assert_eq!(s.my_workshops.get("gone-house-id"), Some(&2));

        // An unrelated save keeps the map on disk as it was.
        let (merged, _) =
            merge_settings_patch(&s, &serde_json::json!({ "font_bold": true })).unwrap();
        let out = serde_json::to_value(&merged).unwrap();
        assert_eq!(
            out["my_workshops"],
            serde_json::json!({"serendia-heidel-5-3":5,"kind:costume":3,"gone-house-id":2})
        );

        // A patch of the map replaces it and is echoed whole.
        let (merged, applied) = merge_settings_patch(
            &merged,
            &serde_json::json!({ "my_workshops": {"kind:costume":3,"gone-house-id":2,"calpheon-florin-1-3":1} }),
        )
        .unwrap();
        assert_eq!(merged.my_workshops.len(), 3);
        assert!(merged.my_workshops.get("serendia-heidel-5-3").is_none());
        assert_eq!(
            applied["my_workshops"],
            serde_json::json!({"calpheon-florin-1-3":1,"gone-house-id":2,"kind:costume":3})
        );

        // Absent on disk = an empty map.
        assert!(defaulted_app_settings().my_workshops.is_empty());
    }

    /// TS writes `barter_ledger_px` (the Routes split). A file from before the
    /// field loads as None, a saved height survives an unrelated save, and null
    /// (double-click reset) clears it and is echoed.
    #[test]
    fn barter_ledger_px_round_trips() {
        let old = settings_from(r#"{"font_size":"large"}"#);
        assert!(old.barter_ledger_px.is_none());
        assert!(serde_json::to_value(&old).unwrap().get("barter_ledger_px").is_none());

        let (merged, applied) =
            merge_settings_patch(&old, &serde_json::json!({ "barter_ledger_px": 260 })).unwrap();
        assert_eq!(merged.barter_ledger_px, Some(260));
        assert_eq!(applied["barter_ledger_px"], serde_json::json!(260));

        let (kept, _) =
            merge_settings_patch(&merged, &serde_json::json!({ "font_bold": true })).unwrap();
        assert_eq!(serde_json::to_value(&kept).unwrap()["barter_ledger_px"], serde_json::json!(260));

        let (reset, applied) =
            merge_settings_patch(&kept, &serde_json::json!({ "barter_ledger_px": null })).unwrap();
        assert!(reset.barter_ledger_px.is_none());
        assert_eq!(applied["barter_ledger_px"], serde_json::Value::Null);
    }

    /// The update notice: on for a file from before the fields, and what it
    /// saves survives an unrelated save.
    #[test]
    fn update_check_fields_round_trip() {
        let old = settings_from(r#"{"font_size":"large"}"#);
        assert!(old.update_check);
        assert_eq!((old.update_checked_at, old.update_latest.as_str()), (0, ""));

        let patch = serde_json::json!({
            "update_check": false,
            "update_checked_at": 1_798_200_000_000_i64,
            "update_latest": "2.12.0",
            "update_dismissed": "2.12.0"
        });
        let (merged, applied) = merge_settings_patch(&old, &patch).unwrap();
        assert_eq!(applied, *patch.as_object().unwrap());
        let (kept, _) =
            merge_settings_patch(&merged, &serde_json::json!({ "font_bold": true })).unwrap();
        let kept = serde_json::to_value(&kept).unwrap();
        for (key, value) in patch.as_object().unwrap() {
            assert_eq!(&kept[key], value, "{key}");
        }
    }
}

/// Saves from several windows, and a disk that does not answer. The commands only
/// add the data folder and the event to what runs here.
#[cfg(test)]
mod settings_turn_tests {
    use super::*;
    use serde_json::{json, Value};
    use std::future::{poll_fn, Future};
    use std::sync::{mpsc, Arc, Mutex};
    use std::task::Poll;
    use std::time::Duration;
    use tauri::async_runtime::{block_on, spawn};

    const SOON: Duration = Duration::from_secs(10);

    /// What the windows heard: the revision, the keys, and the file at that moment.
    type Heard = Arc<Mutex<Vec<(u64, Value, Value)>>>;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bdo-settings-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn file(dir: &Path) -> Value {
        serde_json::from_str(&fs::read_to_string(dir.join("settings.json")).unwrap()).unwrap()
    }

    /// `update_settings` of one window, with a list in place of the event.
    async fn save(dir: PathBuf, patch: Value, heard: Heard) -> Result<u64, String> {
        SETTINGS.in_turn(move |revision| {
            save_settings_patch(&dir, &patch, revision, |revision, patch| {
                heard.lock().unwrap().push((revision, Value::Object(patch), file(&dir)));
            })
        })
        .await
    }

    #[test]
    fn theme_survives_reload_and_unrelated_window_patches() {
        let dir = temp_dir("theme");
        let mut revision = 0;
        fs::write(dir.join("settings.json"), r#"{"ui_scale":125}"#).unwrap();
        assert_eq!(read_settings_file(&dir).unwrap().theme, ThemePreference::Parchment);
        for (choice, expected) in [
            ("dark", ThemePreference::Dark),
            ("system", ThemePreference::System),
            ("parchment", ThemePreference::Parchment),
        ] {
            let patch = json!({ "theme": choice });
            save_settings_patch(&dir, &patch, &mut revision, |_, applied| {
                assert_eq!(Value::Object(applied), patch);
            }).unwrap();
            save_settings_patch(&dir, &json!({"font_bold": true}), &mut revision, |_, _| {}).unwrap();
            let loaded = read_settings_file(&dir).unwrap();
            assert_eq!(loaded.theme, expected);
            assert_eq!(loaded.ui_scale, 125);
            assert!(loaded.font_bold);
            assert_eq!(file(&dir)["theme"], choice);
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn invalid_theme_defaults_only_that_field_and_announces_canonical_value() {
        for bad in [Value::Null, json!("auto"), json!(42), json!(false), json!([]), json!({})] {
            let settings: AppSettings = serde_json::from_value(json!({
                "theme": bad, "font_bold": true
            })).unwrap();
            assert_eq!(settings.theme, ThemePreference::Parchment);
            assert!(settings.font_bold);
            let (merged, applied) = merge_settings_patch(&settings, &json!({"theme": bad})).unwrap();
            assert_eq!(applied["theme"], "parchment");
            assert!(merged.font_bold);
        }
    }

    /// Start `work` as the runtime does, up to the point where it has to wait.
    async fn start<F: Future + Unpin>(work: &mut F) {
        poll_fn(|cx| {
            let _ = std::pin::Pin::new(&mut *work).poll(cx);
            Poll::Ready(())
        })
        .await
    }

    /// A save whose disk does not answer until the returned sender is used or dropped.
    fn hang() -> (impl Future<Output = Result<(), String>>, mpsc::Sender<()>) {
        let (release, hung) = mpsc::channel::<()>();
        let save = SETTINGS.in_turn(move |_| {
            let _ = hung.recv();
            Ok(())
        });
        (save, release)
    }

    /// The UI thread must get control back at once, also when it asks for
    /// something that has to wait for the hung save.
    #[test]
    fn a_save_that_hangs_holds_no_thread_that_asks() {
        let dir = temp_dir("hang");
        let heard = Heard::default();
        let (saving, release) = hang();
        let (tell, returned) = mpsc::channel();
        let asking = std::thread::spawn({
            let dir = dir.clone();
            move || {
                block_on(async {
                    let mut first = Box::pin(saving);
                    start(&mut first).await;
                    let mut second = Box::pin(save(dir.clone(), json!({ "ui_scale": 125 }), heard));
                    start(&mut second).await;
                    let load_dir = dir.clone();
                    let mut load = Box::pin(SETTINGS.in_turn(move |_| read_settings_file(&load_dir)));
                    start(&mut load).await;
                    tell.send(dir.join("settings.json").exists()).unwrap();
                    first.await.unwrap();
                    second.await.unwrap();
                    load.await.unwrap().ui_scale
                })
            }
        });
        let written = returned.recv_timeout(SOON);
        drop(release);
        assert_eq!(written, Ok(false), "came back, and the second save waits for its turn");
        assert_eq!(asking.join().unwrap(), 125, "the load waited for the save before it");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn saves_land_in_the_order_they_were_made() {
        let dir = temp_dir("order");
        let heard = Heard::default();
        block_on(async {
            let (saving, release) = hang();
            let mut first = Box::pin(saving);
            start(&mut first).await;
            let mut waiting = Vec::new();
            for scale in 1..=20 {
                let mut next = Box::pin(save(dir.clone(), json!({ "ui_scale": scale }), heard.clone()));
                start(&mut next).await;
                waiting.push(spawn(next));
            }
            drop(release);
            first.await.unwrap();
            for w in waiting {
                w.await.unwrap().unwrap();
            }
        });
        let scales: Vec<u64> = heard.lock().unwrap().iter().map(|(_, p, _)| p["ui_scale"].as_u64().unwrap()).collect();
        assert_eq!(scales, (1..=20).collect::<Vec<u64>>());
        assert_eq!(file(&dir)["ui_scale"], 20);
        let _ = fs::remove_dir_all(dir);
    }

    /// Read, merge, write, count and event are one step: no window's change gets
    /// lost, and each event tells of a file that holds every change up to it and
    /// none of a later one.
    #[test]
    fn windows_saving_at_the_same_moment_all_keep_their_changes() {
        let dir = temp_dir("overlap");
        let heard = Heard::default();
        let keys = ["cooking_total_mastery", "alchemy_total_mastery", "boss_alert_minutes", "ui_scale"];
        block_on(async {
            let windows = keys.map(|key| {
                let (dir, heard) = (dir.clone(), heard.clone());
                spawn(async move {
                    let mut last = 0;
                    for n in 1..=15 {
                        let revision = save(dir.clone(), json!({ key: n }), heard.clone()).await.unwrap();
                        assert!(revision > last);
                        last = revision;
                    }
                })
            });
            for w in windows {
                w.await.unwrap();
            }
        });
        let heard = heard.lock().unwrap();
        assert_eq!(heard.len(), 60);
        let mut known = serde_json::to_value(defaulted_app_settings()).unwrap();
        let mut last = 0;
        for (revision, patch, on_disk) in heard.iter() {
            assert!(*revision > last, "events leave in the order of the writes");
            last = *revision;
            for (key, value) in patch.as_object().unwrap() {
                known[key] = value.clone();
            }
            for key in keys {
                assert_eq!(on_disk[key], known[key], "{} at revision {}", key, revision);
            }
        }
        for key in keys {
            assert_eq!(file(&dir)[key], 15);
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_refused_or_crashed_save_changes_nothing_and_lets_the_next_one_in() {
        let dir = temp_dir("refused");
        let heard = Heard::default();
        block_on(async {
            save(dir.clone(), json!({ "ui_scale": 110 }), heard.clone()).await.unwrap();
            let refused = save(dir.clone(), json!({ "ui_scale": "big" }), heard.clone()).await;
            // The frontend knows a refusal by this text (settings-sync.ts).
            assert!(refused.unwrap_err().starts_with("Invalid settings patch"));
            let crashed = SETTINGS.in_turn::<()>(|_| panic!("a test crash")).await;
            assert!(crashed.is_err());
            assert_eq!(heard.lock().unwrap().len(), 1);
            assert_eq!(file(&dir)["ui_scale"], 110);
            save(dir.clone(), json!({ "ui_scale": 120 }), heard.clone()).await.unwrap();
        });
        assert_eq!(file(&dir)["ui_scale"], 120);
        let _ = fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod atomic_write_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let nonce = TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("bdo-atomic-{}-{}-{}", tag, std::process::id(), nonce));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn clear(dir: &Path, include_notes: bool) -> Vec<String> {
        tauri::async_runtime::block_on(clear_data(dir, files_to_clear(include_notes), CLEAR_LIMIT))
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn creates_a_new_file_and_leaves_no_temp() {
        let dir = temp_dir("new");
        let path = dir.join("notes.json");
        atomic_write(&path, "{\"a\":1}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"a\":1}");
        assert_eq!(entries(&dir), vec!["notes.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replaces_existing_content_completely() {
        let dir = temp_dir("replace");
        let path = dir.join("planner.json");
        atomic_write(&path, "a much longer first version of the file").unwrap();
        atomic_write(&path, "short").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "short");
        assert_eq!(entries(&dir), vec!["planner.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_write_keeps_the_old_file_and_cleans_up() {
        let dir = temp_dir("fail");
        // The target is a directory: the rename must fail.
        let path = dir.join("target");
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("keep.txt"), "x").unwrap();
        assert!(atomic_write(&path, "data").is_err());
        assert!(path.join("keep.txt").exists());
        assert_eq!(entries(&dir), vec!["target".to_string()], "no stray temp file");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_directory_is_an_error_not_a_panic() {
        let dir = temp_dir("missing");
        let path = dir.join("nope").join("x.json");
        assert!(atomic_write(&path, "x").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recovery_moves_a_corrupt_file_aside_and_reports_it() {
        let _alone = notice_alone();
        let dir = temp_dir("recover");
        let path = dir.join("notes.json");
        fs::write(&path, "{ not json").unwrap();
        let label = "atomic-test-recover";
        let loaded: Result<NotesData, String> = load_json_with_recovery(&path, label, default_notes_data);
        assert!(loaded.unwrap().notes.is_empty());
        assert!(!path.exists());
        let names = entries(&dir);
        assert_eq!(names.len(), 1);
        assert!(names[0].starts_with("notes.json.corrupt-"));
        let taken = drain_recovered(label);
        assert_eq!(taken.len(), 1);
        assert!(taken[0].backup.contains("notes.json.corrupt-"));
        assert!(drain_recovered(label).is_empty(), "drained once");
        let _ = fs::remove_dir_all(&dir);
    }

    /// The startup notice is one list for the whole process and a drain empties it: the tests that
    /// read it take turns.
    fn notice_alone() -> std::sync::MutexGuard<'static, ()> {
        static TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());
        TURN.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The damaged copy of `name` in `dir`, which must also be in the startup notice.
    fn the_copy(dir: &Path, name: &str) -> PathBuf {
        let mut copies: Vec<String> = entries(dir).into_iter().filter(|f| f.starts_with(&format!("{}.corrupt-", name))).collect();
        assert_eq!(copies.len(), 1, "{:?}", copies);
        let copy = dir.join(copies.remove(0));
        let told = RECOVERED_FILES.lock().unwrap();
        assert!(told.iter().any(|(_, b)| *b == copy.display().to_string()), "{} is not reported", name);
        copy
    }

    #[test]
    fn invalid_utf8_json_is_set_aside_and_reported() {
        let _alone = notice_alone();
        let dir = temp_dir("invalid-utf8-json");
        let bytes = b"{\"unknown\":\"\xff\"}";
        for name in ["settings.json", "planner.json", "barter_log.json"] {
            fs::write(dir.join(name), bytes).unwrap();
        }
        assert!(read_settings_file(&dir).is_ok());
        assert!(read_planner(&dir).unwrap().plans.is_empty());
        assert!(set_legacy_barter_log_aside(&dir).unwrap().is_none());
        for name in ["settings.json", "planner.json", "barter_log.json"] {
            assert!(!dir.join(name).exists());
            assert_eq!(fs::read(the_copy(&dir, name)).unwrap(), bytes);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inventory_repairs_invalid_utf8_and_capitalization_clashes() {
        let _alone = notice_alone();
        let dir = temp_dir("inventory-invalid-utf8");
        let original = b"\xff\nBeer,5\n\xff,3\nbeer,7\n";
        fs::write(dir.join("inventory.csv"), original).unwrap();
        for _ in 0..2 {
            let items = read_inventory(&dir).unwrap();
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].item_id, "Beer");
            assert_eq!(items[0].quantity, 12);
        }
        let copy = the_copy(&dir, "inventory.csv");
        assert_eq!(fs::read(&copy).unwrap(), original);
        let told = RECOVERED_FILES.lock().unwrap();
        for label in [INVENTORY.label, "inventory case clashes"] {
            assert!(told.iter().any(|(l, b)| l == label && b == &copy.display().to_string()));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_planner_settings_or_queue_is_set_aside_and_reported() {
        let _alone = notice_alone();
        let dir = temp_dir("set-aside");
        for name in ["planner.json", "settings.json", "craft_queue.json", "barter_log.json"] {
            fs::write(dir.join(name), "{ damaged").unwrap();
        }
        assert!(read_planner(&dir).unwrap().plans.is_empty());
        assert_eq!(read_settings_file(&dir).unwrap().locale, "", "the system's language is used");
        assert!(CRAFT_QUEUE.read(&dir, || 0).is_ok());
        assert!(set_legacy_barter_log_aside(&dir).unwrap().is_none());
        for name in ["planner.json", "settings.json", "craft_queue.json", "barter_log.json"] {
            assert!(!dir.join(name).exists());
            assert_eq!(fs::read_to_string(the_copy(&dir, name)).unwrap(), "{ damaged");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_damaged_files_in_one_second_keep_both_copies() {
        let dir = temp_dir("twice");
        let path = dir.join("planner.json");
        for text in ["first", "second"] {
            fs::write(&path, text).unwrap();
            read_planner(&dir).unwrap();
        }
        let mut kept: Vec<String> = entries(&dir).iter().map(|f| fs::read_to_string(dir.join(f)).unwrap()).collect();
        kept.sort();
        assert_eq!(kept, ["first", "second"]);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A file that is damaged and cannot be moved: the load fails (the stores then block their
    /// saves) and a settings save is refused, so nothing is written over it.
    #[cfg(windows)]
    #[test]
    fn a_damaged_file_that_cannot_be_moved_is_not_overwritten() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp_dir("locked");
        for name in ["planner.json", "settings.json"] {
            fs::write(dir.join(name), "{ damaged").unwrap();
        }
        {
            // Readable for others, but not to be renamed (no delete sharing).
            let hold = |name: &str| fs::OpenOptions::new().read(true).share_mode(0x1 | 0x2).open(dir.join(name)).unwrap();
            let _held = (hold("planner.json"), hold("settings.json"));
            assert!(read_planner(&dir).is_err());
            assert!(read_settings_file(&dir).is_err());
            assert!(save_settings_patch(&dir, &serde_json::json!({ "locale": "es" }), &mut 0, |_, _| {}).is_err());
        }
        assert_eq!(entries(&dir), ["planner.json", "settings.json"]);
        for name in ["planner.json", "settings.json"] {
            assert_eq!(fs::read_to_string(dir.join(name)).unwrap(), "{ damaged");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_inventory_row_with_an_unreadable_amount_is_kept_aside_and_reported() {
        let _alone = notice_alone();
        let dir = temp_dir("inventory-rows");
        let path = dir.join("inventory.csv");
        let original = "ItemId,Quantity\nbeer,5\nsugar,abc\nsalt, 7 \nflour,0\n";
        fs::write(&path, original).unwrap();
        let read = |dir: &Path| -> Vec<(String, i32)> {
            read_inventory(dir).unwrap().into_iter().map(|i| (i.item_id, i.quantity)).collect()
        };
        let good = vec![("beer".to_string(), 5), ("salt".to_string(), 7)];
        assert_eq!(read(&dir), good);
        assert_eq!(fs::read_to_string(the_copy(&dir, "inventory.csv")).unwrap(), original);
        // The next start reads the good rows and keeps no second copy.
        assert_eq!(read(&dir), good);
        the_copy(&dir, "inventory.csv");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inventory_rows_without_stock_are_not_damage() {
        let dir = temp_dir("inventory-zero");
        fs::write(dir.join("inventory.csv"), "ItemId,Quantity\nflour,0\nrice,-2\n,\nbeer,5\n").unwrap();
        assert_eq!(read_inventory(&dir).unwrap().len(), 1);
        assert_eq!(entries(&dir), ["inventory.csv"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn draining_all_leaves_the_notes_entry() {
        let _alone = notice_alone();
        // Other tests may add entries meanwhile: use unique labels and only
        // assert on those.
        note_recovered("atomic-test-all-a", Path::new("a.json.corrupt-1"));
        note_recovered("notes", Path::new("notes.json.corrupt-1"));
        let taken = drain_all_recovered_except_notes();
        assert!(taken.iter().any(|f| f.label == "atomic-test-all-a"));
        assert!(taken.iter().all(|f| f.label != "notes"));
        let notes = drain_recovered("notes");
        assert!(notes.iter().any(|f| f.backup.contains("notes.json.corrupt-1")));
        assert!(drain_all_recovered_except_notes()
            .iter()
            .all(|f| f.label != "atomic-test-all-a"));
    }

    #[test]
    fn a_clean_file_is_not_reported_as_recovered() {
        let dir = temp_dir("clean");
        let path = dir.join("notes.json");
        atomic_write(&path, r#"{"schema_version":2,"categories":[],"notes":[]}"#).unwrap();
        let label = "atomic-test-clean";
        let _: NotesData = load_json_with_recovery(&path, label, default_notes_data).unwrap();
        assert!(drain_recovered(label).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_data_files_honours_include_notes() {
        let dir = temp_dir("clear");
        for f in CLEAR_ALL_DATA_FILES.iter().chain([NOTES.name].iter()) {
            fs::write(dir.join(f), "x").unwrap();
        }
        fs::write(dir.join("settings.json"), "x").unwrap();
        assert!(clear(&dir, false).is_empty());
        assert_eq!(entries(&dir), vec!["notes.json".to_string(), "settings.json".to_string()]);
        assert!(clear(&dir, true).is_empty());
        assert_eq!(entries(&dir), vec!["settings.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn every_file_a_clear_deletes_has_a_turn() {
        assert_eq!(files_to_clear(false).len(), CLEAR_ALL_DATA_FILES.len());
        assert_eq!(files_to_clear(true).len(), CLEAR_ALL_DATA_FILES.len() + 1);
    }

    /// A directory with the file's name: `remove_file` fails on it.
    fn undeletable(dir: &Path, file: &str) {
        fs::create_dir_all(dir.join(file)).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_deleted_is_reported_and_does_not_stop_the_others() {
        let dir = temp_dir("clear-partial");
        for f in CLEAR_ALL_DATA_FILES.iter().chain([NOTES.name].iter()) {
            if *f == "inventory.csv" || *f == "planner.json" {
                undeletable(&dir, f);
            } else {
                fs::write(dir.join(f), "x").unwrap();
            }
        }
        let kept = clear(&dir, true);
        assert_eq!(kept, vec!["inventory.csv".to_string(), "planner.json".to_string()]);
        assert_eq!(entries(&dir), kept, "everything else is gone");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn notes_that_cannot_be_deleted_are_not_counted_as_a_write() {
        let dir = temp_dir("clear-notes-kept");
        undeletable(&dir, "notes.json");
        let notes: &'static DataFile = Box::leak(Box::new(DataFile::new("notes.json", "notes")));
        let kept = tauri::async_runtime::block_on(clear_data(&dir, vec![("notes.json", notes)], CLEAR_LIMIT));
        assert_eq!(kept, vec!["notes.json".to_string()]);

        // The file is writable again: the save another window still owes is accepted.
        let path = dir.join("notes.json");
        fs::remove_dir(&path).unwrap();
        let save = notes.in_turn(move |rev| save_notes_if_current(&path, &default_notes_data(), 0, rev));
        assert!(tauri::async_runtime::block_on(save).unwrap().saved);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_clear_keeps_the_imported_boss_sound() {
        let dir = temp_dir("clear-sound");
        fs::write(dir.join("boss_alert_sound.mp3"), "snd").unwrap();
        fs::write(dir.join("settings.json"), "x").unwrap();
        fs::write(dir.join("planner.json"), "x").unwrap();
        assert!(clear(&dir, true).is_empty());
        assert_eq!(entries(&dir), vec!["boss_alert_sound.mp3".to_string(), "settings.json".to_string()]);
        // Importing another sound and the reset button still remove it.
        remove_existing_boss_sound_files(&dir);
        assert_eq!(entries(&dir), vec!["settings.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_copies_every_file_into_a_new_folder() {
        let src = temp_dir("bk-src");
        let out = temp_dir("bk-out");
        fs::write(src.join("inventory.json"), "{\"a\":1}").unwrap();
        fs::write(src.join("notes.json.corrupt-123"), "bad").unwrap();
        fs::write(src.join(".inventory.json.1-2.tmp"), "half").unwrap();
        fs::create_dir_all(src.join("sub")).unwrap();
        fs::write(src.join("sub").join("x.mp3"), "snd").unwrap();
        let r = copy_data_folder(&src, &out, "2026-12-15-213000").unwrap();
        assert_eq!(r.files, 3);
        assert_eq!(r.bytes, 7 + 3 + 3);
        assert!(!r.path.contains("\\\\?\\"), "no verbatim prefix: {}", r.path);
        let dest = PathBuf::from(&r.path);
        assert!(dest.ends_with("BDO-Companion-backup-2026-12-15-213000"));
        assert_eq!(fs::read_to_string(dest.join("inventory.json")).unwrap(), "{\"a\":1}");
        assert!(dest.join("notes.json.corrupt-123").exists());
        assert!(dest.join("sub").join("x.mp3").exists());
        assert!(!dest.join(".inventory.json.1-2.tmp").exists());
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn backup_accepts_a_file_saved_twice_during_the_copy() {
        let src = temp_dir("bk-src-twice");
        let out = temp_dir("bk-out-twice");
        fs::write(src.join("a.json"), "ab").unwrap(); // listed as 2 bytes
        // The copy catches the file after the first save (5 bytes); the second save
        // then leaves the source at 9 bytes. The copy matches neither the listed
        // size (2) nor the live source (9), but it is whole.
        let copy = |from: &Path, to: &Path| -> std::io::Result<u64> {
            fs::write(to, "12345")?;
            fs::write(from, "123456789")?;
            Ok(5)
        };
        let r = copy_data_folder_with(&src, &out, "2026-12-16-100000", &copy).unwrap();
        assert_eq!(r.files, 1);
        assert_eq!(r.bytes, 5, "the total is the size of the copies");
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn backup_still_reports_a_truncated_or_missing_copy() {
        let src = temp_dir("bk-src-trunc");
        let out = temp_dir("bk-out-trunc");
        fs::write(src.join("a.json"), "abcdef").unwrap();
        let truncating = |from: &Path, to: &Path| -> std::io::Result<u64> {
            let n = fs::copy(from, to)?;
            fs::write(to, "abc")?; // only half arrived
            Ok(n)
        };
        let e = copy_data_folder_with(&src, &out, "2026-12-16-100001", &truncating).unwrap_err();
        assert!(e.contains("a.json") && e.contains("wrong size") && e.contains("incomplete"), "{}", e);
        let vanishing = |from: &Path, to: &Path| -> std::io::Result<u64> {
            let n = fs::copy(from, to)?;
            fs::remove_file(to)?;
            Ok(n)
        };
        let e = copy_data_folder_with(&src, &out, "2026-12-16-100002", &vanishing).unwrap_err();
        assert!(e.contains("a.json") && e.contains("missing"), "{}", e);
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn backup_never_reuses_an_existing_folder() {
        let src = temp_dir("bk-src2");
        let out = temp_dir("bk-out2");
        fs::write(src.join("a.json"), "1").unwrap();
        let first = copy_data_folder(&src, &out, "2026-12-15-213000").unwrap();
        fs::write(PathBuf::from(&first.path).join("marker"), "keep").unwrap();
        let second = copy_data_folder(&src, &out, "2026-12-15-213000").unwrap();
        assert_ne!(first.path, second.path);
        assert!(second.path.ends_with("-2"));
        assert_eq!(fs::read_to_string(PathBuf::from(&first.path).join("marker")).unwrap(), "keep");
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn backup_refuses_a_destination_inside_the_data_folder() {
        let src = temp_dir("bk-src3");
        fs::write(src.join("a.json"), "1").unwrap();
        let inside = src.join("backups");
        fs::create_dir_all(&inside).unwrap();
        assert!(copy_data_folder(&src, &src, "2026-12-15-213000").is_err());
        assert!(copy_data_folder(&src, &inside, "2026-12-15-213000").is_err());
        let e = copy_data_folder(&src, &inside, "2026-12-15-213000").unwrap_err();
        assert!(!e.contains("\\\\?\\"), "no verbatim prefix: {}", e);
        assert_eq!(entries(&src), vec!["a.json".to_string(), "backups".to_string()]);
        assert!(entries(&inside).is_empty());
        let _ = fs::remove_dir_all(&src);
    }

    #[test]
    fn backup_rejects_a_missing_destination_and_a_bad_stamp() {
        let src = temp_dir("bk-src4");
        let out = temp_dir("bk-out4");
        fs::write(src.join("a.json"), "1").unwrap();
        assert!(copy_data_folder(&src, &out.join("nope"), "2026-12-15-213000").is_err());
        assert!(copy_data_folder(&src, &out, "../evil").is_err());
        assert!(entries(&out).is_empty());
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn clear_data_files_deletes_market_prices_both_ways() {
        for include_notes in [false, true] {
            let dir = temp_dir("clear-prices");
            fs::write(dir.join("market_prices.json"), "x").unwrap();
            assert!(clear(&dir, include_notes).is_empty());
            assert!(!dir.join("market_prices.json").exists());
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn market_prices_round_trip() {
        let mut r = RegionPrices::default();
        r.prices.insert("100".into(), 840000);
        r.prices.insert("200".into(), 5);
        r.fetched_at.insert("alchemy".into(), 1797344954491);
        let mut f = MarketPricesFile { version: 1, regions: Default::default() };
        f.regions.insert("NA".into(), r);
        let json = serde_json::to_string(&f).unwrap();
        assert!(json.contains("\"fetchedAt\""));
        let back: MarketPricesFile = serde_json::from_str(&json).unwrap();
        assert_eq!(back, f);
    }

    #[test]
    fn market_endpoints_match_all_supported_regions() {
        let cases = [
            ("NA", "na-trade.naeu.playblackdesert.com"),
            ("EU", "eu-trade.naeu.playblackdesert.com"),
            ("SEA", "asia-trade.blackdesert.pearlabyss.com"),
            ("SA", "trade.sa.playblackdesert.com"),
            ("MENA", "tr-trade.blackdesert.pearlabyss.com"),
        ];
        for (region, host) in cases {
            let expected = format!("https://{host}/Trademarket/GetWorldMarketSearchList");
            assert_eq!(market_endpoint(region).unwrap(), expected);
            assert_eq!(market_endpoint(&region.to_ascii_lowercase()).unwrap(), expected);
        }
    }

    #[test]
    fn market_endpoints_reject_unknown_regions() {
        for region in ["", "KR", " SA"] {
            assert_eq!(
                market_endpoint(region).unwrap_err(),
                format!("Unsupported market region: {region}")
            );
        }
    }

    #[test]
    fn market_response_code_zero_with_entries() {
        let r = parse_market_response(r#"{"resultCode":0,"resultMsg":"15675-10-840000-5|1-2-300-9"}"#).unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].id, r[0].price), (15675, 840000));
    }

    #[test]
    fn market_response_code_zero_empty_msg() {
        assert!(parse_market_response(r#"{"resultCode":0,"resultMsg":""}"#).unwrap().is_empty());
    }

    #[test]
    fn market_response_nonzero_code_is_an_error() {
        let e = parse_market_response(r#"{"resultCode":5,"resultMsg":""}"#).err().unwrap();
        assert!(e.contains("Market refused the request: resultCode 5"));
    }

    #[test]
    fn market_response_no_code_empty_msg() {
        assert!(parse_market_response(r#"{"resultMsg":""}"#).unwrap().is_empty());
    }

    #[test]
    fn market_response_accepts_compatible_rows() {
        let response = r#"{"resultCode":"0","resultMsg":"15675-0-0|1-2-300-9-extra|"}"#;
        let entries = parse_market_response(response).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!((entries[0].id, entries[0].price), (15675, 0));
        assert_eq!((entries[1].id, entries[1].price), (1, 300));

        let entries = parse_market_response(r#"{"resultMsg":"1-2-300"}"#).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!((entries[0].id, entries[0].price), (1, 300));
    }

    #[test]
    fn market_response_string_error_code_is_an_error() {
        let error = parse_market_response(r#"{"resultCode":"5","resultMsg":""}"#)
            .err()
            .unwrap();
        assert!(error.contains("Market refused the request: resultCode 5"));
    }

    #[test]
    fn market_response_rejects_malformed_envelopes() {
        for response in [
            "{",
            "null",
            "[]",
            "{}",
            r#"{"resultCode":0}"#,
            r#"{"resultCode":0,"resultMsg":null}"#,
            r#"{"resultCode":0,"resultMsg":[]}"#,
            r#"{"resultCode":"error","resultMsg":""}"#,
            r#"{"resultCode":false,"resultMsg":""}"#,
            r#"{"resultCode":null,"resultMsg":""}"#,
            r#"{"resultCode":0.5,"resultMsg":""}"#,
        ] {
            assert!(parse_market_response(response).is_err(), "{response}");
        }
    }

    #[test]
    fn market_response_rejects_entire_batch_with_malformed_rows() {
        for message in [
            "1-1-5|invalid-1-6|2-1-10",
            "1-1-5|2-1-invalid",
            "0-1-5",
            "-1-1-5",
            "9223372036854775808-1-5",
            "1-1-9223372036854775808",
            "1-1--5",
            "1-1",
            "|",
            "1-1-5||",
        ] {
            let response = serde_json::json!({"resultCode": 0, "resultMsg": message});
            assert!(parse_market_response(&response.to_string()).is_err(), "{message}");
        }
    }

    #[test]
    fn market_prices_defaults() {
        let f: MarketPricesFile = serde_json::from_str("{\"version\":1}").unwrap();
        assert!(f.regions.is_empty());
    }
}

#[cfg(test)]
mod ui_thread_tests {
    /// A command without `async` runs on the UI thread, where a disk that does
    /// not answer freezes the app. Only commands that use no file may do that.
    #[test]
    fn no_command_that_uses_a_file_runs_on_the_ui_thread() {
        const NO_FILES: &[&str] = &[
            "get_text_scale_factor",
            "take_all_recovered_files",
            "take_recovered_files",
            "greet",
            "loot_capture_full_screen",
            "loot_test_ocr",
            "loot_start_scan",
            "loot_stop_scan",
            "diagnostic_log",
            "hotkey_status",
            "session_end_listening",
            "session_end_saved",
        ];
        let sources = [
            include_str!("lib.rs"),
            include_str!("diagnostic.rs"),
            include_str!("hotkeys.rs"),
            include_str!("session_end.rs"),
            include_str!("loot.rs"),
        ];
        let start = concat!("\n#[tauri::", "command");
        let mut on_the_ui_thread = Vec::new();
        for source in sources {
            for command in source.replace('\r', "").split(start).skip(1) {
                let line = command.lines().find(|l| l.contains("fn ")).unwrap();
                let (before, after) = line.split_once("fn ").unwrap();
                // `(async)` takes one of the few threads of the async commands and
                // holds it while it waits: that is not allowed for files either.
                if !before.contains("async") {
                    on_the_ui_thread.push(after.split(['(', '<']).next().unwrap().to_string());
                }
            }
        }
        assert_eq!(on_the_ui_thread, NO_FILES);
    }
}

#[cfg(test)]
mod crafting_log_silver_tests {
    use super::CraftingSession;

    const ROW: &str = r#"{"id":"1","timestamp":"2026-12-16T10:00:00Z","recipeId":"a","recipeName":"A","category":"cooking","mastery":0,"crafted":1,"yielded":1,"canCraft":0"#;

    #[test]
    fn silver_above_i32_round_trips_under_the_same_name() {
        let json = format!("{ROW},\"silverEarned\":9876543210}}");
        let s: CraftingSession = serde_json::from_str(&json).unwrap();
        assert_eq!(s.silver_earned, Some(9_876_543_210));
        let out = serde_json::to_string(&s).unwrap();
        assert!(out.contains("\"silverEarned\":9876543210"));
    }

    #[test]
    fn a_craft_without_silver_stays_without_the_field() {
        let s: CraftingSession = serde_json::from_str(&format!("{ROW}}}")).unwrap();
        assert_eq!(s.silver_earned, None);
        assert!(!serde_json::to_string(&s).unwrap().contains("silverEarned"));
    }
}
