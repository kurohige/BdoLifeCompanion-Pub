use super::*;
use crate::discord::{service_tests::TestChannels, upload::Http};
use http_body_util::BodyExt;
use std::sync::atomic::{AtomicUsize, Ordering};
use PictureOutcome::*;

#[derive(Clone, Default)]
struct Capture {
    calls: Arc<AtomicUsize>,
    captured: Arc<Mutex<Option<(String, Vec<u8>)>>>,
    status: u16,
    global: bool,
}
impl Http for Capture {
    async fn execute(
        self,
        _: &reqwest::Client,
        mut request: reqwest::Request,
    ) -> Result<reqwest::Response, PictureOutcome> {
        self.calls.fetch_add(1, Ordering::Relaxed);
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(request.url().scheme(), "https");
        assert_eq!(request.url().host_str(), Some("discord.com"));
        assert_eq!(request.url().query(), Some("wait=true"));
        assert!(request.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("multipart/form-data; boundary="));
        let body = request
            .body_mut()
            .take()
            .unwrap()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        *self.captured.lock().unwrap() = Some((request.url().path().into(), body.to_vec()));
        match self.status {
            0 => Err(Unconfirmed), // Simulate timeout after submission.
            1 => Err(Offline),
            n => Ok(http::Response::builder()
                .status(n)
                .header("Retry-After", "1")
                .body(json!({"retry_after":2.5,"global":self.global}).to_string())
                .unwrap()
                .into()),
        }
    }
}
fn choice(id: &str, n: u64) -> SendChoice {
    SendChoice {
        preview_id: id.to_owned().try_into().unwrap(),
        channel_id: format!("{n:032x}").try_into().unwrap(),
        revision: 1.try_into().unwrap(),
    }
}
fn start(
    state: &Pictures,
    channels: &TestChannels,
    key: &str,
    dir: &Path,
    capture: &Capture,
) -> tokio::task::JoinHandle<PictureOutcome> {
    let (state, gateway, key, dir, http) = (
        state.clone(),
        channels.gateway(),
        key.to_owned(),
        dir.to_owned(),
        capture.clone(),
    );
    tokio::spawn(async move {
        state
            .send(gateway, key, dir, Arc::new(|_| None), http)
            .await
    })
}
fn multipart(body: &[u8], preview: &PicturePreview) {
    let find = |s: &[u8]| body.windows(s.len()).position(|v| v == s).unwrap();
    let boundary = &body[..find(b"\r\n")];
    let json_start = find(b"\r\n\r\n") + 4;
    let json_end = json_start
        + body[json_start..]
            .windows(boundary.len())
            .position(|v| v == boundary)
            .unwrap()
        - 2;
    assert!(std::str::from_utf8(&body[..json_start])
        .unwrap()
        .contains("name=\"payload_json\""));
    let payload: Value = serde_json::from_slice(&body[json_start..json_end]).unwrap();
    assert_eq!(
        payload,
        json!({"attachments":[{"id":0,"filename":"picture.png","description":preview.description}],
        "allowed_mentions":{"parse":[]}})
    );
    let image = find(b"\x89PNG\r\n\x1a\n");
    let headers = std::str::from_utf8(&body[json_end..image])
        .unwrap()
        .to_lowercase();
    assert!(headers.contains("name=\"files[0]\"; filename=\"picture.png\""));
    assert!(headers.contains("content-type: image/png"));
    assert_eq!(body[image..image + preview.png.len()], preview.png);
    let tail = &body[image + preview.png.len()..];
    assert_eq!(tail, [b"\r\n".as_slice(), boundary, b"--\r\n"].concat());
}

