//! Exercise the real resolver, renderer and file writer against disposable logs.
//! Optional fixture export feeds the offline Svelte acceptance harness.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

/// Reopen old sample logs plus both new histories after a backup and clear.
/// The optional portable folder is only read and must match the shipped samples.
#[test]
fn portable_samples_restore_after_clear() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../static/data/sample");
    let portable = std::env::var_os("BDO_PICTURE_SAMPLE_LOGS").map(PathBuf::from);
    let dir = directory("portable-data");
    let backups = directory("portable-backup");
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/discord-session-sharing.json"
    ))
    .unwrap();
    let mut files = vec![];
    for name in [CRAFTING_LOG.name, GRINDING_LOG.name, HUNTING_LOG.name] {
        let expected = fs::read(source.join(name)).unwrap();
        let data = fs::read(portable.as_ref().unwrap_or(&source).join(name)).unwrap();
        assert!(data == expected, "expected the unmodified portable sample");
        files.push((name, data));
    }
    for (name, key) in [
        (FISHING_SESSIONS.name, "fishing"),
        (GATHERING_SESSIONS.name, "gathering"),
    ] {
        files.push((name, serde_json::to_vec(&fixture[key]).unwrap()));
    }
    for (name, data) in &files {
        fs::write(dir.join(name), data).unwrap();
    }
    let backup = crate::copy_data_folder(&dir, &backups, "2026-12-24-120000").unwrap();
    let backup = PathBuf::from(backup.path);
    let selected = crate::files_to_clear(false)
        .into_iter()
        .filter(|(name, _)| files.iter().any(|(n, _)| n == name))
        .map(|(name, _)| {
            // Use isolated guards. Other tests may be rendering a log at the same time.
            let file: &'static DataFile = Box::leak(Box::new(DataFile::new(name, name)));
            (name, file)
        })
        .collect::<Vec<_>>();
    assert_eq!(selected.len(), files.len());
    block_on(async {
        assert!(crate::clear_data(&dir, selected, Duration::from_secs(10))
            .await
            .is_empty());
    });
    for (name, data) in files {
        assert!(!dir.join(name).exists());
        fs::copy(backup.join(name), dir.join(name)).unwrap();
        let restored = fs::read(dir.join(name)).unwrap();
        assert_eq!(restored, data);
        let reopened = DataFile::new(name, name);
        match name {
            n if n == CRAFTING_LOG.name => assert!(!reopened
                .read::<Vec<crate::CraftingSession>>(&dir, Vec::new)
                .unwrap()
                .is_empty()),
            n if n == GRINDING_LOG.name => assert!(!reopened
                .read::<Vec<crate::GrindingSession>>(&dir, Vec::new)
                .unwrap()
                .is_empty()),
            n if n == HUNTING_LOG.name => assert!(!reopened
                .read::<Vec<crate::HuntingSession>>(&dir, Vec::new)
                .unwrap()
                .is_empty()),
            n if n == FISHING_SESSIONS.name => assert!(reopened
                .read::<FishingFile>(&dir, Default::default)
                .unwrap()
                .draft
                .is_some()),
            n if n == GATHERING_SESSIONS.name => assert!(!reopened
                .read::<GatheringFile>(&dir, Default::default)
                .unwrap()
                .history
                .is_empty()),
            _ => unreachable!(),
        }
        fs::remove_file(dir.join(name)).unwrap();
        fs::remove_file(backup.join(name)).unwrap();
    }
    fs::remove_dir(dir).unwrap();
    fs::remove_dir(backup).unwrap();
    fs::remove_dir(backups).unwrap();
}

