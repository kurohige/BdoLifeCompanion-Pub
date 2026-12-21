//! The `bdomap` URI scheme: serves the real game map from the `map/` folder beside the exe
//! (docs/BARTER_REAL_MAP_DESIGN.md section 1, "How the webview loads the files").
//!
//! Only these file shapes are ever served, and only from that one folder:
//! `manifest.json`, `barter-positions.json`, `tiles/<level>/<x>_<y>.webp`, the one file
//! `terrain/heights.v2.bin` (the 3D height mosaic, about 11 MB, read whole like a tile) and the five
//! files of `fishing/` (docs/FISHING_ZONES_DESIGN.md section 2), each by its exact name. Anything else
//! (a `..`, an absolute path, a backslash, an unknown name, a missing file) is a 404.
//!
//! The webview builds its URLs with `convertFileSrc(path, "bdomap")`, which percent-encodes the
//! whole path: `tiles/3/0_0.webp` arrives as `/tiles%2F3%2F0_0.webp?r=<revision>`. The request
//! path is therefore cut at the query, decoded once, and only the decoded form is checked.
//!
//! No capability permission is needed (a URI scheme is not an IPC command), and
//! `tauri.conf.json` has `"csp": null`. If a CSP is ever added, `img-src` and `connect-src`
//! must allow `http://bdomap.localhost` (the Windows and Android form; `bdomap://localhost`
//! on the other platforms), or the map silently stops loading.
//!
//! Rust only streams the files' bytes: it never parses or re-serialises the JSON.

use std::fs;
use std::path::{Path, PathBuf};
use tauri::http::{header, Method, Response, StatusCode};

/// The scheme name the frontend passes to `convertFileSrc`.
pub const SCHEME: &str = "bdomap";

/// The two JSON files the map folder may hold.
const JSON_FILES: [&str; 2] = ["manifest.json", "barter-positions.json"];

/// The height mosaic: exactly this path, no other name under `terrain/`.
const HEIGHTS_FILE: &str = "terrain/heights.v2.bin";

/// The five fishing files: exactly these paths, no other name under `fishing/`.
const FISHING_FILES: [&str; 5] = [
    "fishing/fishing-zones.json",
    "fishing/fishing-fish.json",
    "fishing/zone-polygons.bin",
    "fishing/zone-spans.bin",
    "fishing/zone-index.bin",
];

/// Tiles never change under a given `?r=<revision>`, so the webview may keep them.
const TILE_CACHE: &str = "max-age=31536000, immutable";

/// Decodes `%XX` escapes once. `None` on a malformed escape, a non-ASCII byte or a control
/// character: no file the folder may serve has any of those in its name.
fn percent_decode_once(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            let hi = (hex[0] as char).to_digit(16)?;
            let lo = (hex[1] as char).to_digit(16)?;
            out.push((hi * 16 + lo) as u8);
            i += 3;
        } else {
            out.push(b);
            i += 1;
        }
    }
    if out.iter().any(|&b| !b.is_ascii() || b.is_ascii_control()) {
        return None;
    }
    String::from_utf8(out).ok()
}

/// Windows device names: a folder by one of these names opens a device, not a folder.
fn is_reserved_device_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit())
}

/// A level id as the manifest allows it (`parseMapManifest`): letters, digits and `-`, one to
/// eight characters.
fn is_level_id(s: &str) -> bool {
    (1..=8).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && !is_reserved_device_name(s)
}

/// `<x>_<y>.webp` with x and y one to three digits.
fn is_tile_name(s: &str) -> bool {
    let Some(stem) = s.strip_suffix(".webp") else { return false };
    let Some((x, y)) = stem.split_once('_') else { return false };
    let digits = |p: &str| (1..=3).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit());
    digits(x) && digits(y)
}