#[test]
fn captured_png_matches_preview_and_save_with_one_claim_and_latest_selection() {
    block_on(async {
        let dir = directory("exact");
        let log = dir.join(GATHERING_SESSIONS.name);
        let path = dir.join("export.png");
        fs::write(&log, fixture(4)).unwrap();
        let channels = TestChannels::new().await;
        let state = Pictures::default();
        let ready = state
            .prepare(
                input(&body(request())).unwrap(),
                dir.clone(),
                Arc::new(|_| None),
            )
            .await
            .unwrap();
        let wire: PicturePreview =
            serde_json::from_value(serde_json::to_value(&ready).unwrap()).unwrap();
        let id = wire.preview_id.as_str();
        let first = state
            .select(channels.gateway(), choice(id, 1), 1)
            .await
            .unwrap();
        let second = state
            .select(channels.gateway(), choice(id, 2), 3)
            .await
            .unwrap();
        assert_eq!(
            state.select(channels.gateway(), choice(id, 1), 2).await,
            Err(Stale)
        );
        state.revoke(first.ticket.as_str()).unwrap();
        let http = Capture {
            status: 200,
            ..Default::default()
        };
        assert_eq!(
            start(&state, &channels, first.ticket.as_str(), &dir, &http)
                .await
                .unwrap(),
            Stale
        );
        assert_eq!(
            state
                .save(
                    id.into(),
                    Some(path.clone()),
                    dir.clone(),
                    Arc::new(|_| None)
                )
                .await,
            Saved
        );
        assert_eq!(http.calls.load(Ordering::Relaxed), 0);
        let a = start(&state, &channels, second.ticket.as_str(), &dir, &http);
        let b = start(&state, &channels, second.ticket.as_str(), &dir, &http);
        let results = [a.await.unwrap(), b.await.unwrap()];
        assert_eq!(results.iter().filter(|v| **v == Sent).count(), 1);
        assert_eq!(http.calls.load(Ordering::Relaxed), 1);
        assert_eq!(
            state.select(channels.gateway(), choice(id, 1), 4).await,
            Err(Stale)
        );
        assert_eq!(
            start(
                &Pictures::default(),
                &channels,
                second.ticket.as_str(),
                &dir,
                &http
            )
            .await
            .unwrap(),
            Stale
        );
        assert_eq!(fs::read(&path).unwrap(), wire.png);
        let (endpoint, bytes) = http.captured.lock().unwrap().take().unwrap();
        assert_eq!(endpoint, "/api/webhooks/3/fixture");
        multipart(&bytes, &wire);
        assert_eq!(fs::read(&log).unwrap(), fixture(4));
        fs::remove_file(path).unwrap();
        fs::remove_file(log).unwrap();
        fs::remove_dir(dir).unwrap();
    });
}

async fn generic(state: &Pictures) -> Ready {
    state
        .prepare_card(None, PictureLocale::En, PathBuf::new(), Arc::new(|_| None))
        .await
        .unwrap()
}

#[test]
fn rechecks_disposal_history_replacement_expiry_and_private_conflict() {
    block_on(async {
        let dir = directory("changed");
        let log = dir.join(GATHERING_SESSIONS.name);
        let state = Pictures::default();
        let http = Capture {
            status: 200,
            ..Default::default()
        };
        for reason in [
            "source", "replace", "close", "revoke", "clear", "expired", "private", "new", "during",
        ] {
            let channels = TestChannels::new().await;
            fs::write(&log, fixture(1)).unwrap();
            let ready = state
                .prepare(
                    input(&body(request())).unwrap(),
                    dir.clone(),
                    Arc::new(|_| None),
                )
                .await
                .unwrap();
            let id = ready.0.preview.preview_id.as_str();
            let auth = state
                .select(channels.gateway(), choice(id, 1), 1)
                .await
                .unwrap();
            let key = auth.ticket.as_str();
            match reason {
                "source" => fs::write(&log, fixture(44)).unwrap(),
                "replace" => channels.replace().await,
                "close" => state.dispose(id).unwrap(),
                "revoke" => state.revoke(key).unwrap(),
                "clear" => drop(state.clearing()),
                "expired" => {
                    drop(ready);
                    let mut slot = state.lock().unwrap();
                    Arc::get_mut(slot.current.as_mut().unwrap())
                        .unwrap()
                        .expires = Instant::now();
                }
                "private" => channels.private_conflict(),
                "new" => {
                    generic(&state).await;
                }
                "during" => {
                    let held = channels.hold_config().await;
                    let sending = start(&state, &channels, key, &dir, &http);
                    tokio::time::timeout(Duration::from_secs(3), async {
                        // Never probe `sending` itself: holding it for an instant refuses the send.
                        while !state.lock().unwrap().delivery.claimed {
                            tokio::task::yield_now().await
                        }
                    })
                    .await
                    .unwrap();
                    state.dispose(id).unwrap();
                    drop(held);
                    assert_eq!(sending.await.unwrap(), Cancelled);
                }
                _ => unreachable!(),
            }
            assert!(matches!(
                start(&state, &channels, key, &dir, &http).await.unwrap(),
                Stale | Invalid
            ));
            assert_eq!(http.calls.load(Ordering::Relaxed), 0, "{reason}");
        }
        fs::remove_file(log).unwrap();
        fs::remove_dir(dir).unwrap();
    });
}

