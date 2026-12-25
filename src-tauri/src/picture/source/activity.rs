use crate::session_sharing::{
    additional_outputs, checked_session_sum, optional, FishingFile, GatheringFile, NonBlank,
    NonNegative, Positive, PreviewItem, RecipeTiming, RecordedOutput, SessionInteger,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

use super::{
    catalog::{named_icon, Catalogs},
    category_key, category_label, grouped, local, Asset, Card, CraftKind, PictureLocale,
    PictureRequest, PictureSource, Projection, Row, INVALID, UNAVAILABLE,
};

struct Item {
    id: String,
    name: String,
    count: u64,
    icon_id: Option<String>,
}

impl Item {
    fn new(id: String, name: String, count: u64) -> Self {
        Self {
            icon_id: Some(id.clone()),
            id,
            name,
            count,
        }
    }

    fn recorded(output: RecordedOutput) -> Self {
        Self::new(
            output.item_id.as_str().into(),
            output.name.as_str().into(),
            output.count.get(),
        )
    }
}

#[derive(Default)]
struct Activity {
    items: Vec<Item>,
    elapsed: Option<u64>,
    total: Option<u64>,
    location: Option<String>,
    silver: Option<u64>,
    parley: Option<u64>,
}

impl Activity {
    fn card(
        self,
        locale: PictureLocale,
        category: &str,
        title: &str,
        catalogs: &Catalogs,
        asset: &Asset<'_>,
    ) -> Card {
        let mut details = Vec::new();
        if let Some(ms) = self.elapsed {
            let seconds = ms / 1_000;
            let (hours, minutes, seconds) = (seconds / 3_600, seconds / 60 % 60, seconds % 60);
            let time = if hours > 0 {
                format!("{hours}:{minutes:02}:{seconds:02}")
            } else {
                format!("{minutes}:{seconds:02}")
            };
            details.push(format!("{} {time}", local(locale, "Duration", "Duración")));
        }
        for (value, label) in [
            (self.total, local(locale, "Total items", "Total de objetos")),
            (self.silver, local(locale, "Silver", "Plata")),
            (self.parley, local(locale, "Parley spent", "Parley usado")),
        ] {
            if let Some(value) = value {
                details.push(format!("{label} {}", grouped(locale, value)));
            }
        }
        if let Some(location) = self.location {
            details.push(location);
        }
        let rows = self
            .items
            .into_iter()
            .map(|item| Row {
                icon: item.icon_id.as_deref().and_then(|id| {
                    catalogs
                        .icon(id, asset)
                        .or_else(|| named_icon(id, &item.name, asset))
                }),
                name: item.name,
                quantity: grouped(locale, item.count),
            })
            .collect();
        Card {
            locale,
            category: category.into(),
            title: title.into(),
            details,
            rows,
            recipe: false,
        }
    }
}

pub(super) fn project(
    request: &PictureRequest,
    source: &PictureSource,
    saved: &[u8],
    catalogs: &Catalogs,
    asset: &Asset<'_>,
) -> Projection<Card> {
    let locale = request.locale;
    let edits = request.preview_items.as_deref();
    let (category, activity) = match source {
        PictureSource::Craft {
            category,
            recipe_id,
            entry_id,
        } => {
            return craft(
                saved,
                *category,
                recipe_id.as_str(),
                CraftSelection::Entry(entry_id.as_str()),
                request,
                catalogs,
                asset,
            );
        }
        PictureSource::TimedRecipe {
            category,
            recipe_id,
            timer_id,
        } => {
            return craft(
                saved,
                *category,
                recipe_id.as_str(),
                CraftSelection::Timer(timer_id.as_str()),
                request,
                catalogs,
                asset,
            );
        }
        PictureSource::Gathering { entry_id } => {
            let file: GatheringFile = parse(saved)?;
            let entry = file
                .history
                .into_iter()
                .find(|row| row.id == *entry_id)
                .ok_or(UNAVAILABLE)?;
            let mut items = entry
                .items
                .into_iter()
                .map(Item::recorded)
                .collect::<Vec<_>>();
            edit(&mut items, edits, 0)?;
            if items.is_empty() {
                return Err(INVALID);
            }
            (
                local(locale, "Gathering", "Recolección"),
                Activity {
                    items,
                    elapsed: entry.elapsed_ms.map(NonNegative::get),
                    ..Activity::default()
                },
            )
        }
        PictureSource::Fishing { entry_id } => (
            local(locale, "Fishing", "Pesca"),
            fishing(saved, entry_id, request)?,
        ),
        PictureSource::Grinding { entry_id } => (
            local(locale, "Grinding", "Farmeo"),
            loot(saved, entry_id, request)?,
        ),
        PictureSource::Hunting { entry_id } => (
            local(locale, "Hunting", "Caza"),
            loot(saved, entry_id, request)?,
        ),
        PictureSource::Barter { entry_id } => (
            local(locale, "Bartering", "Trueque"),
            barter(saved, entry_id, request)?,
        ),
        PictureSource::Recipe { .. } => return Err(INVALID),
    };
    Ok(activity.card(
        locale,
        category,
        local(locale, "Session recap", "Resumen de sesión"),
        catalogs,
        asset,
    ))
}

fn parse<T: DeserializeOwned>(saved: &[u8]) -> Projection<T> {
    serde_json::from_slice(saved).map_err(|_| INVALID)
}

// Only retain the selected rows. In particular, never build a JSON tree of a
// player's entire history (including unrelated notes and equipment).
fn scan<T: DeserializeOwned>(saved: &[u8], visit: impl FnMut(T)) -> Projection<()> {
    use serde::de::{Deserializer, SeqAccess, Visitor};
    struct Rows<F, T>(F, std::marker::PhantomData<T>);
    impl<'de, T: DeserializeOwned, F: FnMut(T)> Visitor<'de> for Rows<F, T> {
        type Value = ();
        fn expecting(&self, fmt: &mut std::fmt::Formatter) -> std::fmt::Result {
            fmt.write_str("history array")
        }
        fn visit_seq<A: SeqAccess<'de>>(mut self, mut seq: A) -> Result<(), A::Error> {
            while let Some(row) = seq.next_element()? {
                (self.0)(row)
            }
            Ok(())
        }
    }
    let mut json = serde_json::Deserializer::from_slice(saved);
    json.deserialize_seq(Rows(visit, std::marker::PhantomData::<T>))
        .map_err(|_| INVALID)?;
    json.end().map_err(|_| INVALID)
}
fn selected<T: DeserializeOwned>(saved: &[u8], id: &str) -> Projection<T> {
    let mut found = None;
    let mut duplicate = false;
    scan(saved, |row: Value| {
        if row["id"].as_str() == Some(id) && found.replace(row).is_some() {
            duplicate = true
        }
    })?;
    if duplicate {
        return Err(INVALID);
    }
    serde_json::from_value(found.ok_or(UNAVAILABLE)?).map_err(|_| INVALID)
}

