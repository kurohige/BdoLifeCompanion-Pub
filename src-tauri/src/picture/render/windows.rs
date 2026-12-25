use std::io::{self, Cursor, Write};

use ::windows::core::w;
use image::codecs::png::{PngDecoder, PngEncoder};
use image::{ExtendedColorType, ImageDecoder, ImageEncoder};

use super::gdi::{Canvas, Font, FAILED};
use super::Card;

const TOO_LARGE: &str = "pictureTooLarge";
const MAX_PNG_BYTES: usize = 4 * 1024 * 1024;
const MAX_HEIGHT: i32 = 2160;
const MAX_ROWS: usize = 64;
const MAX_DETAILS: usize = 16;
const MAX_TEXT_BYTES: usize = 320;
const MAX_ICON_BYTES: usize = 128 * 1024;
const MAX_ICON_EDGE: u32 = 256;

const IVORY: [u8; 3] = [255, 239, 210];
const GOLD: [u8; 3] = [239, 201, 134];
const PALE_GOLD: [u8; 3] = [255, 223, 161];
const MINT: [u8; 3] = [155, 219, 195];

#[derive(Clone, Copy)]
struct LayoutStyle {
    row_height: i32,
    icon_size: i32,
    padding: i32,
    title_size: i32,
    row_size: i32,
    detail_size: i32,
}

const NORMAL: LayoutStyle = LayoutStyle {
    row_height: 80,
    icon_size: 58,
    padding: 38,
    title_size: 44,
    row_size: 32,
    detail_size: 27,
};
const COMPACT: LayoutStyle = LayoutStyle {
    row_height: 54,
    icon_size: 0,
    padding: 32,
    title_size: 38,
    row_size: 27,
    detail_size: 24,
};

struct Line {
    text: Vec<u16>,
    width: i32,
    height: i32,
}

impl Line {
    fn new(canvas: &Canvas, font: &Font, text: Vec<u16>) -> Result<Self, &'static str> {
        let size = canvas.measure(font, &text)?;
        Ok(Self {
            text,
            width: size.cx,
            height: size.cy,
        })
    }
}

struct Text {
    lines: Vec<Line>,
    height: i32,
}

impl Text {
    fn wrap(canvas: &Canvas, font: &Font, text: &str, width: i32) -> Result<Self, &'static str> {
        let mut lines = Vec::new();
        let mut current = Vec::new();
        for word in text.split_whitespace() {
            let previous_end = current.len();
            if previous_end > 0 {
                current.push(b' ' as u16);
            }
            current.extend(word.encode_utf16());
            if canvas.measure(font, &current)?.cx <= width {
                continue;
            }
            if previous_end > 0 {
                current.truncate(previous_end);
                lines.push(Line::new(canvas, font, std::mem::take(&mut current))?);
                current.extend(word.encode_utf16());
            }
            if canvas.measure(font, &current)?.cx > width {
                return Err(TOO_LARGE);
            }
        }
        if !current.is_empty() {
            lines.push(Line::new(canvas, font, current)?);
        }
        let height = lines.iter().map(|line| line.height).sum();
        Ok(Self { lines, height })
    }

    fn draw(
        &self,
        canvas: &Canvas,
        font: &Font,
        x: i32,
        mut y: i32,
        color: [u8; 3],
    ) -> Result<(), &'static str> {
        for line in &self.lines {
            canvas.draw(font, &line.text, x, y, color)?;
            y += line.height;
        }
        Ok(())
    }
}

struct LayoutRow {
    name: Text,
    quantity: Option<Line>,
    y: i32,
    height: i32,
}

struct Layout {
    style: LayoutStyle,
    width: i32,
    height: i32,
    header_height: i32,
    category: Option<Text>,
    title: Text,
    primary_row: bool,
    rows: Vec<LayoutRow>,
    details: Vec<Text>,
    details_y: i32,
    title_font: Font,
    detail_font: Font,
    row_font: Font,
    primary_font: Font,
    quantity_font: Font,
}

