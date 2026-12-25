use super::session_sharing::PictureLocale;

pub(crate) mod render;
pub(crate) mod service;
mod source;

#[derive(Debug, Clone, Eq, PartialEq)]
pub(crate) struct Card {
    pub(crate) locale: PictureLocale,
    pub(crate) category: String,
    pub(crate) title: String,
    pub(crate) details: Vec<String>,
    pub(crate) rows: Vec<Row>,
    pub(crate) recipe: bool,
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub(crate) struct Row {
    pub(crate) name: String,
    pub(crate) quantity: String,
    pub(crate) icon: Option<String>,
}