fn edit(items: &mut Vec<Item>, edits: Option<&[PreviewItem]>, protected: usize) -> Projection<()> {
    let Some(edits) = edits else {
        return Ok(());
    };
    let counts = edits
        .iter()
        .map(|edit| (edit.item_id.as_str(), edit.count.get()))
        .collect::<HashMap<_, _>>();
    let known = items
        .iter()
        .map(|item| item.id.as_str())
        .collect::<HashSet<_>>();
    if counts.len() != edits.len() || counts.keys().any(|id| !known.contains(id)) {
        return Err(INVALID);
    }
    let mut index = 0;
    items.retain_mut(|item| {
        let keep = if index < protected {
            true
        } else if let Some(&count) = counts.get(item.id.as_str()) {
            item.count = count;
            true
        } else {
            false
        };
        index += 1;
        keep
    });
    Ok(())
}

fn accumulate(
    items: &mut Vec<Item>,
    index: &mut HashMap<String, usize>,
    item: Item,
) -> Projection<()> {
    if let Some(&at) = index.get(&item.id) {
        items[at].count = sum([items[at].count, item.count])?;
    } else {
        index.insert(item.id.clone(), items.len());
        items.push(item);
    }
    Ok(())
}

fn sum(values: impl IntoIterator<Item = u64>) -> Projection<u64> {
    checked_session_sum(values).map_err(|_| INVALID)
}