impl Layout {
    fn measure(card: &Card, style: LayoutStyle) -> Result<Self, &'static str> {
        let canvas = Canvas::new(1, 1)?;
        let title_font = Font::new(w!("Georgia"), style.title_size, 600)?;
        let detail_font = Font::new(w!("Segoe UI"), style.detail_size, 500)?;
        let row_font = Font::new(w!("Segoe UI"), style.row_size, 500)?;
        let primary_font = Font::new(w!("Segoe UI"), style.row_size, 650)?;
        let quantity_font = Font::new(w!("Segoe UI"), style.row_size, 650)?;
        let width = if card.recipe { 960 } else { 768 };
        let inner = width - 2 * style.padding;
        let primary_row = !card.recipe
            && card.title != card.category
            && card.rows.first().is_some_and(|row| row.name == card.title);
        let heading = if primary_row || card.title.trim().is_empty() {
            &card.category
        } else {
            &card.title
        };
        let category = (heading != &card.category && !card.category.trim().is_empty())
            .then(|| Text::wrap(&canvas, &detail_font, &card.category, inner - 42))
            .transpose()?;
        let title = Text::wrap(&canvas, &title_font, heading, inner - 42)?;
        let category_height = category.as_ref().map_or(0, |text| text.height + 5);
        let header_height = (title.height + category_height + 43).max(108);
        let mut y = header_height;
        let mut rows = Vec::with_capacity(card.rows.len());
        let icon_space = style.icon_size + if style.icon_size > 0 { 20 } else { 0 };
        for (index, row) in card.rows.iter().enumerate() {
            let quantity = (!row.quantity.trim().is_empty())
                .then(|| {
                    Line::new(
                        &canvas,
                        &quantity_font,
                        row.quantity.encode_utf16().collect(),
                    )
                })
                .transpose()?;
            let quantity_space = quantity.as_ref().map_or(0, |line| line.width + 24);
            let name_width = inner - icon_space - quantity_space - 4;
            if name_width < 100 {
                return Err(TOO_LARGE);
            }
            let font = if index == 0 && primary_row {
                &primary_font
            } else {
                &row_font
            };
            let name = Text::wrap(&canvas, font, &row.name, name_width)?;
            let line_height = name
                .height
                .max(quantity.as_ref().map_or(0, |line| line.height));
            let height = style.row_height.max(line_height + 16);
            rows.push(LayoutRow {
                name,
                quantity,
                y,
                height,
            });
            y += height;
        }
        let details_y = y + if card.details.is_empty() { 0 } else { 12 };
        y = details_y;
        let mut details = Vec::with_capacity(card.details.len());
        for detail in &card.details {
            let text = Text::wrap(&canvas, &detail_font, detail, inner - 4)?;
            y += text.height + 4;
            details.push(text);
        }
        let height = y + 29;
        if height > MAX_HEIGHT {
            return Err(TOO_LARGE);
        }

        Ok(Self {
            style,
            width,
            height,
            header_height,
            category,
            title,
            primary_row,
            rows,
            details,
            details_y,
            title_font,
            detail_font,
            row_font,
            primary_font,
            quantity_font,
        })
    }

    fn draw_text(&self, canvas: &Canvas, card: &Card) -> Result<(), &'static str> {
        let padding = self.style.padding;
        let header_x = padding + 42;
        let category_height = self.category.as_ref().map_or(0, |text| text.height + 5);
        let header_y = (self.header_height - category_height - self.title.height) / 2;
        if let Some(category) = &self.category {
            category.draw(canvas, &self.detail_font, header_x, header_y, GOLD)?;
        }
        self.title.draw(
            canvas,
            &self.title_font,
            header_x,
            header_y + category_height,
            IVORY,
        )?;

        let icon_size = self.style.icon_size;
        let name_x = padding + icon_size + if icon_size > 0 { 20 } else { 0 };
        for (index, row) in self.rows.iter().enumerate() {
            let primary = index == 0 && self.primary_row;
            let (font, name_color) = if primary {
                (&self.primary_font, PALE_GOLD)
            } else {
                (&self.row_font, IVORY)
            };
            row.name.draw(
                canvas,
                font,
                name_x,
                row.y + (row.height - row.name.height) / 2,
                name_color,
            )?;
            if let Some(quantity) = &row.quantity {
                canvas.draw(
                    &self.quantity_font,
                    &quantity.text,
                    self.width - padding - quantity.width,
                    row.y + (row.height - quantity.height) / 2,
                    if card.recipe || primary {
                        PALE_GOLD
                    } else {
                        MINT
                    },
                )?;
            }
        }
        let mut detail_y = self.details_y;
        for detail in &self.details {
            detail.draw(canvas, &self.detail_font, padding, detail_y, GOLD)?;
            detail_y += detail.height + 4;
        }
        Ok(())
    }
}

