//! Add a channel by login: Discord's own page picks the channel and hands back a webhook.
//! The page opens only on the user's button. No code, token or link reaches the window or a log.
use super::{
    channels::ChannelError, credentials::WebhookSecret, models::DiscordLocale,
    service::CommandError,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Url};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{sync::Mutex, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot},
    time::timeout,
};

/// Public by design. The login proves itself with PKCE and there is no client secret.
const CLIENT_ID: &str = "1586079462481596440";
const AUTHORIZE: &str = "https://discord.com/oauth2/authorize";
const TOKEN: &str = "https://discord.com/api/v10/oauth2/token";
const ISSUER: &str = "https://discord.com";
/// Discord compares the whole return address, so the port is fixed.
const PORT: u16 = 47823;
const PATH: &str = "/discord";
const WAIT: Duration = Duration::from_secs(300);
const MAX_REQUEST: usize = 8 * 1024;
const MAX_ANSWER: usize = 16 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ConnectError {
    Cancelled,
    TimedOut,
    Offline,
    PortInUse,
    Unavailable,
}

impl From<ConnectError> for ChannelError {
    fn from(error: ConnectError) -> Self {
        match error {
            ConnectError::Cancelled => Self::Cancelled,
            ConnectError::TimedOut => Self::TimedOut,
            ConnectError::Offline => Self::Offline,
            ConnectError::PortInUse => Self::PortInUse,
            ConnectError::Unavailable => Self::Unavailable,
        }
    }
}

impl From<ConnectError> for CommandError {
    fn from(error: ConnectError) -> Self {
        match error {
            ConnectError::Cancelled => Self::Cancelled,
            ConnectError::TimedOut => Self::TimedOut,
            ConnectError::Offline => Self::Offline,
            ConnectError::PortInUse => Self::PortInUse,
            ConnectError::Unavailable => Self::Unavailable,
        }
    }
}

struct Site {
    port: u16,
    token: String,
    client: Client,
    wait: Duration,
}

fn client(https_only: bool) -> Result<Client, ConnectError> {
    Client::builder()
        .https_only(https_only)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(15))
        .user_agent("BdoLifeCompanion")
        .build()
        .map_err(|_| ConnectError::Unavailable)
}

/// One login at a time. A new one ends the one before it, which frees the port.
#[derive(Default)]
pub(super) struct Login {
    turn: tokio::sync::Mutex<()>,
    cancel: Mutex<Option<oneshot::Sender<()>>>,
}

impl Login {
    /// Ends the wait for the browser. Once the user has authorized, the login finishes.
    pub fn cancel(&self) {
        let sender = self.cancel.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(sender) = sender {
            let _ = sender.send(());
        }
    }

    pub async fn run(
        &self,
        locale: DiscordLocale,
        open: impl FnOnce(&str) -> bool,
    ) -> Result<WebhookSecret, ConnectError> {
        let site = Site {
            port: PORT,
            token: TOKEN.into(),
            client: client(true)?,
            wait: WAIT,
        };
        self.run_at(site, locale, open).await
    }

    async fn run_at(
        &self,
        site: Site,
        locale: DiscordLocale,
        open: impl FnOnce(&str) -> bool,
    ) -> Result<WebhookSecret, ConnectError> {
        let (sender, cancelled) = oneshot::channel();
        let before = self
            .cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .replace(sender);
        if let Some(before) = before {
            let _ = before.send(());
        }
        let _turn = self.turn.lock().await;

        let listener = TcpListener::bind(("127.0.0.1", site.port))
            .await
            .map_err(|_| ConnectError::PortInUse)?;
        let port = listener
            .local_addr()
            .map_err(|_| ConnectError::Unavailable)?
            .port();
        let redirect = format!("http://127.0.0.1:{port}{PATH}");
        let (state, verifier) = (random()?, random()?);
        if !open(&authorize_url(&redirect, &state, &verifier)) {
            return Err(ConnectError::Unavailable);
        }
        let code = tokio::select! {
            biased;
            _ = cancelled => Err(ConnectError::Cancelled),
            code = timeout(site.wait, answer(listener, &state, locale)) => {
                code.unwrap_or(Err(ConnectError::TimedOut))
            }
        }?;
        exchange(&site, &code, &redirect, &verifier).await
    }
}

