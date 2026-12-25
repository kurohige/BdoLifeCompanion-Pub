//! The app's data files, and the one way a command may touch one.
//!
//! A command without `async` runs on the UI thread, so a disk that does not
//! answer froze every window, kept the app from quitting and Windows from
//! shutting down. Every command that reads or writes a data file therefore takes
//! the file's turn (`DataFile::in_turn`) and works on a thread of its own.
//!
//! On the UI thread two commands could never overlap. The turn gives that back
//! per file: save, load, recovery of a corrupt file, migration and "Clear All
//! Data" of one file follow each other, strictly in the order they came. Files do
//! not wait for each other, so one that hangs holds up nothing else.
//!
//! Never take a second turn inside a turn: that is what keeps this free of
//! deadlocks, whatever order the files are used in.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::{fs, io};

use serde::{de::DeserializeOwned, Serialize};
use tauri::async_runtime::{spawn_blocking, Mutex};

use crate::{atomic_write, ensure_app_data_dir, load_json_with_recovery, set_aside};

pub(crate) struct DataFile {
    pub name: &'static str,
    /// What error texts and the notice about a recovered file call it.
    pub label: &'static str,
    /// Async and FIFO so a waiter holds no thread and older saves run first.
    turn: Mutex<FileTurn>,
}

struct FileTurn {
    /// Counts the writes of this run. Notes and settings use the count as the
    /// revision their change events carry; nothing persists it.
    writes: u64,
    guarded_save_allowed: bool,
}

macro_rules! data_files {
    ($($id:ident = $name:literal, $label:literal;)*) => {
        $(pub(crate) static $id: DataFile = DataFile::new($name, $label);)*

        /// The data file with this file name.
        pub(crate) fn data_file(name: &str) -> Option<&'static DataFile> {
            match name {
                $($name => Some(&$id),)*
                // Archive of barter_log.json, written by its migration.
                "barter_log.legacy.json" => Some(&BARTER_LOG),
                _ => None,
            }
        }
    };
}

data_files! {
    SETTINGS = "settings.json", "settings";
    NOTES = "notes.json", "notes";
    INVENTORY = "inventory.csv", "inventory";
    CRAFTING_LOG = "crafting_log.json", "crafting log";
    FISHING_SESSIONS = "fishing_sessions.json", "fishing sessions";
    GATHERING_SESSIONS = "gathering_sessions.json", "gathering sessions";
    GRINDING_LOG = "grinding_log.json", "grinding log";
    HUNTING_LOG = "hunting_log.json", "hunting log";
    PLANNER = "planner.json", "planner";
    CRAFT_QUEUE = "craft_queue.json", "craft queue";
    TREASURE_PROGRESS = "treasure_progress.json", "treasure progress";
    BARTER_INVENTORY = "barter_inventory.json", "barter inventory";
    BARTER_LOG = "barter_log.json", "barter log";
    BARTER_ROUTE_CURRENT = "barter_route_current.json", "current route";
    BARTER_ROUTE_LOG = "barter_route_log.json", "route log";
    BARTER_MAP_LAYOUT = "barter_map_layout.json", "map layout";
    SHIP_PROGRESS = "ship_progress.json", "ship progress";
    SAILOR_ROSTER = "sailor_roster.json", "sailor roster";
    WEEKLY_TASKS = "weekly_tasks.json", "weekly tasks";
    MARKET_PRICES = "market_prices.json", "market prices";
    LOOT_SETTINGS = "loot_settings.json", "loot settings";
    LOOT_CURRENT = "loot_current.json", "loot current session";
    LOOT_LOG = "loot_log.json", "loot log";
    // The extension is the one of the imported file.
    BOSS_SOUND = "boss_alert_sound", "boss alert sound";
    // Left by a feature that is gone; only "Clear All Data" touches it.
    ANNOUNCEMENTS_CACHE = "announcements_cache.json", "announcements cache";
}

/// Run `work` on a thread that may wait for the disk: neither the UI thread nor
/// one of the few that serve the async commands.
pub(crate) async fn off_ui_thread<T: Send + 'static>(
    what: &str,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    spawn_blocking(work)
        .await
        .map_err(|e| format!("The task for {} failed: {}", what, e))?
}

