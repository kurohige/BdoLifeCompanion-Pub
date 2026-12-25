use super::*;
use crate::{
    validate_crafting_sharing_fields, CraftingSession, GrindingSession, HuntingSession,
    RouteLogEntry,
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../tests/fixtures/discord-session-sharing.json"
    ))
    .unwrap()
}

fn round_trip<T: DeserializeOwned + Serialize>(value: &Value) -> T {
    let model: T = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(&model).unwrap(), *value);
    model
}

#[test]
fn all_activity_requests_and_picture_wire_records_round_trip() {
    let fixture = fixture();
    let requests: Vec<PictureRequest> = round_trip(&fixture["requests"]);
    assert_eq!(requests.len(), 10);
    round_trip::<PictureRequest>(&fixture["recipeRequest"]);
    round_trip::<PictureRequest>(&fixture["timedRequest"]);
    assert!(round_trip::<RecipeClock>(&fixture["mixedClock"]).mixed);
    assert_eq!(
        round_trip::<PicturePreview>(&fixture["preview"]).png[0],
        137
    );
    round_trip::<Vec<SharingChannel>>(&fixture["channels"]);
    round_trip::<SendChoice>(&fixture["choice"]);
    round_trip::<SendAuthorization>(&fixture["authorization"]);
    round_trip::<Vec<PictureOutcome>>(&fixture["outcomes"]);
    assert!(serde_json::from_value::<PictureOutcome>(json!("unknown")).is_err());
}

#[test]
fn rejects_unknown_variants_fields_identities_and_bad_wire_bytes() {
    let fixture = fixture();
    for request in fixture["invalidRequests"].as_array().unwrap() {
        assert!(
            serde_json::from_value::<PictureRequest>(request.clone()).is_err(),
            "{request}"
        );
    }
    let preview = &fixture["preview"];
    for bytes in [json!([256]), json!([1.5]), json!([-1]), json!([])] {
        let mut invalid = preview.clone();
        invalid["png"] = bytes;
        assert!(serde_json::from_value::<PicturePreview>(invalid).is_err());
    }
}

#[test]
fn preserves_legacy_records_and_separate_craft_yields() {
    let fixture = fixture();
    let rows: Vec<CraftingSession> = round_trip(&fixture["craftLog"]);
    validate_crafting_sharing_fields(&rows).unwrap();
    assert!(rows[0].timing.is_none());
    assert!(rows[0].additional_outputs.is_none());
    assert!(rows[3].timing.as_ref().unwrap().finished.is_none());
    assert_eq!(rows[4].yielded, 186);
    let extras = rows[4].additional_outputs.as_ref().unwrap();
    assert_eq!(
        extras
            .iter()
            .map(|item| item.count.get())
            .collect::<Vec<_>>(),
        [19, 6]
    );
    validate_crafting_sharing_fields(&rows[2..]).unwrap();
    let route = round_trip::<RouteLogEntry>(&fixture["legacyRoute"]);
    assert_eq!(route.legacy, Some(true));
    assert!(route.trades.is_empty());
    let grinding = round_trip::<GrindingSession>(&fixture["grinding"]);
    assert_eq!(grinding.loot[0].count, 12);
    let hunting = round_trip::<HuntingSession>(&fixture["hunting"]);
    assert_eq!(hunting.duration_seconds, 0);
}

#[test]
fn rejects_malformed_and_duplicate_craft_outputs_and_bad_timer_associations() {
    let fixture = fixture();
    let row = &fixture["craftLog"][4];
    for count in fixture["invalidCounts"].as_array().unwrap() {
        let mut invalid = row.clone();
        invalid["additionalOutputs"][0]["count"] = count.clone();
        assert!(
            serde_json::from_value::<CraftingSession>(invalid).is_err(),
            "{count}"
        );
    }
    let mut invalid = row.clone();
    invalid["additionalOutputs"][1]["itemId"] = invalid["additionalOutputs"][0]["itemId"].clone();
    assert!(serde_json::from_value::<CraftingSession>(invalid).is_err());
    let mut rows: Vec<CraftingSession> =
        serde_json::from_value(fixture["craftLog"].clone()).unwrap();
    rows.push(rows[1].clone());
    assert!(validate_crafting_sharing_fields(&rows).is_err());
    rows.pop();
    rows[2].recipe_id = "different-recipe".into();
    assert!(validate_crafting_sharing_fields(&rows).is_err());
    rows[2].recipe_id = rows[1].recipe_id.clone();
    rows[2].yielded = 96;
    assert!(validate_crafting_sharing_fields(&rows).is_err());
    rows[2].yielded = 95;
    let mut output =
        serde_json::from_value::<RecordedOutput>(row["additionalOutputs"][0].clone()).unwrap();
    output.count = Positive::try_from(MAX_SESSION_INTEGER).unwrap();
    rows[1].additional_outputs = Some(vec![output.clone()]);
    rows[2].additional_outputs = Some(vec![output]);
    assert!(validate_crafting_sharing_fields(&rows).is_err());
}

