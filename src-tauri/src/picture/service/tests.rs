use super::*;
#[cfg(windows)]
#[path = "acceptance.rs"]
mod acceptance;
#[cfg(windows)]
#[path = "delivery_tests.rs"]
mod upload_tests;
use serde_json::json;
use tauri::async_runtime::block_on;

fn request() -> Value {
    json!({"source":{"kind":"gathering","entryId":"test"},"locale":"es","includeLocation":false,"includeSilver":false})
}
fn body(request: Value) -> InvokeBody {
    InvokeBody::Json(json!({"request":request}))
}
fn fixture(count: u32) -> Vec<u8> {
    serde_json::to_vec(
        &json!({"version":1,"draft":null,"history":[{"id":"test","elapsedMs":60000,"items":[
            {"itemId":"tree","name":"Piñón común","count":count},
            {"itemId":"amber","name":"Ámbar","count":1}
        ]}]}),
    )
    .unwrap()
}
fn directory(label: &str) -> PathBuf {
    let id = crate::TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path =
        std::env::temp_dir().join(format!("bdo-picture-{label}-{}-{id}", std::process::id()));
    fs::create_dir(&path).unwrap();
    path
}
#[test]
fn only_main_and_strict_picture_arguments() {
    assert!(authorize("main", "main").is_ok());
    for (a, b) in [("main", "other"), ("child", "main"), ("map", "map")] {
        assert!(authorize(a, b).is_err());
    }
    assert!(input(&body(request())).is_ok());
    for key in [
        "path",
        "bytes",
        "url",
        "notes",
        "revision",
        "text",
        "png",
        "inventory",
    ] {
        let mut bad = request();
        bad[key] = json!("private");
        assert!(input(&body(bad)).is_err());
    }
    let mut bad = request();
    bad["source"]["private"] = json!(true);
    assert!(input(&body(bad)).is_err());
    let mut bad = request();
    bad["locale"] = json!({"es":null});
    assert!(input(&body(bad)).is_err());
    let mut bad = request();
    bad["previewItems"] = json!([["abc", 1]]);
    assert!(input(&body(bad)).is_err());
    let mut bad = request();
    bad["previewItems"] = json!([{"itemId":"a","count":1,"name":"supplied"}]);
    assert!(input(&body(bad)).is_err());
    assert!(input(&InvokeBody::Json(json!({"request":request(),"path":"no"}))).is_err());
    assert!(preview_id(&InvokeBody::Json(json!({"previewId":"p1","path":"no"}))).is_err());
    assert!(preview_id(&InvokeBody::Raw(vec![1, 2, 3])).is_err());
    assert_eq!(
        icon_path("Design: Olvian Sofa").unwrap(),
        "items/Design_Olvian_Sofa.png"
    );
    assert_eq!(
        icon_path("Nymphamaré's Song").unwrap(),
        "items/Nymphamarés_Song.png"
    );
    assert!(icon_path("../private").is_none());
}
#[test]
fn corrupt_or_oversize_source_is_only_read_never_repaired() {
    let dir = directory("bad");
    let file = dir.join(GATHERING_SESSIONS.name);
    fs::write(&file, b"{invalid").unwrap();
    let state = Pictures::default();
    let prepare = || {
        state.prepare(
            input(&body(request())).unwrap(),
            dir.clone(),
            Arc::new(|_| None),
        )
    };
    block_on(async {
        assert!(prepare().await.is_err());
        assert_eq!(fs::read(&file).unwrap(), b"{invalid");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let mut bytes = fixture(1);
        bytes.resize(MAX_LOG as usize + 1, b' ');
        fs::write(&file, bytes).unwrap();
        assert_eq!(prepare().await.err().unwrap(), LOG_TOO_LARGE);
        fs::remove_file(&file).unwrap();
        assert!(prepare().await.is_err());
    });
    fs::remove_dir(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn native_preview_and_atomic_save_are_identical_and_revalidated() {
    use PictureOutcome::*;
    let dir = directory("save");
    let log = dir.join(GATHERING_SESSIONS.name);
    let target = dir.join("existing.png");
    let sentinel = b"keep existing contents";
    fs::write(&target, sentinel).unwrap();
    fs::write(&log, fixture(4)).unwrap();
    let state = Pictures::default();
    let prepare = || {
        state.prepare(
            input(&body(request())).unwrap(),
            dir.clone(),
            Arc::new(|_| None),
        )
    };
    let save = |id: &str, path: Option<PathBuf>| {
        state.save(id.to_owned(), path, dir.clone(), Arc::new(|_| None))
    };
    block_on(async {
        let response = prepare().await.unwrap();
        let value = serde_json::to_value(&response).unwrap();
        assert_eq!(value.as_object().unwrap().len(), 4);
        let wire: PicturePreview = serde_json::from_value(value).unwrap();
        let id = wire.preview_id.as_str();
        assert_eq!(
            state
                .lock()
                .unwrap()
                .current
                .as_ref()
                .unwrap()
                .preview
                .png
                .as_ptr(),
            response.0.preview.png.as_ptr()
        );
        assert!(wire.description.as_str().contains("Piñón común"));
        assert!(wire.description.as_str().contains("Ámbar"));
        assert!(!wire.description.as_str().contains("tree"));
        assert_eq!(image::load_from_memory(&wire.png).unwrap().width(), 768);
        assert_eq!(save(id, None).await, Cancelled);
        assert_eq!(save(id, Some(dir.join("wrong.txt"))).await, Invalid);
        assert_eq!(
            save(id, Some(dir.join("missing").join("export.png"))).await,
            SaveFailed
        );
        assert_eq!(fs::read(&target).unwrap(), sentinel);
        use std::os::windows::fs::OpenOptionsExt;
        let locked = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&target)
            .unwrap();
        assert_eq!(save(id, Some(target.clone())).await, SaveFailed);
        drop(locked);
        assert_eq!(fs::read(&target).unwrap(), sentinel);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        assert_eq!(save(id, Some(target.clone())).await, Saved);
        assert_eq!(fs::read(&target).unwrap(), wire.png);
        assert_eq!(save(id, Some(target.clone())).await, Saved);
        let second = prepare().await.unwrap();
        let next = second.0.preview.preview_id.as_str();
        assert_ne!(id, next);
        state.dispose(id).unwrap();
        assert!(state.lock().unwrap().matching(next).is_some());
        assert!(state.publish(1, response.0.clone()).is_err());
        assert_eq!(save(id, Some(target.clone())).await, Stale);
        fs::write(&log, fixture(90)).unwrap();
        assert_eq!(save(next, Some(target.clone())).await, Stale);
        assert_eq!(fs::read(&target).unwrap(), wire.png);
        state.dispose(next).unwrap();
        assert!(state.lock().unwrap().current.is_none());
        let latest = prepare().await.unwrap();
        let key = latest.0.preview.preview_id.as_str().to_owned();
        drop(latest);
        Arc::get_mut(state.lock().unwrap().current.as_mut().unwrap())
            .unwrap()
            .expires = Instant::now();
        assert_eq!(save(&key, Some(target.clone())).await, Stale);
        assert_eq!(fs::read(&target).unwrap(), wire.png);
        state.clear();
        assert!(state.lock().unwrap().current.is_none());
    });
    fs::remove_file(target).unwrap();
    fs::remove_file(log).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[test]
fn clear_invalidates_pending_renders_and_excludes_new_ones_until_finished() {
    let state = Pictures::default();
    let pending = state.begin().unwrap();
    let first = state.clearing();
    let second = state.clearing();
    assert!(state.check(pending).is_err());
    assert!(state.begin().is_err());
    drop(first);
    assert!(state.begin().is_err());
    drop(second);
    assert!(state.begin().is_ok());
}

#[test]
fn description_keeps_one_quantity_and_no_dangling_multiplier() {
    let card = Card {
        category: "Alchemy".into(),
        title: "Alchemy".into(),
        locale: PictureLocale::En,
        recipe: false,
        rows: vec![
            super::super::Row {
                name: "Powder".into(),
                quantity: "× 9".into(),
                icon: None,
            },
            super::super::Row {
                name: "Other yields".into(),
                quantity: String::new(),
                icon: None,
            },
        ],
        details: vec![],
    };
    assert_eq!(description(&card), "Alchemy · Powder × 9 · Other yields");
}

#[cfg(windows)]
#[test]
fn packaged_recipe_and_timed_craft_use_the_same_offline_pipeline() {
    let dir = directory("catalog");
    let assets: Assets = Arc::new(|path| {
        fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../static")
                .join(path),
        )
        .ok()
    });
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/discord-session-sharing.json"
    ))
    .unwrap();
    let mut row = fixture["craftLog"][4].clone();
    row["recipeId"] = json!("clear_liquid_reagent");
    row["recipeName"] = json!("Clear Liquid Reagent");
    row["additionalOutputs"][0]["itemId"] = json!("Pure Powder Reagent");
    row["additionalOutputs"][0]["name"] = json!("Pure Powder Reagent");
    row["additionalOutputs"][1]["itemId"] = json!("Weeds");
    row["additionalOutputs"][1]["name"] = json!("Weeds");
    let log = dir.join(CRAFTING_LOG.name);
    fs::write(&log, serde_json::to_vec(&vec![row]).unwrap()).unwrap();
    let state = Pictures::default();
    block_on(async {
        for (label, src, width, expected) in [
            (
                "timed-alchemy",
                json!({"kind":"timedRecipe","category":"alchemy","recipeId":"clear_liquid_reagent","timerId":"timer-elixir"}),
                768,
                vec!["186", "19", "6", "Pure Powder Reagent", "Weeds"],
            ),
            (
                "beer",
                json!({"kind":"recipe","category":"cooking","recipeId":"beer"}),
                960,
                vec![
                    "Beer",
                    "Mineral Water",
                    "Sugar",
                    "Leavening Agent",
                    "Purified Water",
                ],
            ),
        ] {
            let mut value = request();
            value["source"] = src;
            value["locale"] = json!("en");
            let input = input(&body(value)).unwrap();
            let ready = state
                .prepare(input, dir.clone(), assets.clone())
                .await
                .unwrap();
            let preview = &ready.0.preview;
            for text in expected {
                assert!(
                    preview.description.as_str().contains(text),
                    "{label}: missing {text}"
                );
            }
            for private in [
                "9876543210",
                "timer-elixir",
                "craft-elixir",
                "2026-01",
                "mastery",
                "canCraft",
            ] {
                assert!(!preview.description.as_str().contains(private));
            }
            assert_eq!(
                image::load_from_memory(&preview.png).unwrap().width(),
                width
            );
            let path = dir.join(format!("{label}.png"));
            assert_eq!(
                state
                    .save(
                        preview.preview_id.as_str().into(),
                        Some(path.clone()),
                        dir.clone(),
                        assets.clone()
                    )
                    .await,
                PictureOutcome::Saved
            );
            assert_eq!(fs::read(&path).unwrap(), preview.png);
            if let Some(folder) = std::env::var_os("BDO_PICTURE_SAMPLE_DIR") {
                let dest = PathBuf::from(folder).join(format!("sample-{label}.png"));
                fs::write(dest, &preview.png).unwrap();
                println!(
                    "{label}: {} PNG bytes, {} JSON bytes",
                    preview.png.len(),
                    serde_json::to_vec(&ready).unwrap().len()
                );
            }
            fs::remove_file(path).unwrap();
            state.dispose(preview.preview_id.as_str()).unwrap();
        }
    });
    fs::remove_file(log).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn oversized_picture_can_be_reduced_inside_a_small_log() {
    let dir = directory("selection");
    let file = dir.join(GATHERING_SESSIONS.name);
    let mut log: Value = serde_json::from_slice(&fixture(1)).unwrap();
    log["history"][0]["items"] = Value::Array(
        (1..=80)
            .map(|id| {
                json!({
                    "itemId": format!("id-{id}"), "name": format!("Item {id}"), "count": id
                })
            })
            .collect(),
    );
    fs::write(&file, serde_json::to_vec(&log).unwrap()).unwrap();
    let state = Pictures::default();
    let prepare = |value| {
        state.prepare(
            input(&body(value)).unwrap(),
            dir.clone(),
            Arc::new(|_| None),
        )
    };
    block_on(async {
        assert_eq!(prepare(request()).await.err().unwrap(), TOO_LARGE);
        let mut selected = request();
        selected["previewItems"] = json!([{"itemId":"id-80","count":80}]);
        let ready = prepare(selected).await.unwrap();
        assert_eq!(ready.0.card.rows.len(), 1);
        assert_eq!(ready.0.card.rows[0].name, "Item 80");
        state.dispose(ready.0.preview.preview_id.as_str()).unwrap();
    });
    fs::remove_file(file).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn saved_activity_pictures_round_trip_without_changing_history() {
    let dir = directory("activities");
    let file = dir.join("saved.png");
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/discord-session-sharing.json"
    ))
    .unwrap();
    let items = (1..=9)
        .map(|id| {
            json!({
                "itemId": format!("missing-{id}"), "name": format!("Recorded {id}"), "count": id
            })
        })
        .collect::<Vec<_>>();
    let mut timer = fixtures["grinding"].clone();
    timer["loot"] = json!([]);
    let mut partial = fixtures["grinding"].clone();
    partial["loot"]
        .as_array_mut()
        .unwrap()
        .push(fixtures["hunting"]["loot"][0].clone());
    let mut finished = fixtures["legacyRoute"].clone();
    finished["legacy"] = json!(false);
    finished["durationSeconds"] = json!(180);
    finished["parleySpent"] = json!(4500);
    finished["trades"] = json!([
        {"id":"a","receiveItemId":"goods","receiveName":"Tea","qty":1},
        {"id":"b","receiveItemId":"goods","receiveName":"Tea","qty":2}
    ]);
    let gathering =
        json!({"version":1,"draft":null,"history":[{"id":"gather-untimed","items":items}]});
    let cases = [
        (5, gathering, 9),
        (6, fixtures["fishing"].clone(), 0),
        (7, json!([timer]), 0),
        (7, json!([partial]), 2),
        (8, json!([fixtures["hunting"]]), 1),
        (9, json!([fixtures["legacyRoute"]]), 0),
        (9, json!([finished]), 1),
    ];
    block_on(async {
        for (index, log, rows) in cases {
            let req = input(&body(fixtures["requests"][index].clone())).unwrap();
            let path = dir.join(history(&req.source).unwrap().name);
            let original = serde_json::to_vec(&log).unwrap();
            fs::write(&path, &original).unwrap();
            // Reopen using only the on-disk source and its stable ID.
            let state = Pictures::default();
            let ready = state
                .prepare(req, dir.clone(), Arc::new(|_| None))
                .await
                .unwrap();
            let card = &ready.0.card;
            assert_eq!(card.rows.len(), rows);
            match index {
                5 => assert_eq!(card.rows[8].name, "Recorded 9"),
                6 => assert!(card.details.iter().any(|d| d == "Plata 0")),
                7 => assert!(!card.details.iter().any(|d| d.starts_with("Silver"))),
                8 => assert_eq!(card.rows[0].quantity, "3"),
                9 if rows == 0 => assert_eq!(card.details, ["Total items 3", "Silver 9,000,000"]),
                9 => {
                    assert_eq!(card.rows[0].quantity, "3");
                    assert!(card.details.iter().any(|d| d == "Parley spent 4,500"));
                }
                _ => unreachable!(),
            }
            let preview = &ready.0.preview;
            assert_eq!(
                state
                    .save(
                        preview.preview_id.as_str().into(),
                        Some(file.clone()),
                        dir.clone(),
                        Arc::new(|_| None)
                    )
                    .await,
                PictureOutcome::Saved
            );
            assert_eq!(fs::read(&file).unwrap(), preview.png);
            assert_eq!(fs::read(&path).unwrap(), original);
            state.dispose(preview.preview_id.as_str()).unwrap();
            fs::remove_file(path).unwrap();
        }
    });
    fs::remove_file(file).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn five_categories_export_all_recipes_and_results_by_identity() {
    let dir = directory("crafting");
    let assets: Assets = Arc::new(|path| {
        fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../static")
                .join(path),
        )
        .ok()
    });
    let state = Pictures::default();
    let log = dir.join(CRAFTING_LOG.name);
    let path = dir.join("verified.png");
    let mut exported = 0;
    block_on(async {
        for (category, recipe, locale) in [
            ("cooking", "beer", "en"),
            ("alchemy", "clear_liquid_reagent", "es"),
            ("draughts", "adaptation_draught", "en"),
            ("processing", "heating_melted_iron_shard", "es"),
            ("furniture", "velian_handcrafted_dining_table", "en"),
            ("alchemy", "perfume_of_deep_sea", "en"),
        ] {
            let Some(data) = assets(&format!("data/recipes/{category}.json")) else {
                assert!(matches!(category, "processing" | "furniture"));
                continue;
            };
            let catalog: Value = serde_json::from_slice(&data).unwrap();
            let entry = catalog["recipes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == recipe)
                .unwrap();
            let source_id = if recipe == "perfume_of_deep_sea" {
                "elixir_of_deep_sea"
            } else {
                recipe
            };
            let saved_category = if category == "draughts" {
                "Draught"
            } else {
                category
            };
            let bytes=serde_json::to_vec(&json!([{"id":"selected","recipeId":source_id,"recipeName":entry["name"],"category":saved_category,"yielded":123,"mastery":100,"canCraft":3,"crafted":4,"timestamp":"2026-12-20","additionalOutputs":[{"itemId":"salt","name":"Salt","count":1}]}])).unwrap();
            fs::write(&log, &bytes).unwrap();
            for source in [
                json!({"kind":"recipe","recipeId":recipe,"category":category}),
                json!({"kind":"craft","recipeId":recipe,"category":category,"entryId":"selected"}),
            ] {
                let mut value = request();
                value["source"] = source;
                value["locale"] = json!(locale);
                let mut req = input(&body(value)).unwrap();
                let result = matches!(req.source, PictureSource::Craft { .. });
                if result {
                    req.preview_items =
                        Some(serde_json::from_value(json!([{"itemId":"salt","count":7}])).unwrap());
                }
                let ready = state
                    .prepare(req, dir.clone(), assets.clone())
                    .await
                    .unwrap();
                if result {
                    assert_eq!(ready.0.card.rows[0].quantity, "123");
                    assert_eq!(ready.0.card.rows[1].quantity, "7");
                    assert!(ready.0.card.details.is_empty());
                }
                let preview = &ready.0.preview;
                assert_eq!(
                    state
                        .save(
                            preview.preview_id.as_str().into(),
                            Some(path.clone()),
                            dir.clone(),
                            assets.clone()
                        )
                        .await,
                    PictureOutcome::Saved
                );
                assert_eq!(fs::read(&path).unwrap(), preview.png);
                assert_eq!(fs::read(&log).unwrap(), bytes);
                state.dispose(preview.preview_id.as_str()).unwrap();
                exported += 1;
            }
        }
    });
    println!("{exported} recipe and result previews saved without history changes");
    fs::remove_file(path).unwrap();
    fs::remove_file(log).unwrap();
    fs::remove_dir(dir).unwrap();
}
