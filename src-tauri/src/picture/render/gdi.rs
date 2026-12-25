use std::ptr::{null_mut, NonNull};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{COLORREF, HANDLE, SIZE};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, GdiFlush,
    GetTextExtentPoint32W, SelectObject, SetBkMode, SetTextColor, TextOutW, ANTIALIASED_QUALITY,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH,
    DIB_RGB_COLORS, HBITMAP, HDC, HFONT, HGDIOBJ, OUT_DEFAULT_PRECIS, TRANSPARENT,
};

pub(super) const FAILED: &str = "pictureRenderFailed";

pub(super) struct Font(HFONT);

impl Font {
    pub(super) fn new(face: PCWSTR, size: i32, weight: i32) -> Result<Self, &'static str> {
        let font = unsafe {
            CreateFontW(
                -size,
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                DEFAULT_CHARSET.0.into(),
                OUT_DEFAULT_PRECIS.0.into(),
                CLIP_DEFAULT_PRECIS.0.into(),
                ANTIALIASED_QUALITY.0.into(),
                DEFAULT_PITCH.0.into(),
                face,
            )
        };
        if font.0.is_null() {
            return Err(FAILED);
        }
        Ok(Self(font))
    }
}

impl Drop for Font {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(HGDIOBJ(self.0 .0));
        }
    }
}

pub(super) struct Canvas {
    dc: HDC,
    bitmap: HBITMAP,
    original_bitmap: HGDIOBJ,
    bits: NonNull<u8>,
    width: usize,
    height: usize,
}

impl Canvas {
    pub(super) fn new(width: i32, height: i32) -> Result<Self, &'static str> {
        let dc = unsafe { CreateCompatibleDC(HDC::default()) };
        if dc.0.is_null() {
            return Err(FAILED);
        }

        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = null_mut();
        let bitmap = match unsafe {
            CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, HANDLE::default(), 0)
        } {
            Ok(bitmap) => bitmap,
            Err(_) => {
                unsafe {
                    let _ = DeleteDC(dc);
                }
                return Err(FAILED);
            }
        };
        let original_bitmap = unsafe { SelectObject(dc, HGDIOBJ(bitmap.0)) };
        let Some(bits) = NonNull::new(bits.cast()).filter(|_| !original_bitmap.0.is_null()) else {
            unsafe {
                let _ = DeleteDC(dc);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
            }
            return Err(FAILED);
        };

        let canvas = Self {
            dc,
            bitmap,
            original_bitmap,
            bits,
            width: width as usize,
            height: height as usize,
        };
        if unsafe { SetBkMode(dc, TRANSPARENT) } == 0 {
            return Err(FAILED);
        }
        Ok(canvas)
    }

    fn with_font<T>(
        &self,
        font: &Font,
        action: impl FnOnce(HDC) -> Result<T, &'static str>,
    ) -> Result<T, &'static str> {
        let original = unsafe { SelectObject(self.dc, HGDIOBJ(font.0 .0)) };
        if original.0.is_null() {
            return Err(FAILED);
        }
        let result = action(self.dc);
        unsafe { SelectObject(self.dc, original) };
        result
    }

    pub(super) fn measure(&self, font: &Font, text: &[u16]) -> Result<SIZE, &'static str> {
        self.with_font(font, |dc| {
            let mut size = SIZE::default();
            unsafe { GetTextExtentPoint32W(dc, text, &mut size) }
                .ok()
                .map_err(|_| FAILED)?;
            Ok(size)
        })
    }

    pub(super) fn draw(
        &self,
        font: &Font,
        text: &[u16],
        x: i32,
        y: i32,
        [r, g, b]: [u8; 3],
    ) -> Result<(), &'static str> {
        self.with_font(font, |dc| {
            unsafe {
                SetTextColor(dc, COLORREF(u32::from_le_bytes([r, g, b, 0])));
                TextOutW(dc, x, y, text)
            }
            .ok()
            .map_err(|_| FAILED)
        })
    }

    pub(super) fn pixels(&mut self) -> Result<&mut [u8], &'static str> {
        unsafe {
            GdiFlush().ok().map_err(|_| FAILED)?;
            // The selected top-down, 32-bit DIB owns tightly packed BGRA rows until Drop.
            Ok(std::slice::from_raw_parts_mut(
                self.bits.as_ptr(),
                self.width * self.height * 4,
            ))
        }
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.original_bitmap);
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            let _ = DeleteDC(self.dc);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::core::w;

    #[test]
    fn unicode_measurement_and_paint_agree_on_offscreen_bitmap() {
        let font = Font::new(w!("Segoe UI"), 32, 500).unwrap();
        for (locale, label) in [
            ("en", "Alchemy · 1 batch × 42"),
            ("es", "Alquimia · 1 lote × 42, piñón y ámbar"),
        ] {
            let mut canvas = Canvas::new(650, 90).unwrap();
            canvas.pixels().unwrap().fill(0);
            let wide: Vec<u16> = label.encode_utf16().collect();
            let size = canvas.measure(&font, &wide).unwrap();
            assert!(size.cx > 0 && size.cy > 0);
            canvas.draw(&font, &wide, 12, 12, [255; 3]).unwrap();
            let points: Vec<_> = canvas
                .pixels()
                .unwrap()
                .chunks_exact(4)
                .enumerate()
                .filter(|(_, px)| px[0] != 0)
                .map(|(i, _)| (i as i32 % 650, i as i32 / 650))
                .collect();
            println!(
                "{locale}: {} × {} px, {} ink pixels",
                size.cx,
                size.cy,
                points.len()
            );
            assert!(points.len() > 350);
            assert!(points
                .iter()
                .all(|&(x, y)| (10..14 + size.cx).contains(&x) && (12..12 + size.cy).contains(&y)));
        }
    }
}
