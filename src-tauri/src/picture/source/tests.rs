use super::*;
use serde_json::{json, Value};
use std::{cell::Cell, path::Path, time::Instant};

fn request(source: Value, locale: &str) -> PictureRequest {
    serde_json::from_value(json!({
        "source": source, "locale": locale, "includeLocation": false, "includeSilver": false
    }))
    .unwrap()
}

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../tests/fixtures/discord-session-sharing.json"
    ))
    .unwrap()
}

fn saved(request: &PictureRequest, value: &Value) -> Result<Card, String> {
    resolve(request, Some(&serde_json::to_vec(value).unwrap()), &|_| {
        None
    })
}

fn quantities(card: &Card) -> Vec<&str> {
    card.rows.iter().map(|row| row.quantity.as_str()).collect()
}

#[test]
fn shared_saved_sources_and_default_privacy() {
    let data = fixture();
    let logs = [
        data["craftLog"].clone(),
        data["craftLog"].clone(),
        data["craftLog"].clone(),
        data["craftLog"].clone(),
        data["craftLog"].clone(),
        data["gathering"].clone(),
        data["fishing"].clone(),
        json!([data["grinding"]]),
        json!([data["hunting"]]),
        json!([data["legacyRoute"]]),
    ];
    let expected = [
        vec!["150"],
        vec!["186", "19", "6"],
        vec!["1"],
        vec!["4"],
        vec!["1"],
        vec!["2", "1"],
        vec![],
        vec!["12"],
        vec!["3"],
        vec![],
    ];
    for ((request, log), expected) in data["requests"]
        .as_array()
        .unwrap()
        .iter()
        .zip(logs)
        .zip(expected)
    {
        let mut request: PictureRequest = serde_json::from_value(request.clone()).unwrap();
        request.include_location = false;
        request.include_silver = false;
        request.preview_items = None;
        let card = saved(&request, &log).unwrap();
        assert_eq!(quantities(&card), expected);
        assert!(!card.recipe);
        let display = format!("{card:?}");
        for forbidden in [
            "2026-",
            "9876543210",
            "Silver",
            "Plata",
            "Saved spot",
            "fixture-",
            "craft-beer",
        ] {
            assert!(!display.contains(forbidden), "{display}");
        }
    }
}

#[test]
fn timed_crafts_group_by_exact_id_and_omit_interrupted_time() {
    let data = fixture();
    let timed: PictureRequest = serde_json::from_value(data["timedRequest"].clone()).unwrap();
    let card = saved(&timed, &data["craftLog"]).unwrap();
    assert_eq!(quantities(&card), ["245"]);
    assert!(card.details.iter().any(|text| text.contains("12:06")));
    let mut partially_undone = data["craftLog"].clone();
    partially_undone.as_array_mut().unwrap().remove(2);
    let card = saved(&timed, &partially_undone).unwrap();
    assert_eq!(quantities(&card), ["150"]);
    assert!(card.details.is_empty());
    partially_undone[1]["timing"]
        .as_object_mut()
        .unwrap()
        .remove("final");
    assert!(saved(&timed, &partially_undone).is_err());
    let legacy = request(
        json!({"kind":"craft", "category":"cooking", "recipeId":"old-recipe", "entryId":"craft-legacy"}),
        "en",
    );
    assert_eq!(
        saved(&legacy, &data["craftLog"]).unwrap().title,
        "Saved recipe name"
    );
}