#[test]
fn manual_files_preserve_zero_missing_names_and_valid_recovery_metadata() {
    let fixture = fixture();
    let gathering: GatheringFile = round_trip(&fixture["gathering"]);
    assert_eq!(gathering.draft.unwrap().state, RecordingState::Running);
    assert!(gathering.history[0].elapsed_ms.is_none());
    assert_eq!(
        gathering.history[0].items[0].name,
        gathering.history[0].items[1].name
    );
    assert_eq!(gathering.history[1].elapsed_ms.unwrap().get(), 0);
    let fishing: FishingFile = round_trip(&fixture["fishing"]);
    let draft = fishing.draft.unwrap();
    assert_eq!(draft.checkpoint_at_ms.get(), 1_800_000_062_000);
    assert_eq!(draft.result.catches[0].fish_id, None);
    assert!(fishing.history[0].result.catches.is_empty());
    assert_eq!(fishing.history[0].result.silver_received.unwrap().get(), 0);
    assert!(fishing.history[1].result.silver_received.is_none());
    let empty = json!({"version": 1, "draft": null, "history": []});
    round_trip::<GatheringFile>(&empty);
    round_trip::<FishingFile>(&empty);
}

#[test]
fn rejects_invalid_versions_id_collisions_missing_fields_and_unsafe_totals() {
    let fixture = fixture();
    for key in ["fishing", "gathering"] {
        let accepts = |file: Value| {
            if key == "fishing" {
                serde_json::from_value::<FishingFile>(file).is_ok()
            } else {
                serde_json::from_value::<GatheringFile>(file).is_ok()
            }
        };
        let mut invalid = fixture[key].clone();
        invalid["version"] = json!(2);
        assert!(!accepts(invalid));
        let mut invalid = fixture[key].clone();
        invalid["draft"]["id"] = invalid["history"][0]["id"].clone();
        assert!(!accepts(invalid));
        let mut invalid = fixture[key].clone();
        invalid["history"][1]["id"] = invalid["history"][0]["id"].clone();
        assert!(!accepts(invalid));
        let mut invalid = fixture[key].clone();
        invalid.as_object_mut().unwrap().remove("draft");
        assert!(!accepts(invalid));
    }
    let mut gathering = fixture["gathering"].clone();
    gathering["history"][0]["items"][0]["count"] = json!(MAX_SESSION_INTEGER);
    assert!(serde_json::from_value::<GatheringFile>(gathering).is_err());
    let mut gathering = fixture["gathering"].clone();
    gathering["draft"]
        .as_object_mut()
        .unwrap()
        .remove("elapsedMs");
    assert!(serde_json::from_value::<GatheringFile>(gathering).is_err());
    let mut fishing = fixture["fishing"].clone();
    fishing["draft"]["catches"][0]["count"] = json!(MAX_SESSION_INTEGER);
    fishing["draft"]["catches"]
        .as_array_mut()
        .unwrap()
        .push(json!({"fishId": 2, "name": "Second fish", "count": 1}));
    assert!(serde_json::from_value::<FishingFile>(fishing).is_err());
    let mut fishing = fixture["fishing"].clone();
    fishing["draft"]["catches"][0]
        .as_object_mut()
        .unwrap()
        .remove("fishId");
    assert!(serde_json::from_value::<FishingFile>(fishing).is_err());
    let mut fishing = fixture["fishing"].clone();
    fishing["draft"]["unknown"] = json!(true);
    assert!(serde_json::from_value::<FishingFile>(fishing).is_err());
    assert_eq!(
        checked_session_sum([MAX_SESSION_INTEGER, 0]),
        Ok(MAX_SESSION_INTEGER)
    );
    assert!(checked_session_sum([MAX_SESSION_INTEGER, 1]).is_err());
    assert!(checked_session_sum([u64::MAX, 1]).is_err());
}