/// The decoded, relative path if it is one of the allowed shapes, as its parts.
fn allowed_parts(decoded: &str) -> Option<Vec<&str>> {
    if JSON_FILES.contains(&decoded) {
        return Some(vec![decoded]);
    }
    if decoded == HEIGHTS_FILE || FISHING_FILES.contains(&decoded) {
        return Some(decoded.split('/').collect());
    }
    let parts: Vec<&str> = decoded.split('/').collect();
    match parts.as_slice() {
        ["tiles", level, file] if is_level_id(level) && is_tile_name(file) => Some(parts),
        _ => None,
    }
}

/// The file a `bdomap` request may read, or `None` (serve a 404).
///
/// `uri_path` is the request's path as the webview sent it (a query string, if still attached,
/// is ignored). It is decoded once and must then be exactly one of the allowed shapes; the file
/// must exist, be a file, and (after following any link) still lie inside `map_dir`.
pub fn resolve_map_request(map_dir: &Path, uri_path: &str) -> Option<PathBuf> {
    let raw = uri_path.split(['?', '#']).next().unwrap_or("");
    let raw = raw.strip_prefix('/').unwrap_or(raw);
    let decoded = percent_decode_once(raw)?;
    let parts = allowed_parts(&decoded)?;

    let mut path = map_dir.to_path_buf();
    for p in &parts {
        path.push(p);
    }
    let root = map_dir.canonicalize().ok()?;
    let real = path.canonicalize().ok()?;
    if !real.starts_with(&root) || !real.is_file() {
        return None;
    }
    Some(real)
}

fn not_found() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Vec::new())
        .unwrap()
}