struct Raster<'a> {
    pixels: &'a mut [u8],
    width: i32,
}

impl Raster<'_> {
    fn rect(&mut self, x: i32, y: i32, width: i32, height: i32, [r, g, b]: [u8; 3]) {
        for row in y..y + height {
            let start = (row * self.width + x) as usize * 4;
            let end = start + width as usize * 4;
            for pixel in self.pixels[start..end].chunks_exact_mut(4) {
                pixel.copy_from_slice(&[b, g, r, 0]);
            }
        }
    }

    fn diamond(&mut self, x: i32, y: i32, radius: i32, color: [u8; 3]) {
        for dy in -radius..=radius {
            let half = radius - dy.abs();
            self.rect(x - half, y + dy, 2 * half + 1, 1, color);
        }
    }

    fn icon(&mut self, x: i32, y: i32, size: i32, primary: bool, icon: Option<image::RgbaImage>) {
        let frame = if primary {
            [173, 138, 83]
        } else {
            [63, 91, 94]
        };
        let well = [8, 23, 27];
        self.rect(x, y, size, size, frame);
        self.rect(x + 2, y + 2, size - 4, size - 4, well);
        let Some(icon) = icon else {
            self.diamond(x + size / 2, y + size / 2, size / 5, GOLD);
            return;
        };
        let edge = (size - 8) as u32;
        let scale = edge as f32 / icon.width().max(icon.height()) as f32;
        let width = ((icon.width() as f32 * scale) as u32).max(1);
        let height = ((icon.height() as f32 * scale) as u32).max(1);
        let icon =
            image::imageops::resize(&icon, width, height, image::imageops::FilterType::Triangle);
        for (dx, dy, pixel) in icon.enumerate_pixels() {
            let [r, g, b, alpha] = pixel.0;
            let xx = x + (size - width as i32) / 2 + dx as i32;
            let yy = y + (size - height as i32) / 2 + dy as i32;
            self.rect(xx, yy, 1, 1, mix(well, [r, g, b], alpha.into(), 255));
        }
    }
}

fn mix(a: [u8; 3], b: [u8; 3], amount: i32, total: i32) -> [u8; 3] {
    std::array::from_fn(|i| {
        (i32::from(a[i]) + (i32::from(b[i]) - i32::from(a[i])) * amount / total) as u8
    })
}

fn load_icon(id: &str, load: &impl Fn(&str) -> Option<Vec<u8>>) -> Option<image::RgbaImage> {
    if id.trim().is_empty()
        || id.len() > 255
        || id
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
    {
        return None;
    }
    let bytes = load(id)?;
    if bytes.len() > MAX_ICON_BYTES {
        return None;
    }
    let decoder = PngDecoder::new(Cursor::new(&bytes)).ok()?;
    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 || width > MAX_ICON_EDGE || height > MAX_ICON_EDGE {
        return None;
    }
    image::DynamicImage::from_decoder(decoder)
        .ok()
        .map(|image| image.into_rgba8())
}