fn product(a: u64, b: u64) -> Projection<u64> {
    a.checked_mul(b)
        .and_then(|value| NonNegative::try_from(value).ok())
        .map(NonNegative::get)
        .ok_or(INVALID)
}

fn checked<const MIN: u64>(value: &Value) -> Option<u64> {
    SessionInteger::<MIN>::try_from(value.as_u64()?)
        .ok()
        .map(SessionInteger::get)
}

enum CraftSelection<'a> {
    Entry(&'a str),
    Timer(&'a str),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Craft {
    id: NonBlank,
    category: String,
    recipe_id: String,
    recipe_name: NonBlank,
    yielded: NonNegative,
    #[serde(default, deserialize_with = "optional")]
    timing: Option<RecipeTiming>,
    #[serde(default, deserialize_with = "additional_outputs")]
    additional_outputs: Option<Vec<RecordedOutput>>,
}

// The frontend migrates recipe identities in memory on load. The untouched
// history may still contain the original spelling until the next confirmed save.
fn matching_recipe(row: &Craft, category: CraftKind, id: &str) -> bool {
    #[derive(Deserialize)]
    struct Alias {
        id: String,
    }
    static ALIASES: std::sync::LazyLock<HashMap<String, Alias>> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!(
            "../../../../src/lib/services/recipe-aliases.json"
        ))
        .expect("bundled recipe aliases")
    });
    let same_category = row.category.eq_ignore_ascii_case(category_key(category))
        || (category == CraftKind::Draughts && row.category.eq_ignore_ascii_case("draught"));
    same_category
        && (row.recipe_id == id
            || ALIASES
                .get(&row.recipe_id)
                .is_some_and(|alias| alias.id == id))
}

