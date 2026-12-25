//! Which version is the newest public release? (docs/UPDATE_CHECK_DESIGN.md)
//!
//! No GitHub API: `/releases/latest` answers with a redirect to the newest release's page, and
//! the version is in that address. The redirect is not followed, so no page is downloaded.

const LATEST_URL: &str = "https://github.com/kurohige/BdoLifeCompanion-Pub/releases/latest";
const TAG_PREFIX: &str = "https://github.com/kurohige/BdoLifeCompanion-Pub/releases/tag/v";

/// "2.12.0" from the redirect's address. Only a plain X.Y.Z tag of our own repository counts.
fn version_from_location(location: &str) -> Option<String> {
    let version = location.strip_prefix(TAG_PREFIX)?;
    let parts: Vec<&str> = version.split('.').collect();
    let plain = parts.len() == 3
        && parts
            .iter()
            .all(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()));
    plain.then(|| version.to_string())
}

#[tauri::command]
pub async fn latest_release_version() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;
    let response = client
        .head(LATEST_URL)
        .header("User-Agent", "BDO-Life-Companion")
        .send()
        .await
        .map_err(|e| format!("Failed to reach the release page: {e}"))?;
    response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .and_then(version_from_location)
        .ok_or_else(|| format!("No version in the answer (HTTP {})", response.status()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_version_from_our_release_address() {
        let at = |tag: &str| version_from_location(&format!("{TAG_PREFIX}{tag}"));
        assert_eq!(at("2.12.0").as_deref(), Some("2.12.0"));
        assert_eq!(at("10.0.137").as_deref(), Some("10.0.137"));
    }

    #[test]
    fn refuses_every_other_address() {
        for location in [
            "",
            // A repository without releases redirects here.
            "https://github.com/kurohige/BdoLifeCompanion-Pub/releases",
            "https://github.com/someone/BdoLifeCompanion-Pub/releases/tag/v2.12.0",
            "http://github.com/kurohige/BdoLifeCompanion-Pub/releases/tag/v2.12.0",
            "https://example.com/?u=https://github.com/kurohige/BdoLifeCompanion-Pub/releases/tag/v2.12.0",
        ] {
            assert_eq!(version_from_location(location), None, "{location}");
        }
        for tag in ["2.12", "2.12.0.1", "2.12.0-beta", "2..0", "2.12.x", "2.12.0/../x", "2.12.999999", "+2.1.0"] {
            assert_eq!(version_from_location(&format!("{TAG_PREFIX}{tag}")), None, "{tag}");
        }
    }

    /// Asks GitHub for real, so it is not part of the normal run:
    /// `cargo test latest_release_live -- --ignored --nocapture`
    #[test]
    #[ignore = "needs the internet"]
    fn latest_release_live() {
        let version = tauri::async_runtime::block_on(latest_release_version()).unwrap();
        println!("latest public release: {version}");
    }
}