/// 256 random bits, as 43 characters that need no escaping.
fn random() -> Result<String, ConnectError> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| ConnectError::Unavailable)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn authorize_url(redirect: &str, state: &str, verifier: &str) -> String {
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier));
    let mut url = Url::parse(AUTHORIZE).expect("constant URL");
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", CLIENT_ID)
        .append_pair("scope", "webhook.incoming")
        .append_pair("state", state)
        .append_pair("redirect_uri", redirect)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    url.into()
}

/// Waits for the browser to come back. Each connection is read on its own: a browser may
/// open one that stays silent, and that must not hold up the real one.
async fn answer(
    listener: TcpListener,
    state: &str,
    locale: DiscordLocale,
) -> Result<String, ConnectError> {
    let (sender, mut requests) = mpsc::channel(4);
    // Dropped with this future, which ends every reader.
    let mut readers = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            Ok((stream, _)) = listener.accept() => {
                let sender = sender.clone();
                readers.spawn(async move {
                    if let Ok(Some(request)) = timeout(Duration::from_secs(5), read(stream)).await {
                        let _ = sender.send(request).await;
                    }
                });
            }
            Some(_) = readers.join_next() => {}
            Some((mut stream, target)) = requests.recv() => {
                let answer = parse(&target, state);
                let _ = timeout(Duration::from_secs(2), reply(&mut stream, answer.is_some(), locale)).await;
                if let Some(answer) = answer {
                    return answer;
                }
            }
        }
    }
}

async fn read(mut stream: TcpStream) -> Option<(TcpStream, String)> {
    let mut bytes = Vec::new();
    let mut part = [0_u8; 1024];
    while !bytes.windows(4).any(|end| end == b"\r\n\r\n") {
        let count = stream.read(&mut part).await.ok()?;
        if count == 0 || bytes.len() + count > MAX_REQUEST {
            return None;
        }
        bytes.extend_from_slice(&part[..count]);
    }
    let text = std::str::from_utf8(&bytes).ok()?;
    let target = text.strip_prefix("GET ")?.split_once(' ')?.0.to_owned();
    Some((stream, target))
}

/// `None` for anything that is not Discord's answer to this very login.
fn parse(target: &str, state: &str) -> Option<Result<String, ConnectError>> {
    let query = target.strip_prefix(PATH)?.strip_prefix('?')?;
    let url = Url::parse(&format!("http://127.0.0.1/?{query}")).ok()?;
    let one = |name: &str| {
        let mut values = url.query_pairs().filter(|(key, _)| key == name);
        let value = values.next()?.1.into_owned();
        values.next().is_none().then_some(value)
    };
    if one("state")? != state || one("iss")? != ISSUER {
        return None;
    }
    if let Some(error) = one("error") {
        return Some(Err(if error == "access_denied" {
            ConnectError::Cancelled
        } else {
            ConnectError::Unavailable
        }));
    }
    let code = one("code")?;
    (!code.is_empty() && code.len() <= 512).then_some(Ok(code))
}

async fn reply(stream: &mut TcpStream, known: bool, locale: DiscordLocale) -> std::io::Result<()> {
    let (status, body) = if known {
        // The result is not known yet, so the page only points back to the app.
        let (lang, text) = match locale {
            DiscordLocale::En => (
                "en",
                "You can close this tab and go back to BDO Life Companion.",
            ),
            DiscordLocale::Es => (
                "es",
                "Puedes cerrar esta pestaña y volver a BDO Life Companion.",
            ),
        };
        ("200 OK", format!(
            "<!doctype html><html lang=\"{lang}\"><meta charset=\"utf-8\"><title>BDO Life Companion</title>\
             <body style=\"font:18px system-ui;margin:4rem auto;max-width:32rem;padding:0 1rem\"><p>{text}</p></body></html>"
        ))
    } else {
        ("404 Not Found", String::new())
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.shutdown().await
}

async fn exchange(
    site: &Site,
    code: &str,
    redirect: &str,
    verifier: &str,
) -> Result<WebhookSecret, ConnectError> {
    let mut response = site
        .client
        .post(&site.token)
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", CLIENT_ID),
            ("code", code),
            ("redirect_uri", redirect),
            ("code_verifier", verifier),
        ])
        .send()
        .await
        .map_err(|_| ConnectError::Offline)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(if response.status().is_server_error() {
            ConnectError::Offline
        } else {
            ConnectError::Unavailable
        });
    }
    let mut body = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| ConnectError::Offline)? {
        if body.len() + part.len() > MAX_ANSWER {
            return Err(ConnectError::Unavailable);
        }
        body.extend_from_slice(&part);
    }
    // The login tokens in this answer are dropped here. Only the webhook is kept.
    let answer: Value = serde_json::from_slice(&body).map_err(|_| ConnectError::Unavailable)?;
    let part = |name: &str| answer["webhook"][name].as_str();
    part("id")
        .zip(part("token"))
        .and_then(|(id, token)| {
            WebhookSecret::parse(&format!("https://discord.com/api/webhooks/{id}/{token}"))
        })
        .ok_or(ConnectError::Unavailable)
}

