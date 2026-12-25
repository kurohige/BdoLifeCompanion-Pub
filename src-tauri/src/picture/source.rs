use crate::session_sharing::{CraftKind, PictureLocale, PictureRequest, PictureSource};

use super::{Card, Row};

mod activity;
mod catalog;

#[cfg(test)]
mod tests;

const INVALID: &str = "pictureInvalid";
const UNAVAILABLE: &str = "pictureUnavailable";
type Asset<'a> = dyn Fn(&str) -> Option<Vec<u8>> + 'a;
type Projection<T> = Result<T, &'static str>;

pub(super) fn resolve(
    request: &PictureRequest,
    saved: Option<&[u8]>,
    asset: &Asset<'_>,
) -> Result<Card, String> {
    // The production provider serves immutable assets from one app build.
    // Tests supply independent assets and must never populate that cache.
    #[cfg(not(test))]
    static CATALOGS: std::sync::LazyLock<catalog::Catalogs> =
        std::sync::LazyLock::new(catalog::Catalogs::default);
    #[cfg(not(test))]
    let catalogs = &*CATALOGS;
    #[cfg(test)]
    let catalogs = &catalog::Catalogs::default();
    resolve_with(request, saved, catalogs, asset).map_err(str::to_owned)
}

fn resolve_with(
    request: &PictureRequest,
    saved: Option<&[u8]>,
    catalogs: &catalog::Catalogs,
    asset: &Asset<'_>,
) -> Projection<Card> {
    match &request.source {
        PictureSource::Recipe {
            category,
            recipe_id,
        } => {
            if request.preview_items.is_some() {
                return Err(INVALID);
            }
            catalogs.recipe(request.locale, *category, recipe_id.as_str(), asset)
        }
        source => activity::project(request, source, saved.ok_or(UNAVAILABLE)?, catalogs, asset),
    }
}

fn category_key(category: CraftKind) -> &'static str {
    match category {
        CraftKind::Cooking => "cooking",
        CraftKind::Alchemy => "alchemy",
        CraftKind::Draughts => "draughts",
        CraftKind::Processing => "processing",
        CraftKind::Furniture => "furniture",
    }
}

fn category_label(category: CraftKind, locale: PictureLocale) -> &'static str {
    match category {
        CraftKind::Cooking => local(locale, "Cooking", "Cocina"),
        CraftKind::Alchemy => local(locale, "Alchemy", "Alquimia"),
        CraftKind::Draughts => local(locale, "Draughts", "Brebajes"),
        CraftKind::Processing => local(locale, "Processing", "Procesamiento"),
        CraftKind::Furniture => local(locale, "Furniture", "Muebles"),
    }
}

/// Whole numbers as the app shows them: every three digits, "," in English and "." in Spanish
/// (`formatQuantity` in `src/lib/utils/quantity-format.ts`).
fn grouped(locale: PictureLocale, value: u64) -> String {
    let digits = value.to_string();
    let mut text = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            text.push_str(local(locale, ",", "."));
        }
        text.push(digit);
    }
    text
}

fn local(locale: PictureLocale, en: &'static str, es: &'static str) -> &'static str {
    match locale {
        PictureLocale::En => en,
        PictureLocale::Es => es,
    }
}