#[test]
fn bilingual_picture_acceptance() {
    let output = std::env::var_os("BDO_PICTURE_ACCEPTANCE_DIR").map(PathBuf::from);
    let dir = directory("acceptance");
    let file = dir.join("picture.png");
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/discord-session-sharing.json"
    ))
    .unwrap();
    let assets: Assets = Arc::new(|path| {
        fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../static")
                .join(path),
        )
        .ok()
    });
    let mut cases = vec![];
    for (category, recipe) in [
        ("cooking", "beer"),
        ("alchemy", "clear_liquid_reagent"),
        ("draughts", "adaptation_draught"),
        ("processing", "heating_melted_iron_shard"),
        ("furniture", "velian_handcrafted_dining_table"),
    ] {
        let catalog: Value =
            serde_json::from_slice(&assets(&format!("data/recipes/{category}.json")).unwrap())
                .unwrap();
        let entry = catalog["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == recipe)
            .unwrap();
        let log = json!([{"id":"result","recipeId":recipe,"recipeName":entry["name"],
            "category":category,"yielded":123,"mastery":100,"canCraft":3,"crafted":4,
            "timestamp":"2026-12-20","additionalOutputs":[{"itemId":"salt","name":"Salt","count":7}]}]);
        cases.push((
            json!({"kind":"recipe","recipeId":recipe,"category":category}),
            Value::Null,
        ));
        cases.push((
            json!({"kind":"craft","recipeId":recipe,"category":category,"entryId":"result"}),
            log,
        ));
    }
    let mut route = fixtures["legacyRoute"].clone();
    route["legacy"] = json!(false);
    route["trades"] = json!([{"id":"tea","receiveItemId":"goods","receiveName":"Tea","qty":3}]);
    let mut fish = fixtures["fishing"].clone();
    fish["draft"] = Value::Null;
    let mut fish_source = fixtures["requests"][6]["source"].clone();
    fish_source["entryId"] = fish["history"][1]["id"].clone();
    cases.push((fish_source, fish));
    cases.push((
        request()["source"].clone(),
        serde_json::from_slice(&fixture(8)).unwrap(),
    ));
    for (index, log) in [
        (7, fixtures["grinding"].clone()),
        (8, fixtures["hunting"].clone()),
        (9, route),
    ] {
        cases.push((fixtures["requests"][index]["source"].clone(), json!([log])));
    }
    let mut exports = vec![];
    let state = Pictures::default();
    block_on(async {
        for (source, log) in cases {
            for locale in ["en", "es"] {
                let wire = json!({"source":source,"locale":locale,"includeLocation":false,"includeSilver":false});
                let req = input(&body(wire.clone())).unwrap();
                let path = history(&req.source).map(|f| dir.join(f.name));
                let raw = serde_json::to_vec(&log).unwrap();
                if let Some(path) = &path {
                    fs::write(path, &raw).unwrap();
                }
                let ready = state
                    .prepare(req, dir.clone(), assets.clone())
                    .await
                    .unwrap();
                let preview = &ready.0.preview;
                let card = &ready.0.card;
                let description = preview.description.as_str();
                let image = image::load_from_memory(&preview.png).unwrap();
                assert_eq!(
                    image.width(),
                    if source["kind"] == "recipe" { 960 } else { 768 }
                );
                assert!(
                    image.height() > 0 && !card.rows.is_empty(),
                    "{source} {locale}"
                );
                assert_eq!(
                    card.locale,
                    if locale == "es" {
                        PictureLocale::Es
                    } else {
                        PictureLocale::En
                    }
                );
                for private in [
                    "Saved spot",
                    "Zona de prueba",
                    "9000000",
                    "9,000,000",
                    "9.000.000",
                    "2026-12-20",
                    "fixture-grind-item",
                ] {
                    assert!(!description.contains(private));
                }
                for row in &card.rows {
                    assert!(
                        description.contains(&row.name) && description.contains(&row.quantity),
                        "{source} {locale} {description}"
                    );
                }
                if source["kind"] == "craft" {
                    assert_eq!(card.rows.len(), 2);
                    assert_eq!(card.rows[0].quantity, "123");
                    assert_eq!(card.rows[1].quantity, "7");
                }
                let id = preview.preview_id.as_str();
                assert_eq!(
                    state
                        .save(id.into(), Some(file.clone()), dir.clone(), assets.clone())
                        .await,
                    PictureOutcome::Saved
                );
                assert_eq!(fs::read(&file).unwrap(), preview.png);
                if let Some(path) = path {
                    assert_eq!(fs::read(&path).unwrap(), raw);
                    fs::remove_file(path).unwrap();
                }
                if output.is_some() {
                    exports.push(json!({"request":wire,"log":log,"description":description,
                        "png":STANDARD.encode(&preview.png),"height":image.height()}));
                }
                state.dispose(id).unwrap();
            }
        }
    });
    fs::remove_file(file).unwrap();
    fs::remove_dir(dir).unwrap();
    if let Some(output) = output {
        assert_eq!(exports.len(), 30);
        let out = File::create_new(output.join("previews.json")).unwrap();
        serde_json::to_writer(out, &exports).unwrap();
    }
}