#[test]
fn temporary_edits_require_known_ids_and_keep_the_primary() {
    let data = fixture();
    let mut value = data["requests"][1].clone();
    value["previewItems"] = json!([
        {"itemId":"life-elixir","count":1},
        {"itemId":"elixir-strong","count":9},
        {"itemId":"barley","count":3}
    ]);
    let mock = |path: &str| {
        match path {
        "data/recipes/cooking.json" => Some(br#"{"version":1,"category":"cooking","recipes":[{"id":"beer","name":"Beer","category":"cooking","ingredients":[{"itemId":"Barley","amount":2},{"itemId":"Starch","amount":1}]}]}"#.to_vec()),
        "data/items/item-ids.json" => Some(br#"{"groups":{"starch":{"members":["barley"]}}}"#.to_vec()),
        _ => None,
    }
    };
    let bytes = serde_json::to_vec(&data["craftLog"]).unwrap();
    let request = serde_json::from_value(value.clone()).unwrap();
    let card = resolve(&request, Some(&bytes), &mock).unwrap();
    assert_eq!(quantities(&card), ["186", "9", "3"]);
    assert_eq!(card.rows[2].name, "Barley");
    for id in ["starch", "unexpected-id", "Barley"] {
        value["previewItems"][2]["itemId"] = json!(id);
        let request = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(resolve(&request, Some(&bytes), &mock), Err(INVALID.into()));
    }
}

#[test]
fn opted_in_location_and_silver_keep_zero_and_drop_partial_prices() {
    let data = fixture();
    let fish: PictureRequest = serde_json::from_value(data["requests"][6].clone()).unwrap();
    let card = saved(&fish, &data["fishing"]).unwrap();
    assert!(card.details.iter().any(|text| text == "Plata 0"));
    let grind: PictureRequest = serde_json::from_value(data["requests"][7].clone()).unwrap();
    let mut loot = data["grinding"].clone();
    let duplicate = loot["loot"][0].clone();
    loot["loot"].as_array_mut().unwrap().push(duplicate);
    let card = saved(&grind, &json!([loot])).unwrap();
    assert_eq!(quantities(&card), ["24"]);
    assert!(card.details.iter().any(|value| value == "Saved spot"));
    assert!(card.details.iter().any(|value| value == "Silver 480"));
    loot["loot"][1].as_object_mut().unwrap().remove("value");
    let card = saved(&grind, &json!([loot])).unwrap();
    assert!(!card.details.iter().any(|text| text.starts_with("Silver")));
    loot["loot"][0]["count"] = json!(9_007_199_254_740_991_u64);
    assert!(saved(&grind, &json!([loot])).is_err());
    assert!(saved(&grind, &json!([loot, loot])).is_err());
}

#[test]
fn barter_uses_receipts_without_route_metadata() {
    let mut request = request(json!({"kind":"barter","entryId":"route"}), "en");
    request.include_location = true;
    request.include_silver = true;
    let data = json!([{
        "id":"route", "durationSeconds":12, "totalQty":6, "totalSilver":100, "parleySpent":55,
        "label":"Private route", "visitedNodeIds":["Private island"], "date":"2026-01-03",
        "trades":[
            {"id":"a","receiveItemId":"good","receiveName":"Good","qty":2},
            {"id":"b","receiveItemId":"good","receiveName":"Historical name","qty":3},
            {"id":"c","receiveName":"Good","qty":1}
        ]
    }]);
    let card = saved(&request, &data).unwrap();
    assert_eq!(quantities(&card), ["5", "1"]);
    assert_eq!(card.rows[0].name, card.rows[1].name);
    assert!(card.details.iter().any(|text| text == "Silver 100"));
    assert!(!format!("{card:?}").contains("Private"));
    request.preview_items =
        Some(serde_json::from_value(json!([{"itemId":"trade:c","count":2}])).unwrap());
    let card = saved(&request, &data).unwrap();
    assert_eq!(quantities(&card), ["2"]);
    assert!(card.details.iter().any(|text| text == "Total items 2"));
    assert!(!card.details.iter().any(|text| text.starts_with("Silver")));
}

#[test]
fn recipe_alternatives_ranges_workshops_and_missing_catalog() {
    let mut request = request(
        json!({"kind":"recipe", "category":"furniture","recipeId":"first"}),
        "es",
    );
    let mock = |path: &str| {
        match path {
        "data/recipes/furniture.json" => Some(br#"{"version":1,"category":"furniture",
            "items":[{"id":"wood","name":"Wood","nameEs":"Madera"}],
            "workshops":[{"id":"house-a","type":"specialty","label":"Florin","house":"Private"},
                         {"id":"house-b","type":"specialty","label":"Florin"}],
            "recipes":[{"id":"first","name":"Chair","nameEs":"Silla","category":"furniture",
                "craftedAt":[{"workshop":"house-a","level":4},{"workshop":"house-b","level":4}],
                "outputAmount":1,"outputAmountMax":2,
                "ingredients":[{"itemId":"wood","amount":1},{"itemId":"wood","amount":2},{"itemId":"Base","amount":8,
                    "alternatives":["Legacy",{"itemId":"A","amount":2},{"itemId":"a","amount":9},{"itemId":"B","amount":3},
                    {"itemId":"C","amount":4},{"itemId":"D","amount":5},{"itemId":"E","amount":6}]}],
                "byproducts":[{"itemId":"Extra","amount":1,"amountMax":3}]}]}"#.to_vec()),
        _ => None,
    }
    };
    let card = resolve(&request, None, &mock).unwrap();
    assert_eq!(card.title, "Silla");
    assert_eq!(card.rows[0].name, "Madera");
    assert_eq!(
        quantities(&card),
        ["3", "8", "2", "3", "4", "5", "+1", "1–3"]
    );
    assert_eq!(
        card.details
            .iter()
            .filter(|label| label.contains("Florin"))
            .count(),
        1
    );
    assert!(!format!("{card:?}").contains("house-a"));
    assert_eq!(resolve(&request, None, &|_| None), Err(UNAVAILABLE.into()));
    request.preview_items = Some(vec![]);
    assert_eq!(resolve(&request, None, &mock), Err(INVALID.into()));
}

#[test]
fn shipping_catalogs_resolve_every_recipe_and_reuse_index() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../static");
    let reads = Cell::new(0);
    let asset = |path: &str| {
        reads.set(reads.get() + 1);
        std::fs::read(root.join(path)).ok()
    };
    let catalogs = catalog::Catalogs::default();
    let mut count = 0;
    for category in ["cooking", "alchemy", "draughts", "processing", "furniture"] {
        let path = format!("data/recipes/{category}.json");
        let Some(bytes) = asset(&path) else {
            assert!(matches!(category, "furniture" | "processing"));
            continue;
        };
        let file: Value = serde_json::from_slice(&bytes).unwrap();
        let mut recipes = file["recipes"].as_array().unwrap().iter();
        let Some(first) = recipes.next() else {
            continue;
        };
        let req = request(
            json!({"kind":"recipe", "category":category,"recipeId":first["id"]}),
            "es",
        );
        let start = Instant::now();
        let card = resolve_with(&req, None, &catalogs, &asset)
            .unwrap_or_else(|error| panic!("{category}: {error}"));
        let cold = start.elapsed();
        let before_warm = reads.get();
        let start = Instant::now();
        assert_eq!(resolve_with(&req, None, &catalogs, &asset).unwrap(), card);
        let warm = start.elapsed();
        assert_eq!(reads.get(), before_warm);
        println!("{category}: cold {cold:?}, warm {warm:?}");
        count += 1;
        for recipe in recipes {
            let req = request(
                json!({"kind":"recipe", "category":category,"recipeId":recipe["id"]}),
                "en",
            );
            let card = resolve_with(&req, None, &catalogs, &asset)
                .unwrap_or_else(|err| panic!("{category} {} {err}", recipe["id"]));
            assert!(!card.rows.is_empty());
            count += 1;
        }
    }
    assert!(count > 1_000);
    println!("{count} packaged recipes verified");
}

#[test]
fn large_numbers_are_grouped_by_language() {
    let data = json!([{
        "id":"route", "durationSeconds":12, "totalQty":12_345, "totalSilver":2_940_000,
        "parleySpent":8_000,
        "trades":[
            {"id":"a","receiveItemId":"good","receiveName":"Good","qty":12_000},
            {"id":"b","receiveItemId":"small","receiveName":"Small","qty":345}
        ]
    }]);
    for (locale, details, rows) in [
        (
            "en",
            [
                "Duration 0:12",
                "Total items 12,345",
                "Silver 2,940,000",
                "Parley spent 8,000",
            ],
            ["12,000", "345"],
        ),
        (
            "es",
            [
                "Duración 0:12",
                "Total de objetos 12.345",
                "Plata 2.940.000",
                "Parley usado 8.000",
            ],
            ["12.000", "345"],
        ),
    ] {
        let mut request = request(json!({"kind":"barter","entryId":"route"}), locale);
        request.include_silver = true;
        let card = saved(&request, &data).unwrap();
        assert_eq!(card.details, details);
        assert_eq!(quantities(&card), rows);
    }
    let mock = |path: &str| {
        (path == "data/recipes/processing.json").then(|| {
            br#"{"version":1,"category":"processing","recipes":[{"id":"bulk","name":"Bulk",
                "category":"processing","outputAmount":1500,"outputAmountMax":2500,
                "ingredients":[{"itemId":"Ore","amount":1000,
                    "alternatives":[{"itemId":"Coal","amount":20000}]}],
                "byproducts":[{"itemId":"Dust","amount":999,"amountMax":1000}]}]}"#
                .to_vec()
        })
    };
    for (locale, output, rows) in [
        ("en", "1,500–2,500", ["1,000", "20,000", "999–1,000"]),
        ("es", "1.500–2.500", ["1.000", "20.000", "999–1.000"]),
    ] {
        let request = request(
            json!({"kind":"recipe","category":"processing","recipeId":"bulk"}),
            locale,
        );
        let card = resolve(&request, None, &mock).unwrap();
        assert_eq!(quantities(&card), rows);
        assert!(
            card.details.iter().any(|text| text.contains(output)),
            "{:?}",
            card.details
        );
    }
}