/// The full response to a `bdomap` request. Reads the disk, so call it off the UI thread.
///
/// `Access-Control-Allow-Origin: *`: the app page (`http://tauri.localhost`, or the dev server)
/// is another origin than `http://bdomap.localhost`, and the store reads the JSON and probes
/// tiles with `fetch`. The files are the static map only, and the scheme exists only inside
/// this app's webview.
pub fn respond(map_dir: &Path, method: &Method, uri_path: &str) -> Response<Vec<u8>> {
    if method != Method::GET && method != Method::HEAD {
        return Response::builder()
            .status(StatusCode::METHOD_NOT_ALLOWED)
            .header(header::ALLOW, "GET, HEAD")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Vec::new())
            .unwrap();
    }
    let Some(path) = resolve_map_request(map_dir, uri_path) else { return not_found() };
    let Ok(bytes) = fs::read(&path) else { return not_found() };
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let (content_type, cache) = if ext == "webp" {
        ("image/webp", TILE_CACHE)
    } else if ext == "bin" {
        // Like a tile: it only changes with the folder, and the URL carries `?r=<revision>`.
        ("application/octet-stream", TILE_CACHE)
    } else {
        // The manifest is asked for without a revision, so it must never be kept stale.
        ("application/json", "no-cache")
    };
    let body = if method == Method::HEAD { Vec::new() } else { bytes };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, cache)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(body)
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A map folder with one file of each allowed shape, plus a secret file beside it.
    struct Fixture {
        base: PathBuf,
        map: PathBuf,
    }

    impl Fixture {
        fn new(tag: &str) -> Self {
            let base = std::env::temp_dir().join(format!("bdo-map-protocol-{}-{}", tag, std::process::id()));
            let _ = fs::remove_dir_all(&base);
            let map = base.join("map");
            fs::create_dir_all(map.join("tiles").join("3")).unwrap();
            fs::create_dir_all(map.join("tiles").join("0")).unwrap();
            fs::create_dir_all(map.join("tiles").join("hi-res")).unwrap();
            fs::write(map.join("manifest.json"), b"{\"m\":1}").unwrap();
            fs::write(map.join("barter-positions.json"), b"{\"p\":1}").unwrap();
            fs::write(map.join("tiles").join("3").join("0_0.webp"), b"RIFF3").unwrap();
            fs::write(map.join("tiles").join("0").join("14_11.webp"), b"RIFF0").unwrap();
            fs::write(map.join("tiles").join("0").join("999_999.webp"), b"RIFFmax").unwrap();
            fs::write(map.join("tiles").join("hi-res").join("1_2.webp"), b"RIFFh").unwrap();
            fs::create_dir_all(map.join("terrain")).unwrap();
            fs::write(map.join("terrain").join("heights.v2.bin"), [1u8, 2, 3, 4]).unwrap();
            fs::write(map.join("terrain").join("other.bin"), b"other").unwrap();
            fs::create_dir_all(map.join("fishing")).unwrap();
            for name in ["fishing-zones.json", "fishing-fish.json", "zone-polygons.bin", "zone-spans.bin", "zone-index.bin", "other.bin"] {
                fs::write(map.join("fishing").join(name), name.as_bytes()).unwrap();
            }
            fs::write(map.join("notes.txt"), b"not served").unwrap();
            fs::write(map.join("tiles").join("3").join("0_0.png"), b"png").unwrap();
            fs::create_dir_all(base.join("data")).unwrap();
            fs::write(base.join("data").join("settings.json"), b"secret").unwrap();
            fs::write(base.join("manifest.json"), b"outside").unwrap();
            Fixture { base, map }
        }

        fn ok(&self, uri: &str) -> bool {
            resolve_map_request(&self.map, uri).is_some()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn serves_the_allowed_shapes_plain() {
        let f = Fixture::new("plain");
        assert!(f.ok("/manifest.json"));
        assert!(f.ok("/barter-positions.json"));
        assert!(f.ok("/tiles/3/0_0.webp"));
        assert!(f.ok("/tiles/0/14_11.webp"));
        assert!(f.ok("/tiles/0/999_999.webp"));
        assert!(f.ok("/tiles/hi-res/1_2.webp"));
        // Without the leading slash too.
        assert!(f.ok("tiles/3/0_0.webp"));
    }

    #[test]
    fn serves_the_shape_convert_file_src_sends() {
        let f = Fixture::new("encoded");
        assert!(f.ok("/tiles%2F3%2F0_0.webp"));
        assert!(f.ok("/tiles%2f3%2f0_0.webp"), "lower-case hex is valid percent-encoding");
        assert!(f.ok("/tiles%2F3%2F0_0.webp?r=2026-12-18T10%3A00%3A00Z"));
        assert!(f.ok("/manifest.json?r=x"));
        assert!(f.ok("/barter-positions.json#frag"));
        let p = resolve_map_request(&f.map, "/tiles%2F0%2F14_11.webp?r=1").unwrap();
        assert_eq!(fs::read(p).unwrap(), b"RIFF0");
    }

    #[test]
    fn refuses_parent_segments_plain_and_encoded() {
        let f = Fixture::new("dotdot");
        for uri in [
            "/../data/settings.json",
            "/../manifest.json",
            "/tiles/../manifest.json",
            "/tiles/3/../../manifest.json",
            "/tiles/../../data/settings.json",
            "/%2E%2E/manifest.json",
            "/%2e%2e%2fmanifest.json",
            "/tiles%2F..%2F..%2Fdata%2Fsettings.json",
            "/tiles%2F%2E%2E%2F3%2F0_0.webp",
            "/tiles/../tiles/3/0_0.webp",
            "/tiles/./3/0_0.webp",
            "/./manifest.json",
            "/tiles/../",
            "/..",
            "/.",
        ] {
            assert!(!f.ok(uri), "must refuse {uri}");
        }
    }

    #[test]
    fn refuses_doubly_encoded_traversal() {
        let f = Fixture::new("double");
        // Decoded once these still hold `%2E` / `%2F`: not an allowed shape.
        for uri in [
            "/%252E%252E/manifest.json",
            "/%252e%252e%252fdata%252fsettings.json",
            "/tiles%252F3%252F0_0.webp",
            "/tiles%252F%252E%252E%252Fmanifest.json",
            "/manifest%252Ejson",
        ] {
            assert!(!f.ok(uri), "must refuse {uri}");
        }
    }

    #[test]
    fn refuses_absolute_paths() {
        let f = Fixture::new("absolute");
        let outside = f.base.join("data").join("settings.json");
        let abs = outside.to_string_lossy().to_string();
        let abs_slash = abs.replace('\\', "/");
        for uri in [
            abs.clone(),
            format!("/{abs}"),
            format!("/{abs_slash}"),
            "//manifest.json".to_string(),
            "/%2Fmanifest.json".to_string(),
            "/%2F%2Fserver%2Fshare%2Fmanifest.json".to_string(),
            "/C:/Windows/win.ini".to_string(),
            "/C%3A%5CWindows%5Cwin.ini".to_string(),
            "/\\\\server\\share\\manifest.json".to_string(),
        ] {
            assert!(!f.ok(&uri), "must refuse {uri}");
        }
    }

    #[test]
    fn refuses_backslashes() {
        let f = Fixture::new("backslash");
        for uri in [
            "/tiles\\3\\0_0.webp",
            "/tiles%5C3%5C0_0.webp",
            "/tiles/3\\0_0.webp",
            "/..\\manifest.json",
            "/%2E%2E%5Cmanifest.json",
        ] {
            assert!(!f.ok(uri), "must refuse {uri}");
        }
    }

    #[test]
    fn serves_only_the_one_terrain_file() {
        let f = Fixture::new("terrain");
        assert!(f.ok("/terrain/heights.v2.bin"));
        assert!(f.ok("/terrain%2Fheights.v2.bin?r=2026-12-18T10%3A00%3A00Z"));
        assert!(f.ok("terrain/heights.v2.bin"));
        for uri in [
            "/terrain/../x",
            "/terrain/../manifest.json",
            "/terrain%2F..%2Fmanifest.json",
            "/terrain/other.bin",
            "/terrain/Heights.bin",
            "/terrain/heights.bin",
            "/terrain/heights.v2.bin/",
            "/terrain/heights.v2.bin.bak",
            "/terrain/sub/heights.v2.bin",
            "/terrain",
            "/terrain/",
            "/Terrain/heights.v2.bin",
            "/heights.v2.bin",
            "/tiles/terrain/heights.v2.bin",
            "/terrain%5Cheights.v2.bin",
            "/terrain%252Fheights.v2.bin",
        ] {
            assert!(!f.ok(uri), "must refuse {uri}");
        }
    }

    const FISHING_PATHS: [&str; 5] = [
        "fishing/fishing-zones.json",
        "fishing/fishing-fish.json",
        "fishing/zone-polygons.bin",
        "fishing/zone-spans.bin",
        "fishing/zone-index.bin",
    ];

    #[test]
    fn serves_the_five_fishing_files_plain_and_encoded() {
        let f = Fixture::new("fishing");
        for p in FISHING_PATHS {
            assert!(f.ok(&format!("/{p}")), "plain {p}");
            assert!(f.ok(p), "no leading slash {p}");
            let enc = p.replace('/', "%2F");
            assert!(f.ok(&format!("/{enc}")), "encoded {p}");
            assert!(f.ok(&format!("/{enc}?r=2026-12-18T20%3A00%3A00Z")), "encoded with revision {p}");
        }
    }

    #[test]
    fn refuses_everything_else_under_fishing() {
        let f = Fixture::new("fishing-refuse");
        for uri in [
            "/fishing/other.bin",
            "/fishing/../manifest.json",
            "/fishing%2F..%2Fmanifest.json",
            "/fishing%252F..%252Fmanifest.json",
            "/fishing%252Fzone-spans.bin",
            "/fishing/zone-spans.bin/",
            "/fishing/zone-spans.bin.bak",
            "/fishing/Zone-Spans.bin",
            "/fishing/sub/zone-spans.bin",
            "/fishing/./zone-spans.bin",
            "/fishing//zone-spans.bin",
            "/fishing\\zone-spans.bin",
            "/fishing%5Czone-spans.bin",
            "/Fishing/zone-spans.bin",
            "/fishing",
            "/fishing/",
            "/tiles/fishing/zone-spans.bin",
            "/terrain/zone-spans.bin",
            "/zone-spans.bin",
        ] {
            assert!(!f.ok(uri), "must refuse {uri}");
        }
    }

    #[test]
    fn fishing_files_get_their_content_types() {
        let f = Fixture::new("fishing-respond");
        for p in ["fishing/fishing-zones.json", "fishing/fishing-fish.json"] {
            let res = respond(&f.map, &Method::GET, &format!("/{}", p.replace('/', "%2F")));
            assert_eq!(res.status(), StatusCode::OK);
            assert_eq!(res.headers()[header::CONTENT_TYPE], "application/json");
        }
        for p in ["fishing/zone-polygons.bin", "fishing/zone-spans.bin", "fishing/zone-index.bin"] {
            let res = respond(&f.map, &Method::GET, &format!("/{}?r=x", p.replace('/', "%2F")));
            assert_eq!(res.status(), StatusCode::OK);
            assert_eq!(res.headers()[header::CONTENT_TYPE], "application/octet-stream");
            assert_eq!(res.body(), p.rsplit('/').next().unwrap().as_bytes());
        }
        assert_eq!(respond(&f.map, &Method::GET, "/fishing/other.bin").status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn terrain_is_served_as_octet_stream() {
        let f = Fixture::new("terrain-respond");
        let res = respond(&f.map, &Method::GET, "/terrain%2Fheights.v2.bin?r=abc");
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "application/octet-stream");
        assert_eq!(res.headers()[header::CACHE_CONTROL], TILE_CACHE);
        assert_eq!(res.body(), &[1u8, 2, 3, 4]);
        let head = respond(&f.map, &Method::HEAD, "/terrain/heights.v2.bin");
        assert!(head.body().is_empty());
        assert_eq!(respond(&f.map, &Method::GET, "/terrain/other.bin").status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn a_full_size_terrain_file_is_read_whole() {
        // 2561 x 2177 u16 samples, the real size: fs::read takes it in one go.
        let f = Fixture::new("terrain-big");
        let size = 2561 * 2177 * 2;
        fs::write(f.map.join("terrain").join("heights.v2.bin"), vec![7u8; size]).unwrap();
        let res = respond(&f.map, &Method::GET, "/terrain/heights.v2.bin");
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.body().len(), size);
    }

    #[test]
    fn refuses_unknown_names_and_shapes() {
        let f = Fixture::new("unknown");
        for uri in [
            "/",
            "",
            "/notes.txt",
            "/Manifest.json",
            "/MANIFEST.JSON",
            "/manifest.json/",
            "/manifest.json.bak",
            "/settings.json",
            "/tiles",
            "/tiles/3",
            "/tiles/3/",
            "/tiles/3/0_0.png",
            "/tiles/3/0_0.WEBP",
            "/tiles/3/0-0.webp",
            "/tiles/3/0_0_0.webp",
            "/tiles/3/_0.webp",
            "/tiles/3/0_.webp",
            "/tiles/3/1000_0.webp",
            "/tiles/3/0_1000.webp",
            "/tiles/3/a_0.webp",
            "/tiles/3/0_0.webp.webp",
            "/tiles/3/0_0.webp%00",
            "/tiles/3/0_0.webp%00.png",
            "/tiles/3/sub/0_0.webp",
            "/Tiles/3/0_0.webp",
            "/tile/3/0_0.webp",
            "/map/manifest.json",
            "/tiles//3/0_0.webp",
            "/tiles/3//0_0.webp",
            "/%",
            "/%2",
            "/%zz",
            "/manifest%2",
            "/tiles%2F3%2F0_0.webp%",
            "/caf%C3%A9.json",
        ] {
            assert!(!f.ok(uri), "must refuse {uri:?}");
        }
    }

    #[test]
    fn level_id_rules() {
        assert!(is_level_id("0"));
        assert!(is_level_id("3"));
        assert!(is_level_id("hi-res"));
        assert!(is_level_id("abcdefgh"), "eight characters is the limit");
        assert!(!is_level_id(""));
        assert!(!is_level_id("abcdefghi"), "nine characters is too long");
        assert!(!is_level_id("."));
        assert!(!is_level_id(".."));
        assert!(!is_level_id("a.b"));
        assert!(!is_level_id("a_b"));
        assert!(!is_level_id("a b"));
        assert!(!is_level_id("a%2F"));
        assert!(!is_level_id("CON"));
        assert!(!is_level_id("nul"));
        assert!(!is_level_id("Com1"));
        assert!(!is_level_id("LPT9"));
        assert!(is_level_id("COM"), "only COM<digit> is a device");
        assert!(is_level_id("con1"), "CON takes no digit");

        let f = Fixture::new("levels");
        assert!(!f.ok("/tiles/abcdefghi/0_0.webp"));
        assert!(!f.ok("/tiles/../0_0.webp"));
        assert!(!f.ok("/tiles/a_b/0_0.webp"));
        assert!(!f.ok("/tiles/CON/0_0.webp"));
        assert!(!f.ok("/tiles/7/0_0.webp"), "a well-formed level that is not on disk");
    }

    #[test]
    fn refuses_missing_files_and_folders() {
        let f = Fixture::new("missing");
        assert!(!f.ok("/tiles/3/1_1.webp"));
        assert!(!f.ok("/tiles/2/0_0.webp"));
        fs::create_dir_all(f.map.join("tiles").join("3").join("5_5.webp")).unwrap();
        assert!(!f.ok("/tiles/3/5_5.webp"), "a folder named like a tile is not a file");
        let gone = f.base.join("no-map-here");
        assert!(resolve_map_request(&gone, "/manifest.json").is_none(), "no map folder at all");
    }

    #[test]
    fn respond_sets_type_cache_and_status() {
        let f = Fixture::new("respond");
        let tile = respond(&f.map, &Method::GET, "/tiles%2F3%2F0_0.webp?r=abc");
        assert_eq!(tile.status(), StatusCode::OK);
        assert_eq!(tile.headers()[header::CONTENT_TYPE], "image/webp");
        assert_eq!(tile.headers()[header::CACHE_CONTROL], TILE_CACHE);
        assert_eq!(tile.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert_eq!(tile.body(), b"RIFF3");

        let manifest = respond(&f.map, &Method::GET, "/manifest.json");
        assert_eq!(manifest.status(), StatusCode::OK);
        assert_eq!(manifest.headers()[header::CONTENT_TYPE], "application/json");
        assert_eq!(manifest.headers()[header::CACHE_CONTROL], "no-cache");
        assert_eq!(manifest.body(), b"{\"m\":1}");

        let head = respond(&f.map, &Method::HEAD, "/barter-positions.json");
        assert_eq!(head.status(), StatusCode::OK);
        assert!(head.body().is_empty());

        let missing = respond(&f.map, &Method::GET, "/tiles/3/9_9.webp");
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert!(missing.body().is_empty());
        assert_eq!(missing.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");

        let escape = respond(&f.map, &Method::GET, "/..%2Fdata%2Fsettings.json");
        assert_eq!(escape.status(), StatusCode::NOT_FOUND);
        assert!(escape.body().is_empty());

        let post = respond(&f.map, &Method::POST, "/manifest.json");
        assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert!(post.body().is_empty());
    }

    /// A link inside the map folder that points outside it is refused. Creating a directory
    /// symlink on Windows needs a privilege most accounts lack, so the test skips itself when
    /// the link cannot be made.
    #[test]
    fn refuses_a_link_that_leaves_the_folder() {
        let f = Fixture::new("link");
        let outside = f.base.join("data");
        let link = f.map.join("tiles").join("9");
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(&outside, &link).is_ok();
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&outside, &link).is_ok();
        if !made {
            eprintln!("symlink not permitted here; link case not exercised");
            return;
        }
        fs::write(outside.join("0_0.webp"), b"outside").unwrap();
        assert!(!f.ok("/tiles/9/0_0.webp"));
    }
}