fn craft(
    saved: &[u8],
    category: CraftKind,
    recipe_id: &str,
    selection: CraftSelection<'_>,
    request: &PictureRequest,
    catalogs: &Catalogs,
    asset: &Asset<'_>,
) -> Projection<Card> {
    let mut group = Vec::new();
    // A single saved row can only claim a duration if no other row shares
    // its timer. The selected ID can occur anywhere in the file.
    let mut counts = HashMap::<String, usize>::new();
    let mut timer_rows = 0;
    let mut matches = 0;
    scan(saved, |row: Craft| {
        let matches_recipe = matching_recipe(&row, category, recipe_id);
        let timer = row.timing.as_ref().map(|t| t.timer_id.as_str());
        match selection {
            CraftSelection::Entry(id) => {
                if let Some(key) = timer {
                    *counts.entry(key.to_owned()).or_default() += 1;
                }
                if row.id.as_str() == id {
                    matches += 1;
                    if matches_recipe && matches == 1 {
                        group.push(row);
                    }
                }
            }
            CraftSelection::Timer(id) if timer == Some(id) => {
                timer_rows += 1;
                if matches_recipe {
                    group.push(row);
                }
            }
            _ => {}
        }
    })?;
    if matches > 1 {
        return Err(INVALID);
    }
    if matches == 1 {
        if let Some(timing) = group.first().and_then(|r| r.timing.as_ref()) {
            timer_rows = counts[timing.timer_id.as_str()];
        }
    }
    let first = group.first().ok_or(UNAVAILABLE)?;
    if group
        .iter()
        .map(|row| row.id.as_str())
        .collect::<HashSet<_>>()
        .len()
        != group.len()
        || matches!(selection, CraftSelection::Timer(_))
            && group.iter().any(|row| {
                row.timing
                    .as_ref()
                    .and_then(|timing| timing.finished.as_ref())
                    .is_none()
            })
    {
        return Err(INVALID);
    }
    let yielded = sum(group.iter().map(|row| row.yielded.get()))?;
    let mut items = vec![Item::new(
        recipe_id.into(),
        first.recipe_name.as_str().into(),
        yielded,
    )];
    items[0].icon_id = catalogs.recipe_icon(category, recipe_id, asset);
    let mut index = HashMap::new();
    for output in group
        .iter()
        .flat_map(|row| row.additional_outputs.iter().flatten())
    {
        if output.item_id.as_str() == recipe_id {
            return Err(INVALID);
        }
        accumulate(&mut items, &mut index, Item::recorded(output.clone()))?;
    }
    let edits = request.preview_items.as_deref();
    for correction in edits.unwrap_or_default() {
        let id = correction.item_id.as_str();
        if id == recipe_id || index.contains_key(id) {
            continue;
        }
        let name = catalogs
            .correction_name(id, request.locale, asset)
            .ok_or(INVALID)?;
        accumulate(
            &mut items,
            &mut index,
            Item::new(id.into(), name, correction.count.get()),
        )?;
    }
    edit(&mut items, edits, 1)?;
    let elapsed = first
        .timing
        .as_ref()
        .and_then(|timing| timing.finished.as_ref())
        .filter(|final_time| {
            group.len() == timer_rows
                && group.len() as u64 == final_time.original_rows.get()
                && yielded == final_time.original_yield.get()
                && group.iter().all(|row| {
                    row.timing
                        .as_ref()
                        .and_then(|timing| timing.finished.as_ref())
                        == Some(*final_time)
                })
        })
        .map(|final_time| final_time.elapsed_ms.get());
    Ok(Activity {
        items,
        elapsed,
        ..Activity::default()
    }
    .card(
        request.locale,
        category_label(category, request.locale),
        first.recipe_name.as_str(),
        catalogs,
        asset,
    ))
}