#[test]
fn picture_delivery_outcomes_cooldown_and_save_after_failure() {
    block_on(async {
        let state = Pictures::default();
        let dir = directory("outcomes");
        for (code, expected, global) in [
            (0, Unconfirmed, false),
            (1, Offline, false),
            (204, Unconfirmed, false),
            (302, Unconfirmed, false),
            (500, Unconfirmed, false),
            (400, Rejected, false),
            (413, Rejected, false),
            (403, Invalid, false),
            (429, Cooldown, false),
            (429, Cooldown, true),
        ] {
            let channels = TestChannels::new().await;
            let http = Capture {
                status: code,
                global,
                ..Default::default()
            };
            let ready = generic(&state).await;
            let id = ready.0.preview.preview_id.as_str();
            let auth = state
                .select(channels.gateway(), choice(id, 1), 1)
                .await
                .unwrap();
            assert_eq!(
                start(&state, &channels, auth.ticket.as_str(), &dir, &http)
                    .await
                    .unwrap(),
                expected
            );
            assert_eq!(
                start(&state, &channels, auth.ticket.as_str(), &dir, &http)
                    .await
                    .unwrap(),
                Stale
            );
            let path = dir.join("test.png");
            assert_eq!(
                state
                    .save(
                        id.into(),
                        Some(path.clone()),
                        dir.clone(),
                        Arc::new(|_| None)
                    )
                    .await,
                Saved
            );
            assert_eq!(fs::read(&path).unwrap(), ready.0.preview.png);
            fs::remove_file(path).unwrap();
            if code == 429 {
                let fresh = generic(&state).await;
                let id = fresh.0.preview.preview_id.as_str();
                channels.advance(2499);
                let expected = if global {
                    vec!["Guild", "Kitchen"]
                } else {
                    vec!["Guild"]
                };
                assert_eq!(channels.cooled().await, expected);
                assert_eq!(
                    state.select(channels.gateway(), choice(id, 1), 1).await,
                    Err(Cooldown)
                );
                let b = state.select(channels.gateway(), choice(id, 2), 2).await;
                if global {
                    assert_eq!(b, Err(Cooldown));
                    // Private worker uses the same global deadline.
                    assert!(channels.alert_test_blocked().await);
                } else {
                    assert!(b.is_ok())
                }
                channels.advance(1);
                assert!(channels.cooled().await.is_empty());
                assert!(state
                    .select(channels.gateway(), choice(id, 1), 3)
                    .await
                    .is_ok());
            }
            assert_eq!(http.calls.load(Ordering::Relaxed), 1);
        }
        fs::remove_dir(dir).unwrap();
    });
}

#[test]
fn description_is_bounded_before_publication() {
    let mut card = test_card(PictureLocale::Es);
    card.details.push("🐟".repeat(900));
    let alt = description(&card);
    assert!(alt.encode_utf16().count() <= 1024);
    assert!(alt.ends_with('…'));
}
