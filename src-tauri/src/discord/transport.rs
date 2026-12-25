use super::{
    boundaries::{AlertHttp, HttpOutcome},
    credentials::WebhookSecret,
    formatter::AlertMessage,
};
use reqwest::{header, Client, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_RATE_LIMIT_BODY: usize = 4096;

#[derive(Clone, Default)]
pub(super) struct DiscordHttp {
    client: Option<Client>,
}

fn client() -> Result<Client, reqwest::Error> {
    Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .build()
}

fn request_body(content: &str) -> Option<String> {
    // UTF-16 code units conservatively bound the count for a Discord message.
    if content.is_empty() || content.encode_utf16().count() >= 2_000 {
        return None;
    }
    Some(
        json!({
            "content": content,
            "allowed_mentions": {"parse": []},
            "flags": 4,
        })
        .to_string(),
    )
}

impl AlertHttp for DiscordHttp {
    type Credential = WebhookSecret;
    type Request = AlertMessage;

    async fn send(&mut self, secret: &WebhookSecret, request: AlertMessage) -> HttpOutcome {
        let Some(body) = request_body(request.as_str()) else {
            return HttpOutcome::Uncertain;
        };
        if self.client.is_none() {
            self.client = client().ok();
        }
        let Some(client) = &self.client else {
            return HttpOutcome::Uncertain;
        };
        let response = webhook_request(client, secret, body).send().await;
        match response {
            Ok(response) => classify_response(response).await,
            Err(_) => HttpOutcome::Uncertain,
        }
    }
}

fn webhook_request(
    client: &Client,
    secret: &WebhookSecret,
    body: String,
) -> reqwest::RequestBuilder {
    client
        .post(secret.endpoint())
        .query(&[("wait", "true")])
        .header(header::CONTENT_TYPE, "application/json")
        .body(body)
}

#[cfg(test)]
pub(super) fn capture_request(secret: &WebhookSecret, request: &AlertMessage) -> reqwest::Request {
    let body = request_body(request.as_str()).unwrap();
    webhook_request(&client().unwrap(), secret, body)
        .build()
        .unwrap()
}

async fn classify_response(response: reqwest::Response) -> HttpOutcome {
    match response.status() {
        StatusCode::OK => HttpOutcome::Confirmed,
        StatusCode::BAD_REQUEST => HttpOutcome::Rejected,
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            HttpOutcome::ReplaceRequired
        }
        StatusCode::TOO_MANY_REQUESTS => rate_limit(response).await,
        _ => HttpOutcome::Uncertain,
    }
}

pub(super) async fn rate_limit(mut response: reqwest::Response) -> HttpOutcome {
    let header_delay = response
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<f64>().ok());
    let global_header = response
        .headers()
        .get("x-ratelimit-global")
        .is_some_and(|value| value == "true")
        || response
            .headers()
            .get("x-ratelimit-scope")
            .is_some_and(|value| value == "global");
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if chunk.len() <= MAX_RATE_LIMIT_BODY.saturating_sub(body.len()) => {
                body.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            _ => {
                body.clear();
                break;
            }
        }
    }
    limit_outcome(header_delay, global_header, &body)
}

fn limit_outcome(header_delay: Option<f64>, global: bool, body: &[u8]) -> HttpOutcome {
    let data: Option<Value> = serde_json::from_slice(body).ok();
    let body_delay = data
        .as_ref()
        .and_then(|value| value["retry_after"].as_f64());
    let retry_after = [header_delay, body_delay]
        .into_iter()
        .flatten()
        .filter_map(|seconds| Duration::try_from_secs_f64(seconds).ok())
        .filter(|delay| !delay.is_zero())
        .max();
    if global || data.as_ref().and_then(|value| value["global"].as_bool()) == Some(true) {
        HttpOutcome::GlobalRateLimited { retry_after }
    } else {
        HttpOutcome::RateLimited { retry_after }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_contains_only_bounded_content_safe_mentions_and_suppressed_embeds() {
        let body = request_body("Synthetic localized notice").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&body).unwrap(),
            json!({
                "content": "Synthetic localized notice", "allowed_mentions": {"parse": []}, "flags": 4,
            })
        );
        assert!(request_body(&"x".repeat(2000)).is_none());
        assert!(request_body(&"🐎".repeat(1000)).is_none());
    }

    #[test]
    fn rate_limit_uses_the_longest_valid_delay_and_global_scope() {
        assert_eq!(
            limit_outcome(
                Some(1.0),
                false,
                br#"{"retry_after":2.5,"global":true,"message":"synthetic"}"#
            ),
            HttpOutcome::GlobalRateLimited {
                retry_after: Some(Duration::from_millis(2500))
            }
        );
        assert_eq!(
            limit_outcome(Some(7.5), false, br#"{"retry_after":-1}"#),
            HttpOutcome::RateLimited {
                retry_after: Some(Duration::from_millis(7500))
            }
        );
        assert_eq!(
            limit_outcome(Some(f64::NAN), true, b"invalid"),
            HttpOutcome::GlobalRateLimited { retry_after: None }
        );
    }

    #[test]
    fn builds_a_fixed_post_without_executing_it() {
        let endpoint = "https://discord.com/api/webhooks/1/fixture";
        let secret = WebhookSecret::parse(endpoint).unwrap();
        let body = request_body("Synthetic notice").unwrap();
        let request = webhook_request(&client().unwrap(), &secret, body.clone())
            .build()
            .unwrap();
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(request.url().as_str(), format!("{endpoint}?wait=true"));
        assert_eq!(request.headers()[header::CONTENT_TYPE], "application/json");
        assert_eq!(request.body().unwrap().as_bytes().unwrap(), body.as_bytes());
    }

    #[test]
    fn synthetic_responses_keep_only_the_delivery_outcome() {
        use tauri::http::Response;
        tauri::async_runtime::block_on(async {
            for (status, expected) in [
                (200, HttpOutcome::Confirmed),
                (204, HttpOutcome::Uncertain),
                (302, HttpOutcome::Uncertain),
                (400, HttpOutcome::Rejected),
                (401, HttpOutcome::ReplaceRequired),
                (403, HttpOutcome::ReplaceRequired),
                (404, HttpOutcome::ReplaceRequired),
                (500, HttpOutcome::Uncertain),
            ] {
                let response = Response::builder()
                    .status(status)
                    .body("synthetic private body")
                    .unwrap();
                assert_eq!(classify_response(response.into()).await, expected);
            }
            let response = Response::builder()
                .status(429)
                .header("retry-after", "3")
                .header("x-ratelimit-scope", "global")
                .body("x".repeat(MAX_RATE_LIMIT_BODY + 1))
                .unwrap();
            assert_eq!(
                classify_response(response.into()).await,
                HttpOutcome::GlobalRateLimited {
                    retry_after: Some(Duration::from_secs(3))
                }
            );
        });
    }
}
