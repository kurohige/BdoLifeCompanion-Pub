use crate::session_sharing::{checked_session_sum, NonBlank, Positive};
use serde::Deserialize;
use std::{
    collections::{hash_map::Entry, HashMap, HashSet},
    sync::OnceLock,
};

use super::{
    category_key, category_label, grouped, local, Asset, Card, CraftKind, PictureLocale,
    Projection, Row, INVALID, UNAVAILABLE,
};
use crate::picture::service::icon_path;

const CATEGORIES: [CraftKind; 5] = [
    CraftKind::Cooking,
    CraftKind::Alchemy,
    CraftKind::Draughts,
    CraftKind::Processing,
    CraftKind::Furniture,
];
const MAX_ASSET: usize = 8 * 1024 * 1024;
const MAX_CHOICES: usize = 4;

#[derive(Default)]
pub(super) struct Catalogs {
    recipes: [OnceLock<Option<RecipeIndex>>; CATEGORIES.len()],
    identities: OnceLock<Identities>,
    corrections: OnceLock<HashMap<String, Name>>,
    loot: OnceLock<LootIndex>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecipeFile {
    version: u8,
    category: CraftKind,
    recipes: Vec<Recipe>,
    #[serde(default)]
    items: Vec<CatalogItem>,
    #[serde(default)]
    workshops: Vec<Workshop>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Name {
    name: NonBlank,
    name_es: Option<NonBlank>,
}

impl Name {
    fn for_locale(&self, locale: PictureLocale) -> &str {
        match locale {
            PictureLocale::Es => self.name_es.as_ref().unwrap_or(&self.name),
            PictureLocale::En => &self.name,
        }
        .as_str()
    }

    fn canonical(name: NonBlank) -> Self {
        Self {
            name,
            name_es: None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogItem {
    id: NonBlank,
    #[serde(flatten)]
    name: Name,
    image: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recipe {
    id: NonBlank,
    #[serde(flatten)]
    name: Name,
    #[serde(deserialize_with = "recipe_category")]
    category: CraftKind,
    image: Option<String>,
    output_game_id: Option<Positive>,
    method: Option<Method>,
    output_amount: Option<Positive>,
    output_amount_max: Option<Positive>,
    ingredients: Vec<Ingredient>,
    #[serde(default)]
    byproducts: Vec<Byproduct>,
    #[serde(default)]
    crafted_at: Vec<WorkshopRequirement>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ingredient {
    item_id: NonBlank,
    amount: Positive,
    game_id: Option<Positive>,
    #[serde(default)]
    alternatives: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Alternative {
    item_id: NonBlank,
    amount: Positive,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Byproduct {
    item_id: NonBlank,
    amount: Positive,
    amount_max: Option<Positive>,
    game_id: Option<Positive>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Method {
    Heating,
    Chopping,
    Drying,
    Filtering,
    Grinding,
    Shaking,
    SimpleAlchemy,
    SimpleCooking,
}

impl Method {
    fn label(self, locale: PictureLocale) -> &'static str {
        match self {
            Self::Heating => local(locale, "Heating", "Calentar"),
            Self::Chopping => local(locale, "Chopping", "Cortar"),
            Self::Drying => local(locale, "Drying", "Secar"),
            Self::Filtering => local(locale, "Filtering", "Filtrar"),
            Self::Grinding => local(locale, "Grinding", "Moler"),
            Self::Shaking => local(locale, "Shaking", "Agitar"),
            Self::SimpleAlchemy => local(locale, "Simple Alchemy", "Alquimia simple"),
            Self::SimpleCooking => local(locale, "Simple Cooking", "Cocina simple"),
        }
    }
}

#[derive(Deserialize)]
struct WorkshopRequirement {
    workshop: String,
    level: Positive,
}

#[derive(Deserialize)]
struct Workshop {
    id: String,
    #[serde(rename = "type")]
    kind: WorkshopKind,
    label: Option<NonBlank>,
}

#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum WorkshopKind {
    Furniture,
    OldMoon,
    Specialty,
}

impl WorkshopKind {
    fn label(self, locale: PictureLocale) -> &'static str {
        match self {
            Self::Furniture => local(locale, "Furniture workshop", "Taller de muebles"),
            Self::OldMoon => local(locale, "Old Moon workshop", "Taller de Luna Menguante"),
            Self::Specialty => local(locale, "Specialty workshop", "Taller de especialidades"),
        }
    }
}

struct RecipeIndex {
    // Keep on-disk order for the correction catalog's first spelling.
    recipes: Vec<Recipe>,
    by_id: HashMap<String, Option<usize>>,
    items: HashMap<String, CatalogItem>,
    workshops: HashMap<String, Workshop>,
}

impl RecipeIndex {
    fn load(category: CraftKind, asset: &Asset<'_>) -> Option<Self> {
        let file: RecipeFile = load(
            &format!("data/recipes/{}.json", category_key(category)),
            asset,
        )?;
        if file.version != 1 || file.category != category {
            return None;
        }
        let mut by_id = HashMap::new();
        for (index, recipe) in file.recipes.iter().enumerate() {
            if recipe.category != category {
                continue;
            }
            match by_id.entry(recipe.id.as_str().to_owned()) {
                Entry::Vacant(slot) => {
                    slot.insert(Some(index));
                }
                Entry::Occupied(mut slot) => {
                    slot.insert(None);
                }
            }
        }
        Some(Self {
            by_id,
            recipes: file.recipes,
            items: file
                .items
                .into_iter()
                .map(|item| (item.id.as_str().to_lowercase(), item))
                .collect(),
            workshops: file
                .workshops
                .into_iter()
                .map(|workshop| (workshop.id.clone(), workshop))
                .collect(),
        })
    }

    fn recipe(&self, id: &str) -> Option<&Recipe> {
        self.by_id
            .get(id)
            .copied()
            .flatten()
            .map(|index| &self.recipes[index])
    }

    fn item(&self, id: &str) -> Option<&CatalogItem> {
        let key = id.to_lowercase();
        self.items
            .get(&key)
            .or_else(|| self.items.get(&key.replace('_', " ")))
            .or_else(|| self.items.get(&key.replace(' ', "_")))
    }
}

#[derive(Default, Deserialize)]
struct IdFile {
    #[serde(default)]
    ids: HashMap<String, Positive>,
    #[serde(default)]
    groups: HashMap<String, Group>,
}

#[derive(Deserialize)]
struct Group {
    members: Vec<NonBlank>,
}

#[derive(Default, Deserialize)]
struct ItemFile {
    items: HashMap<String, Name>,
}

#[derive(Default)]
struct Identities {
    ids: IdFile,
    names: ItemFile,
}

#[derive(Default, Deserialize)]
struct LootFile {
    #[serde(default)]
    spots: Vec<Spot>,
    items: HashMap<String, LootItem>,
}

#[derive(Deserialize)]
struct Spot {
    loot: Vec<String>,
}

#[derive(Deserialize)]
struct LootItem {
    #[serde(flatten)]
    name: Name,
    source_id: Option<u64>,
    image: Option<String>,
}

#[derive(Default)]
struct LootIndex {
    by_id: HashMap<String, LootItem>,
    names: Vec<Name>,
}

fn load<T: serde::de::DeserializeOwned>(path: &str, asset: &Asset<'_>) -> Option<T> {
    let bytes = asset(path)?;
    if bytes.len() > MAX_ASSET {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

impl Catalogs {
    fn index(&self, category: CraftKind, asset: &Asset<'_>) -> Option<&RecipeIndex> {
        self.recipes[category as usize]
            .get_or_init(|| RecipeIndex::load(category, asset))
            .as_ref()
    }

    fn identities(&self, asset: &Asset<'_>) -> &Identities {
        self.identities.get_or_init(|| Identities {
            ids: load("data/items/item-ids.json", asset).unwrap_or_default(),
            names: load("data/items/items.json", asset).unwrap_or_default(),
        })
    }

    fn loot(&self, asset: &Asset<'_>) -> &LootIndex {
        self.loot.get_or_init(|| {
            let mut index = LootIndex::default();
            for path in [
                "data/gathering/gathering-items.json",
                "data/grinding/grindspots.json",
                "data/hunting/huntingspots.json",
            ] {
                let Some(file) = load::<LootFile>(path, asset) else {
                    continue;
                };
                let keys = file
                    .spots
                    .iter()
                    .flat_map(|spot| spot.loot.iter().map(String::as_str))
                    .collect::<HashSet<_>>();
                for (id, item) in file.items {
                    if keys.is_empty() || keys.contains(id.as_str()) {
                        index.names.push(item.name.clone());
                    }
                    index.by_id.entry(id).or_insert(item);
                }
            }
            index
        })
    }

    pub(super) fn icon(&self, id: &str, asset: &Asset<'_>) -> Option<String> {
        let identities = self.identities(asset);
        let key = id.replace('_', " ").to_lowercase();
        let game_id = identities.ids.ids.get(&key).map(|id| id.get().to_string());
        if let Some(item) = identities.names.items.get(game_id.as_deref().unwrap_or(id)) {
            return safe_icon(item.name.as_str());
        }
        self.loot(asset).by_id.get(id).and_then(|item| {
            item.image
                .as_deref()
                .and_then(image_stem)
                .or_else(|| item.source_id.filter(|&id| id > 0).map(|id| id.to_string()))
        })
    }

    pub(super) fn recipe_icon(
        &self,
        category: CraftKind,
        id: &str,
        asset: &Asset<'_>,
    ) -> Option<String> {
        let recipe = self.index(category, asset)?.recipe(id)?;
        recipe
            .image
            .as_deref()
            .and_then(image_stem)
            .or_else(|| self.icon(recipe.name.name.as_str(), asset))
            .or_else(|| recipe.output_game_id.map(|id| id.get().to_string()))
            .or_else(|| safe_icon(recipe.name.name.as_str()))
    }

    fn localized(&self, id: &str, name: &Name, locale: PictureLocale, asset: &Asset<'_>) -> String {
        if locale == PictureLocale::Es && name.name_es.is_none() {
            let identities = self.identities(asset);
            let fact = identities.names.items.get(id).or_else(|| {
                let game_id = identities.ids.ids.get(&name.name.as_str().to_lowercase())?;
                identities.names.items.get(&game_id.get().to_string())
            });
            if let Some(translated) = fact.and_then(|fact| fact.name_es.as_ref()) {
                return translated.as_str().to_owned();
            }
        }
        name.for_locale(locale).to_owned()
    }

    pub(super) fn correction_name(
        &self,
        id: &str,
        locale: PictureLocale,
        asset: &Asset<'_>,
    ) -> Option<String> {
        let index = self.corrections.get_or_init(|| {
            let mut names = HashMap::new();
            let mut add = |name: Name| {
                names
                    .entry(name.name.as_str().to_lowercase())
                    .or_insert(name);
            };
            for category in CATEGORIES {
                // Corrections need names from every category. Reuse an existing
                // index but do not pin every recipe file for the life of the app.
                let temporary;
                let data = match self.recipes[category as usize].get() {
                    Some(cached) => cached,
                    None => {
                        temporary = RecipeIndex::load(category, asset);
                        &temporary
                    }
                };
                let Some(index) = data else { continue };
                for recipe in &index.recipes {
                    if recipe.category != category {
                        continue;
                    }
                    add(recipe.name.clone());
                    for ingredient in merged_inputs(&recipe.ingredients).unwrap_or_default() {
                        add(Name::canonical(ingredient.item_id.clone()));
                        for alternative in
                            alternatives(ingredient.item_id.as_str(), ingredient.alternatives)
                        {
                            add(Name::canonical(alternative.item_id));
                        }
                    }
                }
            }
            for name in &self.loot(asset).names {
                add(name.clone());
            }
            let groups = &self.identities(asset).ids.groups;
            for group in groups.values() {
                for name in &group.members {
                    add(Name::canonical(name.clone()));
                }
            }
            names.retain(|key, _| !groups.contains_key(key));
            names
        });
        let name = index.get(id)?;
        Some(self.localized(id, name, locale, asset))
    }

    pub(super) fn recipe(
        &self,
        locale: PictureLocale,
        category: CraftKind,
        id: &str,
        asset: &Asset<'_>,
    ) -> Projection<Card> {
        let index = self.index(category, asset).ok_or(UNAVAILABLE)?;
        let recipe = index.recipe(id).ok_or(UNAVAILABLE)?;
        if recipe.ingredients.is_empty() {
            return Err(INVALID);
        }
        let mut details = vec![local(locale, "One batch", "Un lote").into()];
        if let Some(method) = recipe.method {
            details.push(method.label(locale).into());
        }
        if recipe.output_amount.is_some() || recipe.output_amount_max.is_some() {
            let output = amount(
                locale,
                recipe.output_amount.map_or(1, Positive::get),
                recipe.output_amount_max,
            )?;
            details.push(format!(
                "{} {output}",
                local(locale, "Yield", "Rendimiento")
            ));
        }
        let mut seen = HashSet::new();
        for requirement in &recipe.crafted_at {
            let workshop = index.workshops.get(&requirement.workshop).ok_or(INVALID)?;
            let label = workshop
                .label
                .as_ref()
                .filter(|_| workshop.kind == WorkshopKind::Specialty)
                .map(NonBlank::as_str);
            let level = requirement.level.get();
            if seen.insert((workshop.kind, label, level)) {
                let kind = workshop.kind.label(locale);
                let level_label = local(locale, "level", "nivel");
                details.push(match label {
                    Some(label) => format!("{kind} ({label}) · {level_label} {level}"),
                    None => format!("{kind} · {level_label} {level}"),
                });
            }
        }
        let line = |item_id: &NonBlank, count: String, game_id: Option<Positive>| {
            let id = item_id.as_str();
            let item = index.item(id);
            let name = item
                .map(|item| self.localized(id, &item.name, locale, asset))
                .unwrap_or_else(|| id.replace('_', " "));
            let icon = item
                .and_then(|item| item.image.as_deref())
                .and_then(image_stem)
                .or_else(|| self.icon(id, asset))
                .or_else(|| game_id.and_then(|id| self.icon(&id.get().to_string(), asset)))
                .or_else(|| safe_icon(&name));
            Row {
                name,
                quantity: count,
                icon,
            }
        };
        let mut rows = Vec::new();
        for ingredient in merged_inputs(&recipe.ingredients)? {
            rows.push(line(
                ingredient.item_id,
                grouped(locale, ingredient.amount),
                ingredient.game_id,
            ));
            let choices = alternatives(ingredient.item_id.as_str(), ingredient.alternatives);
            for alternative in choices.iter().take(MAX_CHOICES) {
                let mut row = line(
                    &alternative.item_id,
                    grouped(locale, alternative.amount.get()),
                    None,
                );
                row.name = format!("{} · {}", local(locale, "Or", "O"), row.name);
                rows.push(row);
            }
            if choices.len() > MAX_CHOICES {
                rows.push(Row {
                    name: local(
                        locale,
                        "More alternatives for this ingredient",
                        "Más alternativas para este ingrediente",
                    )
                    .into(),
                    quantity: format!("+{}", choices.len() - MAX_CHOICES),
                    icon: None,
                });
            }
        }
        for extra in &recipe.byproducts {
            let mut row = line(
                &extra.item_id,
                amount(locale, extra.amount.get(), extra.amount_max)?,
                extra.game_id,
            );
            row.name = format!(
                "{} · {}",
                local(locale, "Possible byproduct", "Subproducto posible"),
                row.name
            );
            rows.push(row);
        }
        Ok(Card {
            locale,
            category: category_label(category, locale).into(),
            title: self.localized(id, &recipe.name, locale, asset),
            details,
            rows,
            recipe: true,
        })
    }
}

struct Input<'a> {
    item_id: &'a NonBlank,
    amount: u64,
    game_id: Option<Positive>,
    alternatives: &'a [serde_json::Value],
}

fn merged_inputs(ingredients: &[Ingredient]) -> Projection<Vec<Input<'_>>> {
    let mut inputs: Vec<Input<'_>> = Vec::new();
    let mut indices = HashMap::new();
    for ingredient in ingredients {
        match indices.entry(ingredient.item_id.as_str()) {
            Entry::Occupied(slot) => {
                let input: &mut Input<'_> = &mut inputs[*slot.get()];
                input.amount = checked_session_sum([input.amount, ingredient.amount.get()])
                    .map_err(|_| INVALID)?;
                input.alternatives = &[];
            }
            Entry::Vacant(slot) => {
                slot.insert(inputs.len());
                inputs.push(Input {
                    item_id: &ingredient.item_id,
                    amount: ingredient.amount.get(),
                    game_id: ingredient.game_id,
                    alternatives: &ingredient.alternatives,
                });
            }
        }
    }
    Ok(inputs)
}

fn alternatives(id: &str, values: &[serde_json::Value]) -> Vec<Alternative> {
    let mut keys = HashSet::from([id.to_lowercase()]);
    values
        .iter()
        .filter_map(|value| Alternative::deserialize(value).ok())
        .filter(|item| keys.insert(item.item_id.as_str().to_lowercase()))
        .collect()
}

fn amount(locale: PictureLocale, count: u64, max: Option<Positive>) -> Projection<String> {
    match max.map(Positive::get) {
        Some(max) if max < count => Err(INVALID),
        Some(max) => Ok(format!(
            "{}–{}",
            grouped(locale, count),
            grouped(locale, max)
        )),
        None => Ok(grouped(locale, count)),
    }
}

/// Many fish are not in items.json. Their pictures are filed under the English name that the
/// session keeps, followed by the ID when two items share that name.
pub(super) fn named_icon(id: &str, name: &str, asset: &Asset<'_>) -> Option<String> {
    [name.to_owned(), format!("{name} {id}")]
        .iter()
        .filter_map(|name| safe_icon(name))
        .find(|stem| icon_path(stem).is_some_and(|path| asset(&path).is_some()))
}

fn image_stem(image: &str) -> Option<String> {
    let image = image.strip_suffix(".png")?;
    for scope in ["grinding", "gathering", "hunting"] {
        if let Some(stem) = image.strip_prefix(&format!("{scope}/items/")) {
            return Some(format!("@{scope}:{}", safe_icon(stem)?));
        }
    }
    safe_icon(image.strip_prefix("items/")?)
}

fn safe_icon(id: &str) -> Option<String> {
    (!id.is_empty()
        && id.len() <= 255
        && !matches!(id, "." | "..")
        && !id.contains(['/', '\\', '%', '?', '#'])
        && !id.chars().any(char::is_control))
    .then(|| id.to_owned())
}

// Old packaged Draught recipes use a singular row category. The outer catalog
// and the IPC contract both use the canonical plural key.
fn recipe_category<'de, D: serde::Deserializer<'de>>(d: D) -> Result<CraftKind, D::Error> {
    let name = String::deserialize(d)?;
    if name == "draught" {
        return Ok(CraftKind::Draughts);
    }
    CATEGORIES
        .into_iter()
        .find(|c| category_key(*c) == name)
        .ok_or_else(|| serde::de::Error::custom("unknown recipe category"))
}