impl DataFile {
    pub(crate) const fn new(name: &'static str, label: &'static str) -> Self {
        Self {
            name,
            label,
            turn: Mutex::const_new(FileTurn {
                writes: 0,
                guarded_save_allowed: false,
            }),
        }
    }

    /// Run `work` (anything that touches this file, with its write count) when
    /// its turn comes, off the UI thread.
    pub(crate) async fn in_turn<T: Send + 'static>(
        &'static self,
        work: impl FnOnce(&mut u64) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        self.with_turn(move |turn| work(&mut turn.writes)).await
    }

    async fn with_turn<T: Send + 'static>(
        &'static self,
        work: impl FnOnce(&mut FileTurn) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let mut writes = self.turn.lock().await;
        // The turn moves along and ends with the work, also when that panics.
        off_ui_thread(self.label, move || work(&mut writes)).await
    }

    /// The file's content, or the default when it is missing or corrupt. Caller has the turn.
    pub(crate) fn read<T: DeserializeOwned>(&self, dir: &Path, default: impl FnOnce() -> T) -> Result<T, String> {
        load_json_with_recovery(&dir.join(self.name), self.label, default)
    }

    /// Replace the file's content. Caller has the turn.
    pub(crate) fn write(&self, dir: &Path, data: &impl Serialize) -> Result<(), String> {
        let content = serde_json::to_string_pretty(data)
            .map_err(|e| format!("Failed to serialize {}: {}", self.label, e))?;
        atomic_write(&dir.join(self.name), content).map_err(|e| format!("Failed to write {}: {}", self.label, e))
    }

    pub(crate) async fn load<T: DeserializeOwned + Send + 'static>(
        &'static self,
        default: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, String> {
        self.in_turn(move |_| self.read(&ensure_app_data_dir()?, default)).await
    }

    pub(crate) async fn save<T: Serialize + Send + 'static>(&'static self, data: T) -> Result<(), String> {
        self.in_turn(move |_| self.write(&ensure_app_data_dir()?, &data)).await
    }

    fn recovery_marker(&self, path: &Path) -> PathBuf {
        path.with_file_name(format!("{}.recovery-pending", self.name))
    }

    fn recovery_pending(&self, marker: &Path) -> Result<bool, String> {
        match fs::symlink_metadata(marker) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(format!("Failed to check recovery for {}: {}", self.label, error)),
        }
    }

    fn clear_recovery_marker(&self, marker: &Path) -> Result<(), String> {
        match fs::remove_file(marker) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("Failed to clear recovery for {}: {}", self.label, error)),
        }
    }

    /// Load a history that may only be saved after a successful read or clear.
    /// Keep a durable marker before archiving so a restart can tell an archived
    /// history from a new profile, even after an interruption during recovery.
    pub(crate) async fn load_guarded<T: DeserializeOwned + Default + Send + 'static>(
        &'static self,
        data_dir: impl FnOnce() -> Result<PathBuf, String> + Send + 'static,
    ) -> Result<T, String> {
        self.with_turn(move |turn| {
            turn.guarded_save_allowed = false;
            let path = data_dir()?.join(self.name);
            let marker = self.recovery_marker(&path);
            let data = match fs::read(&path) {
                Ok(bytes) => match serde_json::from_slice(&bytes) {
                    Ok(data) => {
                        self.clear_recovery_marker(&marker)?;
                        data
                    }
                    Err(error) => {
                        let action = if self.recovery_pending(&marker)? {
                            "the existing recovery is still pending"
                        } else {
                            atomic_write(&marker, "Recovery pending\n").map_err(|error| {
                                format!("Failed to record recovery for {}: {}", self.label, error)
                            })?;
                            set_aside(&path, self.label)?;
                            "the file was set aside"
                        };
                        return Err(format!(
                            "Failed to parse {} at line {}, column {}; {}",
                            self.label, error.line(), error.column(), action,
                        ));
                    }
                },
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    if self.recovery_pending(&marker)? {
                        return Err(format!("Restore or clear {} to finish recovery", self.label));
                    }
                    T::default()
                }
                Err(error) => return Err(format!("Failed to read {}: {}", self.label, error)),
            };
            turn.guarded_save_allowed = true;
            Ok(data)
        })
        .await
    }

    pub(crate) async fn save_guarded<T: Serialize + Send + 'static>(
        &'static self,
        data_dir: impl FnOnce() -> Result<PathBuf, String> + Send + 'static,
        data: T,
    ) -> Result<(), String> {
        self.with_turn(move |turn| {
            if !turn.guarded_save_allowed {
                return Err(format!("Cannot save {} until it has loaded or been cleared", self.label));
            }
            self.write(&data_dir()?, &data)
        })
        .await
    }

    /// Delete `path` (this file, or one that shares its turn), unless `decided` is
    /// set by then: the caller gave up and said the file stays. True: it is gone.
    ///
    /// The deletion counts as a write: a window still holding the old notes then
    /// has its late save refused instead of putting them back. A file that could
    /// not be deleted did not change, so nothing is counted and that save goes through.
    pub(crate) async fn delete(&'static self, path: PathBuf, decided: Arc<AtomicBool>) -> bool {
        self.with_turn(move |turn| {
            if decided.swap(true, Ordering::SeqCst) {
                return Ok(false);
            }
            // No `exists()` first: it also says "no" for a file it cannot look at.
            match std::fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Failed to delete {}: {}", path.display(), e)),
            }
            turn.writes += 1;
            if self.name == FISHING_SESSIONS.name || self.name == GATHERING_SESSIONS.name {
                turn.guarded_save_allowed = false;
                self.clear_recovery_marker(&self.recovery_marker(&path))?;
                turn.guarded_save_allowed = true;
            }
            Ok(true)
        })
        .await
        .unwrap_or_else(|e| {
            eprintln!("{}", e);
            false
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        clear_data, copy_data_folder, files_to_clear,
        session_sharing::{FishingFile, GatheringFile},
    };
    use std::fs;
    use std::future::{poll_fn, Future};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use tauri::async_runtime::{block_on, spawn, JoinHandle};

    const SOON: Duration = Duration::from_secs(10);
    const A_MOMENT: Duration = Duration::from_millis(200);

    /// A data file of this test alone.
    fn file(name: &'static str) -> &'static DataFile {
        Box::leak(Box::new(DataFile::new(name, name)))
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bdo-data-file-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// `save` and `load`, in a folder of the test.
    async fn save(file: &'static DataFile, dir: PathBuf, data: i32) -> Result<(), String> {
        file.in_turn(move |_| file.write(&dir, &data)).await
    }
    async fn load(file: &'static DataFile, dir: PathBuf) -> Result<i32, String> {
        file.in_turn(move |_| file.read(&dir, || -1)).await
    }

    fn manual_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!("../tests/fixtures/discord-session-sharing.json")).unwrap()
    }

    fn test_dir(dir: &Path) -> impl FnOnce() -> Result<PathBuf, String> + Send + 'static {
        let dir = dir.to_owned();
        move || Ok(dir)
    }

    #[test]
    fn manual_sessions_resume_from_saved_checkpoint_and_commit_the_same_id_once() {
        let dir = temp_dir("fishing-restart");
        let fishing = file(FISHING_SESSIONS.name);
        let restarted = file(FISHING_SESSIONS.name);
        let mut fixture = manual_fixture();
        let data: FishingFile = serde_json::from_value(fixture["fishing"].clone()).unwrap();

        block_on(async {
            assert!(fishing.save_guarded(test_dir(&dir), data.clone()).await.is_err());
            assert_eq!(fishing.load_guarded::<FishingFile>(test_dir(&dir)).await.unwrap(), FishingFile::default());
            fishing.save_guarded(test_dir(&dir), data.clone()).await.unwrap();
            assert_eq!(restarted.load_guarded::<FishingFile>(test_dir(&dir)).await.unwrap(), data);

            let mut entry = fixture["fishing"]["draft"].take();
            let record = entry.as_object_mut().unwrap();
            record.remove("state");
            let ended_at = record.remove("checkpointAtMs").unwrap();
            record.insert("endedAtMs".into(), ended_at);
            fixture["fishing"]["history"].as_array_mut().unwrap().insert(0, entry);
            let finished: FishingFile = serde_json::from_value(fixture["fishing"].take()).unwrap();
            for _ in 0..2 {
                restarted.save_guarded(test_dir(&dir), finished.clone()).await.unwrap();
            }
            assert_eq!(fishing.load_guarded::<FishingFile>(test_dir(&dir)).await.unwrap(), finished);
        });
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn manual_sessions_archive_corruption_and_backup_both_histories_before_clear() {
        let dir = temp_dir("manual-clear");
        let backup_dir = temp_dir("manual-backup");
        let gathering = file(GATHERING_SESSIONS.name);
        let mut fixture = manual_fixture();
        let invalid = fixture["gathering"]["history"][0].clone();
        fixture["gathering"]["history"].as_array_mut().unwrap().push(invalid);
        let corrupt = fixture["gathering"].to_string();
        fs::write(dir.join(gathering.name), &corrupt).unwrap();
        let fishing = fixture["fishing"].to_string();
        fs::write(dir.join(FISHING_SESSIONS.name), &fishing).unwrap();

        block_on(async {
            assert!(gathering.load_guarded::<GatheringFile>(test_dir(&dir)).await.is_err());
            assert!(gathering.load_guarded::<GatheringFile>(test_dir(&dir)).await.is_err());
            assert!(gathering.save_guarded(test_dir(&dir), GatheringFile::default()).await.is_err());
            let archived = fs::read_dir(&dir).unwrap().map(|entry| entry.unwrap().file_name())
                .find(|name| name.to_string_lossy().starts_with("gathering_sessions.json.corrupt-")).unwrap();

            let registration = files_to_clear(false);
            assert!(registration.iter().any(|(name, file)| *name == gathering.name && std::ptr::eq(*file, &GATHERING_SESSIONS)));
            assert!(registration.iter().any(|(name, file)| *name == FISHING_SESSIONS.name && std::ptr::eq(*file, &FISHING_SESSIONS)));
            let files = vec![(gathering.name, gathering), (FISHING_SESSIONS.name, file(FISHING_SESSIONS.name))];
            // A successful explicit clear also lifts the guard on an archived file.
            assert!(clear_data(&dir, vec![(gathering.name, gathering)], SOON).await.is_empty());
            let data = GatheringFile::default();
            gathering.save_guarded(test_dir(&dir), data).await.unwrap();
            let gather_bytes = fs::read(dir.join(gathering.name)).unwrap();
            let backup = copy_data_folder(&dir, &backup_dir, "2026-12-24-120000").unwrap();
            let backup = PathBuf::from(backup.path);
            assert!(clear_data(&dir, files, SOON).await.is_empty());
            assert!(!dir.join(gathering.name).exists());
            assert!(!dir.join(FISHING_SESSIONS.name).exists());
            assert_eq!(fs::read_to_string(dir.join(&archived)).unwrap(), corrupt);
            assert_eq!(fs::read_to_string(backup.join(archived)).unwrap(), corrupt);
            assert_eq!(fs::read_to_string(backup.join(FISHING_SESSIONS.name)).unwrap(), fishing);
            assert_eq!(fs::read(backup.join(gathering.name)).unwrap(), gather_bytes);
        });
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(backup_dir);
    }

    #[test]
    fn manual_sessions_recovery_stays_pending_across_restart_and_backup() {
        let dir = temp_dir("manual-recovery-restart");
        let backup_dir = temp_dir("manual-recovery-marker-backup");
        let fishing = file(FISHING_SESSIONS.name);
        let restarted = file(FISHING_SESSIONS.name);
        let restored_backup = file(FISHING_SESSIONS.name);
        let path = dir.join(fishing.name);
        let marker = fishing.recovery_marker(&path);
        let invalid = b"{\"version\":1,\"draft\":null,\"history\":[{\"id\":\"\xff\"}]}";
        fs::write(&path, invalid).unwrap();

        block_on(async {
            assert!(fishing.load_guarded::<FishingFile>(test_dir(&dir)).await.is_err());
            assert!(marker.is_file());
            assert!(!path.exists());
            assert!(restarted.load_guarded::<FishingFile>(test_dir(&dir)).await.is_err());
            assert!(restarted.save_guarded(test_dir(&dir), FishingFile::default()).await.is_err());

            let backup = copy_data_folder(&dir, &backup_dir, "2026-12-24-120000").unwrap();
            assert_eq!(backup.files, 2);
            let backup_path = PathBuf::from(backup.path);
            assert!(restored_backup.load_guarded::<FishingFile>(test_dir(&backup_path)).await.is_err());

            // An invalid attempted restore stays in place. Recovery keeps its original archive.
            fs::write(&path, invalid).unwrap();
            assert!(restarted.load_guarded::<FishingFile>(test_dir(&dir)).await.is_err());
            assert_eq!(fs::read(&path).unwrap(), invalid);
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 3);

            let fixture = manual_fixture()["fishing"].to_string();
            fs::write(&path, &fixture).unwrap();
            let loaded = restarted.load_guarded::<FishingFile>(test_dir(&dir)).await.unwrap();
            assert_eq!(loaded, serde_json::from_str::<FishingFile>(&fixture).unwrap());
            assert!(!marker.exists());
            restarted.save_guarded(test_dir(&dir), loaded).await.unwrap();

            assert!(clear_data(&backup_path, vec![(restored_backup.name, restored_backup)], SOON).await.is_empty());
            let archive = fs::read_dir(&backup_path).unwrap().next().unwrap().unwrap().path();
            assert!(archive.file_name().unwrap().to_string_lossy().contains(".corrupt-"));
            assert_eq!(fs::read(&archive).unwrap(), invalid);
            assert_eq!(fs::read(dir.join(archive.file_name().unwrap())).unwrap(), invalid);
            assert_eq!(restored_backup.load_guarded::<FishingFile>(test_dir(&backup_path)).await.unwrap(), FishingFile::default());
        });
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(backup_dir);
    }

    #[cfg(windows)]
    #[test]
    fn manual_sessions_keep_the_old_file_when_read_or_atomic_write_fails() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = temp_dir("gather-locked");
        let gathering = file(GATHERING_SESSIONS.name);
        let original = manual_fixture()["gathering"].to_string();
        let path = dir.join(gathering.name);
        fs::write(&path, &original).unwrap();
        block_on(async {
            let initial = gathering.load_guarded::<GatheringFile>(test_dir(&dir)).await.unwrap();
            let mut edited = initial.clone();
            edited.draft = None;
            let lock = || fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
            let locked = lock();
            assert!(gathering.save_guarded(test_dir(&dir), edited.clone()).await.is_err());
            drop(locked);
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
            gathering.save_guarded(test_dir(&dir), edited.clone()).await.unwrap();

            let locked = lock();
            assert!(gathering.load_guarded::<GatheringFile>(test_dir(&dir)).await.is_err());
            drop(locked);
            assert!(gathering.save_guarded(test_dir(&dir), initial).await.is_err());
            assert_eq!(gathering.load_guarded::<GatheringFile>(test_dir(&dir)).await.unwrap(), edited);
        });
        let _ = fs::remove_dir_all(dir);
    }

    /// Start `work` as the runtime does. Returns when it runs or waits for its turn.
    async fn start<T: Send + 'static>(work: impl Future<Output = T> + Send + 'static) -> JoinHandle<T> {
        let (tell, mut started) = tauri::async_runtime::channel(1);
        let task = spawn(async move {
            let mut work = Box::pin(work);
            let mut first = Some(tell);
            poll_fn(move |cx| {
                let now = work.as_mut().poll(cx);
                drop(first.take());
                now
            })
            .await
        });
        let _: Option<()> = started.recv().await;
        task
    }

    /// Work in the file's turn whose disk does not answer until the sender is dropped.
    /// Returns once it has the turn.
    async fn hang(file: &'static DataFile) -> mpsc::Sender<()> {
        let (release, hung) = mpsc::channel::<()>();
        let work = file.in_turn(move |_| {
            let _ = hung.recv();
            Ok(())
        });
        drop(start(work).await);
        release
    }

    /// Nothing that asks is held: not the thread that asks (the UI thread), not
    /// the threads of the async commands however many saves wait, and no other file.
    #[test]
    fn a_file_that_hangs_holds_up_no_thread_and_no_other_file() {
        let dir = temp_dir("hang");
        let (stuck, other) = (file("stuck.json"), file("other.json"));
        let (tell, done) = mpsc::channel();
        let asking = std::thread::spawn({
            let dir = dir.clone();
            move || {
                block_on(async {
                    let release = hang(stuck).await;
                    let waiting: Vec<_> = (0..200).map(|n| spawn(save(stuck, dir.clone(), n))).collect();
                    let saved = spawn(save(other, dir.clone(), 7)).await.unwrap();
                    let loaded = spawn(load(other, dir.clone())).await.unwrap();
                    tell.send((saved, loaded, dir.join("stuck.json").exists())).unwrap();
                    drop(release);
                    for w in waiting {
                        w.await.unwrap().unwrap();
                    }
                })
            }
        });
        assert_eq!(done.recv_timeout(SOON), Ok((Ok(()), Ok(7), false)));
        asking.join().unwrap();
        assert!(dir.join("stuck.json").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn saves_and_loads_of_one_file_follow_each_other_in_order() {
        let dir = temp_dir("order");
        let f = file("order.json");
        let seen = block_on(async {
            let release = hang(f).await;
            let mut loads = Vec::new();
            for n in 1..=20 {
                drop(start(save(f, dir.clone(), n)).await);
                loads.push(start(load(f, dir.clone())).await);
            }
            drop(release);
            let mut seen = Vec::new();
            for l in loads {
                seen.push(l.await.unwrap().unwrap());
            }
            seen
        });
        assert_eq!(seen, (1..=20).collect::<Vec<_>>());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_crash_is_an_error_and_lets_the_next_one_in() {
        let dir = temp_dir("crash");
        let f = file("crash.json");
        block_on(async {
            assert!(f.in_turn::<()>(|_| panic!("a test crash")).await.is_err());
            save(f, dir.clone(), 1).await.unwrap();
        });
        let _ = fs::remove_dir_all(dir);
    }

    /// Setting a corrupt file aside and a save that came meanwhile: the save must
    /// not be the file that is moved away.
    #[test]
    fn a_save_waits_until_a_corrupt_file_is_set_aside() {
        let dir = temp_dir("corrupt");
        let f = file("corrupt.json");
        fs::write(dir.join(f.name), "{ not json").unwrap();
        block_on(async {
            let release = hang(f).await;
            let loading = start(load(f, dir.clone())).await;
            let saving = start(save(f, dir.clone(), 5)).await;
            drop(release);
            assert_eq!(loading.await.unwrap(), Ok(-1));
            saving.await.unwrap().unwrap();
            assert_eq!(load(f, dir.clone()).await, Ok(5));
        });
        let aside = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).find(|p| !p.ends_with(f.name));
        assert_eq!(fs::read_to_string(aside.unwrap()).unwrap(), "{ not json");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_clear_takes_what_was_saved_before_it_and_leaves_what_comes_after() {
        let dir = temp_dir("clear-order");
        let (before, after) = (file("before.json"), file("after.json"));
        block_on(async {
            let releases = [hang(before).await, hang(after).await];
            let old = start(save(before, dir.clone(), 1)).await;
            let clear = start({
                let dir = dir.clone();
                async move { clear_data(&dir, vec![("before.json", before), ("after.json", after)], SOON).await }
            })
            .await;
            // The deletes are tasks of their own: let them queue up.
            std::thread::sleep(A_MOMENT);
            let new = start(save(after, dir.clone(), 2)).await;
            drop(releases);
            old.await.unwrap().unwrap();
            assert!(clear.await.unwrap().is_empty());
            new.await.unwrap().unwrap();
        });
        assert!(!dir.join("before.json").exists());
        assert_eq!(fs::read_to_string(dir.join("after.json")).unwrap(), "2");
        let _ = fs::remove_dir_all(dir);
    }

    /// The frontend holds every save back during a clear, so it must end.
    #[test]
    fn a_clear_gives_up_on_a_file_that_hangs_and_then_leaves_it_alone() {
        let dir = temp_dir("clear-hang");
        let (stuck, other) = (file("stuck.json"), file("other.json"));
        for f in [stuck, other] {
            fs::write(dir.join(f.name), "1").unwrap();
        }
        block_on(async {
            let release = hang(stuck).await;
            let start = Instant::now();
            let kept = clear_data(&dir, vec![("stuck.json", stuck), ("other.json", other)], A_MOMENT).await;
            assert!(start.elapsed() < SOON);
            assert_eq!(kept, ["stuck.json"]);
            assert!(!dir.join("other.json").exists());
            drop(release);
            assert_eq!(load(stuck, dir.clone()).await, Ok(1), "said to be there, so it stays");
        });
        let _ = fs::remove_dir_all(dir);
    }
}