fn paint(
    layout: &Layout,
    card: &Card,
    load: &impl Fn(&str) -> Option<Vec<u8>>,
) -> Result<Canvas, &'static str> {
    let Layout {
        width,
        height,
        header_height,
        style,
        ..
    } = *layout;
    let mut canvas = Canvas::new(width, height)?;
    let mut raster = Raster {
        pixels: canvas.pixels()?,
        width,
    };
    for y in 0..height {
        let color = if y < header_height {
            let accent = if card.recipe || layout.primary_row {
                [49, 45, 37]
            } else {
                [29, 58, 60]
            };
            mix(accent, [15, 36, 41], y, header_height)
        } else {
            mix(
                [17, 34, 39],
                [8, 21, 26],
                y - header_height,
                height - header_height,
            )
        };
        raster.rect(0, y, width, 1, color);
    }
    let trim = [153, 122, 76];
    let pad = style.padding;
    raster.rect(11, 11, width - 22, 1, trim);
    raster.rect(11, height - 12, width - 22, 1, trim);
    raster.rect(11, 11, 1, height - 22, trim);
    raster.rect(width - 12, 11, 1, height - 22, trim);
    for x in [11, width - 12] {
        for y in [11, height - 12] {
            raster.diamond(x, y, 4, GOLD);
        }
    }
    raster.diamond(width / 2, height - 12, 5, GOLD);
    raster.diamond(pad + 12, header_height / 2, 13, PALE_GOLD);
    raster.rect(pad, header_height - 4, width - 2 * pad, 1, trim);
    for (index, (position, row)) in layout.rows.iter().zip(&card.rows).enumerate() {
        let primary = index == 0 && layout.primary_row;
        if primary {
            raster.rect(19, position.y, width - 38, position.height, [52, 45, 31]);
        }
        if index != 0 {
            raster.rect(pad, position.y, width - 2 * pad, 1, [54, 75, 76]);
        }
        if style.icon_size > 0 {
            raster.icon(
                pad,
                position.y + (position.height - style.icon_size) / 2,
                style.icon_size,
                primary,
                row.icon.as_deref().and_then(|id| load_icon(id, load)),
            );
        }
    }
    if !layout.details.is_empty() && !layout.rows.is_empty() {
        raster.rect(pad, layout.details_y - 9, width - 2 * pad, 1, trim);
    }
    layout.draw_text(&canvas, card)?;
    Ok(canvas)
}

#[derive(Default)]
struct PngOutput {
    bytes: Vec<u8>,
    overflow: bool,
}

impl Write for PngOutput {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > MAX_PNG_BYTES - self.bytes.len() {
            self.overflow = true;
            return Err(io::Error::other(TOO_LARGE));
        }
        self.bytes.write(data)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn encode(canvas: &mut Canvas, layout: &Layout) -> Result<Vec<u8>, &'static str> {
    let mut rgb = Vec::with_capacity((layout.width * layout.height * 3) as usize);
    for pixel in canvas.pixels()?.chunks_exact(4) {
        rgb.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
    }
    let mut output = PngOutput::default();
    let result = PngEncoder::new(&mut output).write_image(
        &rgb,
        layout.width as u32,
        layout.height as u32,
        ExtendedColorType::Rgb8,
    );
    if output.overflow {
        return Err(TOO_LARGE);
    }
    result.map_err(|_| FAILED)?;
    Ok(output.bytes)
}