#[test]
fn every_named_fish_has_its_shipped_picture() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../static");
    let asset = |path: &str| std::fs::read(root.join(path)).ok();
    // The session store keeps the English name in both languages.
    let data = json!({"version":1,"draft":null,"history":[{
        "id":"fish", "startedAtMs":1_800_000_000_000_u64, "endedAtMs":1_800_000_008_000_u64,
        "elapsedMs":8_000, "catches":[
            {"fishId":8201,"name":"Mudskipper","count":1},
            {"fishId":8452,"name":"Coelacanth","count":1},
            {"fishId":8473,"name":"Yellow Corvina","count":1},
            {"fishId":99_999_999,"name":"Not a shipped fish","count":1},
            {"fishId":null,"name":"Other fish","count":1}
        ]
    }]});
    let request = request(json!({"kind":"fishing","entryId":"fish"}), "es");
    let card = resolve(&request, Some(&serde_json::to_vec(&data).unwrap()), &asset).unwrap();
    let pictures = card
        .rows
        .iter()
        .map(|row| {
            row.icon
                .as_deref()
                .and_then(super::super::service::icon_path)
                .filter(|path| asset(path).is_some())
        })
        .collect::<Vec<_>>();
    assert_eq!(
        pictures,
        [
            Some("items/Mudskipper.png".to_owned()),
            Some("items/Coelacanth.png".to_owned()),
            Some("items/Yellow_Corvina_8473.png".to_owned()),
            None,
            None,
        ]
    );
}

