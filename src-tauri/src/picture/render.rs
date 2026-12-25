use super::Card;

#[cfg(windows)]
mod gdi;
#[cfg(windows)]
mod windows;

#[cfg(test)]
pub(crate) fn render(card: &Card) -> Result<Vec<u8>, String> {
    render_with_icons(card, |_| None)
}

/// The callback resolves a validated catalog ID against packaged assets.
pub(crate) fn render_with_icons(
    card: &Card,
    load_icon: impl Fn(&str) -> Option<Vec<u8>>,
) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    return windows::render(card, load_icon).map_err(str::to_owned);

    #[cfg(not(windows))]
    {
        let _ = (card, load_icon);
        Err("pictureRenderFailed".into())
    }
}