pub(super) fn render(
    card: &Card,
    load: impl Fn(&str) -> Option<Vec<u8>>,
) -> Result<Vec<u8>, &'static str> {
    if card.rows.len() > MAX_ROWS
        || card.details.len() > MAX_DETAILS
        || [&card.category, &card.title]
            .into_iter()
            .chain(&card.details)
            .chain(card.rows.iter().flat_map(|row| [&row.name, &row.quantity]))
            .any(|text| text.len() > MAX_TEXT_BYTES || text.chars().any(char::is_control))
    {
        return Err(TOO_LARGE);
    }

    for style in [NORMAL, COMPACT] {
        let result = Layout::measure(card, style).and_then(|layout| {
            let mut canvas = paint(&layout, card, &load)?;
            encode(&mut canvas, &layout)
        });
        if result.as_ref().err() != Some(&TOO_LARGE) {
            return result;
        }
    }
    Err(TOO_LARGE)
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, fs, time::Instant};

    use super::*;
    use crate::picture::{render, Row};
    use crate::session_sharing::PictureLocale;

    fn craft(locale: PictureLocale, count: usize) -> Card {
        let (category, names) = match locale {
            PictureLocale::En => (
                "Alchemy",
                [
                    "Clear Liquid Reagent",
                    "Pure Powder Reagent",
                    "Sinner's Blood",
                    "Clown's Blood",
                    "Oil of Fortitude",
                    "Oil of Regeneration",
                    "Elixir of Wings",
                    "Elixir of Time",
                    "Broken Alchemy Tool",
                ],
            ),
            PictureLocale::Es => (
                "Alquimia",
                [
                    "Reactivo líquido claro",
                    "Reactivo de polvo puro",
                    "Sangre de pecador",
                    "Sangre de payaso",
                    "Aceite de fortaleza",
                    "Aceite de regeneración",
                    "Elixir de alas",
                    "Elixir de tiempo",
                    "Herramienta de alquimia rota",
                ],
            ),
        };
        Card {
            locale,
            title: names[0].into(),
            category: category.into(),
            details: vec![],
            rows: (0..count)
                .map(|index| Row {
                    name: names[index % names.len()].into(),
                    quantity: format!("× {}", count - index),
                    icon: None,
                })
                .collect(),
            recipe: false,
        }
    }

    fn recipe() -> Card {
        Card {
            locale: PictureLocale::Es,
            category: "Alquimia · 1 lote".into(),
            title: "Reactivo líquido claro".into(),
            details: vec!["Elige una de las alternativas para cada ingrediente indicado.".into()],
            rows: vec![
                Row {
                    name: "Agua purificada con esencia de flores de las montañas de Calpheon"
                        .into(),
                    quantity: "× 18.446.744.073.709.551.615".into(),
                    icon: None,
                },
                Row {
                    name: "Rama de azalea plateada".into(),
                    quantity: "× 1–4".into(),
                    icon: None,
                },
                Row {
                    name: "Alternativa · Sangre de zorro".into(),
                    quantity: "× 5".into(),
                    icon: None,
                },
                Row {
                    name: "Alternativa · Sangre de comadreja".into(),
                    quantity: "× 6".into(),
                    icon: None,
                },
            ],
            recipe: true,
        }
    }

    fn decode(bytes: &[u8]) -> image::RgbImage {
        assert!(bytes.len() <= MAX_PNG_BYTES);
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        let mut offset = 8;
        while offset < bytes.len() {
            let size = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
            assert!(matches!(
                &bytes[offset + 4..offset + 8],
                b"IHDR" | b"IDAT" | b"IEND"
            ));
            offset += size + 12;
        }
        assert_eq!(offset, bytes.len());
        let decoded = image::load_from_memory_with_format(bytes, image::ImageFormat::Png).unwrap();
        assert_eq!(decoded.color(), image::ColorType::Rgb8);
        decoded.into_rgb8()
    }

    fn assert_rows(image: &image::RgbImage, layout: &Layout, count: usize) {
        let name_x = layout.style.padding
            + if layout.style.icon_size > 0 {
                layout.style.icon_size + 20
            } else {
                0
            };
        let tested: Vec<_> = layout
            .rows
            .iter()
            .enumerate()
            .map(|(index, row)| {
                let primary = index == 0 && layout.primary_row;
                let quantity = row.quantity.as_ref().unwrap();
                let quantity_x = layout.width - layout.style.padding - quantity.width;
                let name_right =
                    name_x + row.name.lines.iter().map(|line| line.width).max().unwrap();
                let name_color = if primary { PALE_GOLD } else { IVORY };
                let quantity_color = if primary || layout.width == 960 {
                    PALE_GOLD
                } else {
                    MINT
                };
                let mut names = 0;
                let mut quantities = 0;
                for y in row.y..row.y + row.height {
                    for x in name_x - 2..layout.width - layout.style.padding + 3 {
                        let pixel = image.get_pixel(x as u32, y as u32).0;
                        if x < quantity_x - 2 && pixel == name_color {
                            assert!(x <= name_right + 2);
                            assert!(y >= row.y + (row.height - row.name.height) / 2);
                            assert!(y < row.y + (row.height + row.name.height) / 2);
                            names += 1;
                        }
                        if x >= quantity_x - 2 && pixel == quantity_color {
                            assert!(y >= row.y + (row.height - quantity.height) / 2);
                            assert!(y < row.y + (row.height + quantity.height) / 2);
                            quantities += 1;
                        }
                    }
                }
                assert!(name_right + 4 < quantity_x, "name and quantity overlap");
                assert!(
                    names > 75 && quantities > 30,
                    "row {index} did not paint both fields"
                );
                index
            })
            .collect();
        assert_eq!(tested, (0..count).collect::<Vec<_>>());
    }

    #[test]
    fn decoded_result_preserves_every_row_at_the_export_size() {
        for locale in [PictureLocale::En, PictureLocale::Es] {
            for count in [1, 3, 6, 9] {
                let card = craft(locale, count);
                let layout = Layout::measure(&card, NORMAL).unwrap();
                let rgb = decode(&render::render(&card).unwrap());
                assert_eq!(rgb.dimensions(), (768, 137 + count as u32 * 80));
                assert_rows(&rgb, &layout, count);
            }
        }
    }

    #[test]
    fn decoded_recipe_wraps_long_spanish_names_and_preserves_large_values() {
        let card = recipe();
        let layout = Layout::measure(&card, NORMAL).unwrap();
        let rgb = decode(&render::render(&card).unwrap());
        assert_eq!(rgb.dimensions(), (960, layout.height as u32));
        assert!(layout.rows[0].name.lines.len() > 1);
        assert_eq!(
            String::from_utf16(&layout.rows[0].quantity.as_ref().unwrap().text).unwrap(),
            card.rows[0].quantity
        );
        assert_rows(&rgb, &layout, card.rows.len());
    }

    #[test]
    fn oversized_list_retries_without_icons_and_then_reports_a_bounded_failure() {
        let compact = craft(PictureLocale::En, 30);
        assert!(matches!(Layout::measure(&compact, NORMAL), Err(TOO_LARGE)));
        let compact_layout = Layout::measure(&compact, COMPACT).unwrap();
        let rgb = decode(&render::render(&compact).unwrap());
        assert_eq!(rgb.dimensions(), (768, compact_layout.height as u32));
        assert_rows(&rgb, &compact_layout, compact.rows.len());

        assert_eq!(
            render::render(&craft(PictureLocale::En, 64)),
            Err(TOO_LARGE.into())
        );
        let mut output = PngOutput {
            bytes: vec![0; MAX_PNG_BYTES - 1],
            overflow: false,
        };
        assert!(output.write_all(&[0, 0]).is_err());
        assert!(output.overflow);
        assert_eq!(output.bytes.len(), MAX_PNG_BYTES - 1);
    }

    #[test]
    fn safe_packaged_icon_is_painted_and_unavailable_icons_use_neutral_fallback() {
        let mut card = craft(PictureLocale::En, 3);
        card.rows[0].icon = Some("123".into());
        card.rows[1].icon = Some("../untrusted.png".into());
        card.rows[2].icon = Some("456".into());
        let mut icon = Vec::new();
        PngEncoder::new(&mut icon)
            .write_image(
                &[199, 12, 72, 255].repeat(4),
                2,
                2,
                ExtendedColorType::Rgba8,
            )
            .unwrap();
        let calls = RefCell::new(Vec::new());
        let png = render::render_with_icons(&card, |id| {
            calls.borrow_mut().push(id.to_owned());
            (id == "123").then(|| icon.clone())
        })
        .unwrap();
        assert_eq!(calls.into_inner(), ["123", "456"]);
        let rgb = decode(&png);
        let layout = Layout::measure(&card, NORMAL).unwrap();
        let center_x = (NORMAL.padding + NORMAL.icon_size / 2) as u32;
        for (index, expected) in [[199, 12, 72], GOLD, GOLD].into_iter().enumerate() {
            let row = &layout.rows[index];
            assert_eq!(
                rgb.get_pixel(center_x, (row.y + row.height / 2) as u32).0,
                expected
            );
        }
    }

    #[test]
    fn write_synthetic_samples_and_report_timings_when_requested() {
        let Some(folder) = std::env::var_os("BDO_PICTURE_SAMPLE_DIR") else {
            return;
        };
        let folder = std::path::PathBuf::from(folder);
        assert!(folder.is_dir(), "sample folder must already exist");
        let benchmark = craft(PictureLocale::Es, 9);
        let start = Instant::now();
        let png = render::render(&benchmark).unwrap();
        let cold = start.elapsed();
        let mut warm = Vec::new();
        for _ in 0..7 {
            let start = Instant::now();
            let bytes = render::render(&benchmark).unwrap();
            warm.push(start.elapsed());
            assert_eq!(bytes, png);
        }
        println!(
            "9 yields: cold {cold:?}, warm {warm:?}, {} bytes",
            png.len()
        );
        for count in [1, 3, 6, 9] {
            let card = craft(PictureLocale::Es, count);
            fs::write(
                folder.join(format!("synthetic-yields-{count}.png")),
                render::render(&card).unwrap(),
            )
            .unwrap();
        }
        fs::write(
            folder.join("synthetic-recipe.png"),
            render::render(&recipe()).unwrap(),
        )
        .unwrap();
    }
}