#[test]
fn large_history_selection_and_new_correction_probe() {
    if std::env::var_os("BDO_PICTURE_SAMPLE_DIR").is_none() {
        return;
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../static");
    let asset = |p: &str| std::fs::read(root.join(p)).ok();
    let mut history = Vec::new();
    for i in 0..10000 {
        history.push(json!({"id":format!("entry-{i}"),"category":"cooking","recipeId":"beer","recipeName":"Beer","yielded":i+1,"mastery":1,"privateNotes":"INTERNAL".repeat(32),"crafted":12,"timestamp":"2026-01-03T10:00:00Z"}));
    }
    let bytes = serde_json::to_vec(&history).unwrap();
    drop(history);
    let mut req = request(
        json!({"kind":"craft","category":"cooking","recipeId":"beer","entryId":"entry-9999"}),
        "en",
    );
    let catalogs = catalog::Catalogs::default();
    for correction in [false, true] {
        if correction {
            req.preview_items =
                Some(serde_json::from_value(json!([{"itemId":"barley","count":1}])).unwrap());
        }
        let mut timings = vec![];
        for _ in 0..8 {
            let start = Instant::now();
            let card = resolve_with(&req, Some(&bytes), &catalogs, &asset).unwrap();
            timings.push(start.elapsed());
            assert_eq!(card.rows.len(), if correction { 2 } else { 1 });
            assert_eq!(card.rows[0].quantity, "10,000");
            assert!(!format!("{card:?}").contains("INTERNAL"));
        }
        println!(
            "{}-byte history correction={correction} {timings:?}",
            bytes.len()
        );
    }
}

#[test]
fn single_craft_duration_excludes_other_timer_rows_in_either_order() {
    let data = fixture();
    let mut row = data["craftLog"][4].clone();
    let req = request(
        json!({"kind":"craft","category":"alchemy","recipeId":"life-elixir","entryId":"craft-elixir"}),
        "en",
    );
    assert_eq!(
        saved(&req, &json!([row])).unwrap().details,
        ["Duration 12:06"]
    );
    let mut mixed = row.clone();
    mixed["recipeId"] = json!("different");
    mixed["id"] = json!("second");
    for rows in [json!([row, mixed]), json!([mixed, row])] {
        assert!(saved(&req, &rows).unwrap().details.is_empty());
    }
    assert!(saved(&req, &json!([row, row])).is_err());
    row["id"] = json!("missing");
    assert!(saved(&req, &json!([row])).is_err());
}