fn fishing(saved: &[u8], id: &NonBlank, request: &PictureRequest) -> Projection<Activity> {
    let file: FishingFile = parse(saved)?;
    let result = file
        .history
        .into_iter()
        .find(|row| row.result.id == *id)
        .ok_or(UNAVAILABLE)?
        .result;
    let mut items = result
        .catches
        .into_iter()
        .map(|fish| {
            if let Some(id) = fish.fish_id {
                Item::new(
                    id.get().to_string(),
                    fish.name.as_str().into(),
                    fish.count.get(),
                )
            } else {
                Item {
                    id: "other-fish".into(),
                    name: local(request.locale, "Other fish", "Otros peces").into(),
                    count: fish.count.get(),
                    icon_id: None,
                }
            }
        })
        .collect();
    edit(&mut items, request.preview_items.as_deref(), 0)?;
    Ok(Activity {
        total: Some(sum(items.iter().map(|item| item.count))?),
        items,
        elapsed: Some(result.elapsed_ms.get()),
        location: if request.include_location {
            result.zone.map(|zone| zone.name.as_str().into())
        } else {
            None
        },
        silver: if request.include_silver && request.preview_items.is_none() {
            result.silver_received.map(NonNegative::get)
        } else {
            None
        },
        ..Activity::default()
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Loot {
    item_id: NonBlank,
    item_name: NonBlank,
    count: Positive,
    #[serde(default)]
    value: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LootLog {
    loot: Vec<Loot>,
    #[serde(default, deserialize_with = "optional")]
    duration_seconds: Option<NonNegative>,
    #[serde(default)]
    spot_name: Option<String>,
}

fn loot(saved: &[u8], id: &NonBlank, request: &PictureRequest) -> Projection<Activity> {
    let row: LootLog = selected(saved, id.as_str())?;
    let mut items = Vec::new();
    let mut index = HashMap::new();
    let mut prices = Vec::new();
    for loot in row.loot {
        let count = loot.count.get();
        accumulate(
            &mut items,
            &mut index,
            Item::new(
                loot.item_id.as_str().into(),
                loot.item_name.as_str().into(),
                count,
            ),
        )?;
        prices.push(checked::<0>(&loot.value).map(|value| (value, count)));
    }
    let elapsed = row
        .duration_seconds
        .filter(|duration| duration.get() > 0)
        .map(|duration| product(duration.get(), 1_000))
        .transpose()?;
    edit(&mut items, request.preview_items.as_deref(), 0)?;
    if items.is_empty() && elapsed.is_none() {
        return Err(INVALID);
    }
    let silver = if request.include_silver
        && request.preview_items.is_none()
        && !prices.is_empty()
        && prices.iter().all(Option::is_some)
    {
        Some(
            prices
                .into_iter()
                .flatten()
                .try_fold(0, |total, (value, count)| {
                    sum([total, product(value, count)?])
                })?,
        )
    } else {
        None
    };
    Ok(Activity {
        items,
        elapsed,
        silver,
        location: if request.include_location {
            row.spot_name.filter(|name| !name.trim().is_empty())
        } else {
            None
        },
        ..Activity::default()
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Trade {
    id: NonBlank,
    receive_item_id: Option<String>,
    receive_name: NonBlank,
    qty: Positive,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Barter {
    #[serde(default)]
    trades: Vec<Trade>,
    #[serde(default)]
    legacy: Option<bool>,
    total_qty: NonNegative,
    #[serde(default)]
    total_silver: Value,
    #[serde(default, deserialize_with = "optional")]
    duration_seconds: Option<NonNegative>,
    #[serde(default)]
    parley_spent: Value,
}

fn barter(saved: &[u8], id: &NonBlank, request: &PictureRequest) -> Projection<Activity> {
    let row: Barter = selected(saved, id.as_str())?;
    let edits = request.preview_items.as_deref();
    let legacy = row.legacy.unwrap_or(false);
    if legacy && edits.is_some() {
        return Err(INVALID);
    }
    let mut items = Vec::new();
    let mut index = HashMap::new();
    let mut trade_ids = HashSet::new();
    if !legacy {
        for trade in row.trades {
            let id = trade.id.as_str();
            if !trade_ids.insert(id.to_owned()) {
                return Err(INVALID);
            }
            let icon_id = trade.receive_item_id.filter(|id| !id.trim().is_empty());
            let key = match &icon_id {
                Some(id) => format!("item:{id}"),
                None => format!("trade:{id}"),
            };
            accumulate(
                &mut items,
                &mut index,
                Item {
                    id: key,
                    name: trade.receive_name.as_str().into(),
                    count: trade.qty.get(),
                    icon_id,
                },
            )?;
        }
    }
    edit(&mut items, edits, 0)?;
    let elapsed = if legacy {
        None
    } else {
        row.duration_seconds
            .map(|duration| product(duration.get(), 1_000))
            .transpose()?
    };
    let total = if edits.is_some() {
        Some(sum(items.iter().map(|item| item.count))?)
    } else {
        Some(row.total_qty.get()).filter(|&count| !legacy || count > 0)
    };
    let parley = if legacy {
        None
    } else {
        checked::<0>(&row.parley_spent)
    };
    let silver = if request.include_silver && edits.is_none() {
        checked::<0>(&row.total_silver).filter(|&amount| !legacy || amount > 0)
    } else {
        None
    };
    if total.is_none() && elapsed.is_none() && parley.is_none() && silver.is_none() {
        return Err(INVALID);
    }
    Ok(Activity {
        items,
        elapsed,
        total,
        parley,
        silver,
        ..Activity::default()
    })
}