/// The app could not save this webhook, so it must not stay behind in the user's server.
pub(super) async fn discard(secret: &WebhookSecret) {
    if let Ok(client) = client(true) {
        let _ = client.delete(secret.endpoint()).send().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};

    const GOOD: &str = r#"{"access_token":"login","refresh_token":"again","webhook":{"id":"123","token":"hook-token","type":1}}"#;

    type Seen = Arc<StdMutex<Vec<String>>>;

    /// Stands in for Discord's token address and keeps what it was sent.
    async fn discord(status: &'static str, body: &'static str) -> (String, Seen) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/token", listener.local_addr().unwrap());
        let seen = Seen::default();
        let log = seen.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut text = String::new();
                let mut part = [0_u8; 4096];
                while !text.contains("code_verifier=") {
                    let count = stream.read(&mut part).await.unwrap();
                    if count == 0 {
                        break;
                    }
                    text.push_str(std::str::from_utf8(&part[..count]).unwrap());
                }
                log.lock().unwrap().push(text);
                let answer = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(answer.as_bytes()).await;
            }
        });
        (address, seen)
    }

    fn site(token: String) -> Site {
        Site {
            port: 0,
            token,
            client: client(false).unwrap(),
            wait: Duration::from_secs(10),
        }
    }

    fn pair(url: &str, name: &str) -> String {
        Url::parse(url)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == name)
            .unwrap()
            .1
            .into_owned()
    }

    async fn visit(url: &str) -> String {
        let url = Url::parse(url).unwrap();
        let mut stream = TcpStream::connect(("127.0.0.1", url.port().unwrap()))
            .await
            .unwrap();
        let target = match url.query() {
            Some(query) => format!("{}?{query}", url.path()),
            None => url.path().to_owned(),
        };
        stream
            .write_all(format!("GET {target} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut text = String::new();
        let _ = stream.read_to_string(&mut text).await;
        text
    }

    fn block<T>(work: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(work)
    }

    #[test]
    fn a_login_returns_only_the_webhook_and_sends_no_secret() {
        block(async {
            let (token, seen) = discord("200 OK", GOOD).await;
            let pages = Arc::new(StdMutex::new(Vec::new()));
            let log = pages.clone();
            let secret = Login::default()
                .run_at(site(token), DiscordLocale::Es, |url| {
                    let url = url.to_owned();
                    tokio::spawn(async move {
                        assert!(url.starts_with(AUTHORIZE));
                        assert_eq!(pair(&url, "scope"), "webhook.incoming");
                        assert_eq!(pair(&url, "code_challenge_method"), "S256");
                        let (back, state) = (pair(&url, "redirect_uri"), pair(&url, "state"));
                        // A silent connection and foreign requests must not end or block the login.
                        let port = Url::parse(&back).unwrap().port().unwrap();
                        let _silent = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                        let iss = "iss=https%3A%2F%2Fdiscord.com";
                        for wrong in [
                            "/".into(),
                            format!("{PATH}?code=x&state=other&{iss}"),
                            format!("{PATH}?code=x&state={state}&iss=https%3A%2F%2Fexample.test"),
                            format!("{PATH}?code=x&state={state}&state={state}&{iss}"),
                        ] {
                            let page = visit(&format!("http://127.0.0.1:{port}{wrong}")).await;
                            assert!(page.starts_with("HTTP/1.1 404"), "{page}");
                        }
                        let page =
                            visit(&format!("{back}?code=one-time&state={state}&{iss}")).await;
                        log.lock()
                            .unwrap()
                            .push((page, pair(&url, "code_challenge")));
                    });
                    true
                })
                .await
                .unwrap();
            assert_eq!(
                secret.endpoint(),
                "https://discord.com/api/webhooks/123/hook-token"
            );
            let sent = seen.lock().unwrap().clone();
            assert_eq!(sent.len(), 1);
            assert!(sent[0].contains("code=one-time") && !sent[0].contains("client_secret"));
            let verifier = sent[0].split("code_verifier=").nth(1).unwrap();
            assert_eq!(verifier.len(), 43);
            tokio::task::yield_now().await;
            for _ in 0..50 {
                if !pages.lock().unwrap().is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let (page, challenge) = pages.lock().unwrap()[0].clone();
            assert!(page.starts_with("HTTP/1.1 200") && page.contains("Puedes cerrar"));
            assert_eq!(challenge, URL_SAFE_NO_PAD.encode(Sha256::digest(verifier)));
        });
    }

    fn login_with(
        status: &'static str,
        body: &'static str,
        query: &'static str,
    ) -> Result<WebhookSecret, ConnectError> {
        block(async {
            let (token, _) = discord(status, body).await;
            Login::default()
                .run_at(site(token), DiscordLocale::En, |url| {
                    let back = format!(
                        "{}?{query}&state={}&iss=https%3A%2F%2Fdiscord.com",
                        pair(url, "redirect_uri"),
                        pair(url, "state")
                    );
                    tokio::spawn(async move { visit(&back).await });
                    true
                })
                .await
        })
    }

    #[test]
    fn refusals_and_unusable_answers_never_become_a_webhook() {
        let error = |status, body, query| login_with(status, body, query).err().unwrap();
        assert_eq!(
            error("200 OK", GOOD, "error=access_denied"),
            ConnectError::Cancelled
        );
        assert_eq!(
            error("200 OK", GOOD, "error=server_error"),
            ConnectError::Unavailable
        );
        assert_eq!(
            error("400 Bad Request", "{}", "code=a"),
            ConnectError::Unavailable
        );
        assert_eq!(
            error("503 Service Unavailable", "", "code=a"),
            ConnectError::Offline
        );
        for body in [
            "not json",
            "{}",
            r#"{"webhook":{"id":"123"}}"#,
            r#"{"webhook":{"id":"../x","token":"t"}}"#,
            r#"{"webhook":{"id":"123","token":"a/b"}}"#,
        ] {
            assert_eq!(error("200 OK", body, "code=a"), ConnectError::Unavailable);
        }
    }

    #[test]
    fn waiting_ends_on_cancel_on_a_new_login_and_on_time() {
        block(async {
            let login = Arc::new(Login::default());
            let start = |wait| {
                let login = login.clone();
                let mut site = site("http://127.0.0.1:9/".into());
                site.wait = wait;
                tokio::spawn(async move { login.run_at(site, DiscordLocale::En, |_| true).await })
            };
            let long = Duration::from_secs(60);
            let first = start(long);
            tokio::time::sleep(Duration::from_millis(50)).await;
            let second = start(long);
            assert_eq!(first.await.unwrap().err(), Some(ConnectError::Cancelled));
            login.cancel();
            assert_eq!(second.await.unwrap().err(), Some(ConnectError::Cancelled));
            let third = start(Duration::from_millis(20));
            assert_eq!(third.await.unwrap().err(), Some(ConnectError::TimedOut));
            // Nothing is waiting any more.
            login.cancel();
        });
    }

    #[test]
    fn a_taken_port_or_a_browser_that_does_not_open_ends_at_once() {
        block(async {
            let taken = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mut busy = site(String::new());
            busy.port = taken.local_addr().unwrap().port();
            let result = Login::default()
                .run_at(busy, DiscordLocale::En, |_| {
                    panic!("the browser must stay closed")
                })
                .await;
            assert_eq!(result.err(), Some(ConnectError::PortInUse));
            let result = Login::default()
                .run_at(site(String::new()), DiscordLocale::En, |_| false)
                .await;
            assert_eq!(result.err(), Some(ConnectError::Unavailable));
        });
    }
}
