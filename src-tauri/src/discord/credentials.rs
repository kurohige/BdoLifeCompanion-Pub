use super::boundaries::{CredentialError, CredentialStore, PrivateAlertCredentialScope};
use super::models::{decode, json_object, DiscordChoices};
use serde::{Deserialize, Serialize};

const RECORD_VERSION: u8 = 1;
pub(super) const MAX_RECORD_BYTES: usize = 2_560;
const WEBHOOK_PREFIX: &str = "https://discord.com/api/webhooks/";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WebhookSecret {
    id: String,
    token: String,
}

impl WebhookSecret {
    pub(super) fn webhook_id(&self) -> &str {
        &self.id
    }

    pub fn same_webhook(&self, other: &Self) -> bool {
        self.id == other.id
    }

    pub fn same_endpoint(&self, other: &Self) -> bool {
        self.same_webhook(other) && self.token == other.token
    }

    pub fn valid(&self) -> bool {
        valid_parts(&self.id, &self.token)
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let (id, token) = raw.strip_prefix(WEBHOOK_PREFIX)?.split_once('/')?;
        if !valid_parts(id, token) {
            return None;
        }
        let parsed = reqwest::Url::parse(raw).ok()?;
        if parsed.as_str() != raw || parsed.host_str() != Some("discord.com") {
            return None;
        }
        Some(Self {
            id: id.into(),
            token: token.into(),
        })
    }

    pub fn endpoint(&self) -> String {
        format!("{WEBHOOK_PREFIX}{}/{}", self.id, self.token)
    }
}

fn valid_parts(id: &str, token: &str) -> bool {
    !id.is_empty()
        && id.len() <= 20
        && !id.starts_with('0')
        && id.bytes().all(|byte| byte.is_ascii_digit())
        && id.parse::<u64>().is_ok()
        && !token.is_empty()
        && token.len() <= 256
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CredentialRecord {
    version: u8,
    #[serde(deserialize_with = "json_object")]
    pub secret: WebhookSecret,
    #[serde(deserialize_with = "json_object")]
    pub choices: DiscordChoices,
}

impl CredentialRecord {
    pub fn new(secret: WebhookSecret) -> Self {
        Self {
            version: RECORD_VERSION,
            secret,
            choices: DiscordChoices::default(),
        }
    }

    fn decode(bytes: &[u8]) -> Result<Self, CredentialError> {
        if bytes.is_empty() || bytes.len() > MAX_RECORD_BYTES {
            return Err(CredentialError::Unavailable);
        }
        let json = std::str::from_utf8(bytes).map_err(|_| CredentialError::Unavailable)?;
        let mut record: Self = decode(json).map_err(|_| CredentialError::Unavailable)?;
        if record.version != RECORD_VERSION || !record.secret.valid() {
            return Err(CredentialError::Unavailable);
        }
        record.choices = record.choices.normalized();
        Ok(record)
    }

    fn encode(&self) -> Result<Vec<u8>, CredentialError> {
        let bytes = serde_json::to_vec(self).map_err(|_| CredentialError::Unavailable)?;
        if bytes.len() > MAX_RECORD_BYTES {
            return Err(CredentialError::Unavailable);
        }
        Ok(bytes)
    }
}

#[derive(Clone, Default)]
pub(super) struct PlatformCredentials {
    identifier: String,
    #[cfg(windows)]
    owner: std::sync::Arc<std::sync::Mutex<Option<std::os::windows::io::OwnedHandle>>>,
    #[cfg(windows)]
    configuration: std::sync::Arc<tokio::sync::Mutex<()>>,
}

impl PlatformCredentials {
    pub fn new(identifier: String) -> Self {
        Self {
            identifier,
            ..Self::default()
        }
    }
}

#[cfg(windows)]
mod windows_store {
    use super::super::channels::{valid_id, ChannelStore, Destination, Records};
    use super::*;
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use std::{os::windows::ffi::OsStrExt, path::Path, ptr::NonNull};
    use windows::core::{GUID, PCWSTR, PWSTR};
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::Security::Credentials::{
        CredDeleteW, CredEnumerateW, CredFree, CredReadW, CredWriteW, CREDENTIALW,
        CRED_ENUMERATE_FLAGS, CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_MAX_GENERIC_TARGET_NAME_LENGTH,
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };
    use windows::Win32::System::Threading::CreateMutexW;

    fn target_name(identifier: &str, canonical_path: &Path) -> Result<Vec<u16>, CredentialError> {
        let prefix = format!("{identifier}:discord:private-alerts:");
        let mut target: Vec<_> = prefix
            .encode_utf16()
            .chain(canonical_path.as_os_str().encode_wide())
            .collect();
        if target.len() > CRED_MAX_GENERIC_TARGET_NAME_LENGTH as usize || target.contains(&0) {
            return Err(CredentialError::Unavailable);
        }
        target.push(0);
        Ok(target)
    }

    impl PlatformCredentials {
        fn installation(&self) -> Result<std::path::PathBuf, CredentialError> {
            let exe = std::env::current_exe().map_err(|_| CredentialError::Unavailable)?;
            let path = exe
                .parent()
                .ok_or(CredentialError::Unavailable)?
                .canonicalize()
                .map_err(|_| CredentialError::Unavailable)?;
            Ok(path)
        }

        fn target(&self) -> Result<Vec<u16>, CredentialError> {
            self.ensure_owner()?;
            target_name(&self.identifier, &self.installation()?)
        }

        fn sharing_prefix(&self) -> Result<Vec<u16>, CredentialError> {
            picture_prefix(&self.identifier, &self.installation()?)
        }
    }

    // The trailing colon cannot be a directory separator. A nested portable copy
    // and a sibling with the same leading name must not match this prefix.
    fn picture_prefix(identifier: &str, path: &Path) -> Result<Vec<u16>, CredentialError> {
        let prefix: Vec<_> = format!("{identifier}:discord:pictures:")
            .encode_utf16()
            .chain(path.as_os_str().encode_wide())
            .chain([b':' as u16])
            .collect();
        if prefix.len() + 32 > CRED_MAX_GENERIC_TARGET_NAME_LENGTH as usize
            || prefix.contains(&0)
            || prefix.contains(&(b'*' as u16))
        {
            return Err(CredentialError::Unavailable);
        }
        Ok(prefix)
    }

    fn picture_target(mut prefix: Vec<u16>, id: &str) -> Result<Vec<u16>, CredentialError> {
        if !valid_id(id) {
            return Err(CredentialError::Unavailable);
        }
        prefix.extend(id.encode_utf16().chain([0]));
        Ok(prefix)
    }

    struct Allocation<T>(NonNull<T>);

    impl<T> Drop for Allocation<T> {
        fn drop(&mut self) {
            // SAFETY: this pointer came from a successful CredReadW or CredEnumerateW and is freed once here.
            unsafe { CredFree(self.0.as_ptr().cast()) };
        }
    }

    impl CredentialStore for PlatformCredentials {
        type Record = CredentialRecord;

        fn read(
            &mut self,
            _: PrivateAlertCredentialScope,
        ) -> Result<Option<Self::Record>, CredentialError> {
            let target = self.target()?;
            let mut raw = std::ptr::null_mut();
            // SAFETY: the target is NUL terminated and raw is a writable output slot.
            match unsafe { CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, 0, &mut raw) } {
                Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => return Ok(None),
                Err(_) => return Err(CredentialError::Unavailable),
                Ok(()) => {}
            }
            let allocation = Allocation(NonNull::new(raw).ok_or(CredentialError::Unavailable)?);
            // SAFETY: the successful call owns a valid CREDENTIALW until Allocation drops.
            let credential = unsafe { allocation.0.as_ref() };
            if credential.CredentialBlob.is_null()
                || credential.CredentialBlobSize == 0
                || credential.CredentialBlobSize > CRED_MAX_CREDENTIAL_BLOB_SIZE
            {
                return Err(CredentialError::Unavailable);
            }
            // SAFETY: CredReadW owns this blob and specifies its size.
            let bytes = unsafe {
                std::slice::from_raw_parts(
                    credential.CredentialBlob,
                    credential.CredentialBlobSize as usize,
                )
            };
            CredentialRecord::decode(bytes).map(Some)
        }

        fn write(
            &mut self,
            _: PrivateAlertCredentialScope,
            record: Self::Record,
        ) -> Result<(), CredentialError> {
            write_blob(self.target()?, &record.encode()?)
        }

        fn remove(&mut self, _: PrivateAlertCredentialScope) -> Result<(), CredentialError> {
            delete_target(self.target()?)
        }
    }

    fn write_blob(mut target: Vec<u16>, bytes: &[u8]) -> Result<(), CredentialError> {
        if bytes.is_empty() || bytes.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
            return Err(CredentialError::Unavailable);
        }
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_mut_ptr()),
            CredentialBlobSize: bytes.len() as u32,
            CredentialBlob: bytes.as_ptr().cast_mut(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..CREDENTIALW::default()
        };
        // SAFETY: the target and blob stay allocated for the duration of the call.
        unsafe { CredWriteW(&credential, 0) }.map_err(|_| CredentialError::Unavailable)
    }

    fn delete_target(target: Vec<u16>) -> Result<(), CredentialError> {
        // SAFETY: the target is NUL terminated and lives through the call.
        match unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, 0) } {
            Ok(()) => Ok(()),
            Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => Ok(()),
            Err(_) => Err(CredentialError::Unavailable),
        }
    }

    // Two copies can briefly survive the single-instance startup handshake. Only
    // one may cache alert credentials or change destinations for this installation.
    // Keep an unowned named object alive for the lifetime of the credential store.
    fn claim_installation(prefix: &[u16]) -> Result<OwnedHandle, CredentialError> {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut scope = DefaultHasher::new();
        prefix.hash(&mut scope);
        let name: Vec<_> = format!("Local\\BDOLifeCompanion.Discord.{:016x}", scope.finish())
            .encode_utf16()
            .chain([0])
            .collect();
        // SAFETY: name is terminated. Transfer the returned handle once even if
        // another instance already has it. No thread holds ownership of the mutex.
        let (handle, exists) = unsafe {
            let handle = CreateMutexW(None, false, PCWSTR(name.as_ptr()))
                .map_err(|_| CredentialError::Unavailable)?;
            let exists = GetLastError() == ERROR_ALREADY_EXISTS;
            (OwnedHandle::from_raw_handle(handle.0), exists)
        };
        if exists {
            Err(CredentialError::Unavailable)
        } else {
            Ok(handle)
        }
    }

    impl PlatformCredentials {
        fn ensure_owner(&self) -> Result<(), CredentialError> {
            let mut slot = self
                .owner
                .lock()
                .map_err(|_| CredentialError::Unavailable)?;
            if slot.is_none() {
                *slot = Some(claim_installation(&self.sharing_prefix()?)?);
            }
            Ok(())
        }
    }

    #[test]
    fn only_one_owner_per_installation_until_close() {
        let prefix: Vec<_> = format!("synthetic-{}", std::process::id())
            .encode_utf16()
            .collect();
        let lease = claim_installation(&prefix).unwrap();
        assert!(claim_installation(&prefix).is_err());
        let mut sibling = prefix.clone();
        sibling.push(b'2' as u16);
        let _other = claim_installation(&sibling).unwrap();
        drop(lease);
        assert!(claim_installation(&prefix).is_ok());
    }

    impl ChannelStore for PlatformCredentials {
        type Guard = tokio::sync::OwnedMutexGuard<()>;

        fn lock_configuration(&self) -> Result<Self::Guard, CredentialError> {
            self.ensure_owner()?;
            // Only called inside a blocking job, never on a runtime worker.
            Ok(self.configuration.clone().blocking_lock_owned())
        }

        fn destinations(&self) -> Result<Records, CredentialError> {
            let mut prefix = self.sharing_prefix()?;
            prefix.extend([b'*' as u16, 0]);
            let mut count = 0;
            let mut raw = std::ptr::null_mut();
            // SAFETY: the filter is NUL terminated, and both output slots are writable.
            match unsafe {
                CredEnumerateW(
                    PCWSTR(prefix.as_ptr()),
                    CRED_ENUMERATE_FLAGS(0),
                    &mut count,
                    &mut raw,
                )
            } {
                Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => {
                    return Ok(Records::new())
                }
                Err(_) => return Err(CredentialError::Unavailable),
                Ok(()) => {}
            }
            prefix.truncate(prefix.len() - 2);
            let allocation = Allocation(NonNull::new(raw).ok_or(CredentialError::Unavailable)?);
            // SAFETY: a successful enumeration returns count pointer entries in one owned block.
            let rows = unsafe { std::slice::from_raw_parts(allocation.0.as_ptr(), count as usize) };
            let mut records = Records::new();
            for &ptr in rows {
                // SAFETY: the CREDENTIALW and its terminated name live until the block is freed.
                let row = unsafe { ptr.as_ref() }.ok_or(CredentialError::Unavailable)?;
                if row.Type != CRED_TYPE_GENERIC || row.TargetName.is_null() {
                    return Err(CredentialError::Unavailable);
                }
                let name = unsafe { row.TargetName.as_wide() };
                let suffix = name
                    .strip_prefix(prefix.as_slice())
                    .ok_or(CredentialError::Unavailable)?;
                let id = String::from_utf16(suffix).map_err(|_| CredentialError::Unavailable)?;
                if !valid_id(&id) {
                    return Err(CredentialError::Unavailable);
                }
                let record = if row.CredentialBlob.is_null()
                    || row.CredentialBlobSize > CRED_MAX_CREDENTIAL_BLOB_SIZE
                {
                    None
                } else {
                    // SAFETY: the blob is part of the same block with the reported byte count.
                    let bytes = unsafe {
                        std::slice::from_raw_parts(
                            row.CredentialBlob,
                            row.CredentialBlobSize as usize,
                        )
                    };
                    Destination::decode(&id, bytes)
                };
                if records.insert(id, record).is_some() {
                    return Err(CredentialError::Unavailable);
                }
            }
            Ok(records)
        }

        fn new_id(&self) -> Result<String, CredentialError> {
            let guid = GUID::new().map_err(|_| CredentialError::Unavailable)?;
            Ok(format!("{:032x}", guid.to_u128()))
        }

        fn put_channel(&self, id: &str, bytes: &[u8]) -> Result<(), CredentialError> {
            write_blob(picture_target(self.sharing_prefix()?, id)?, bytes)
        }

        fn remove_channel(&self, id: &str) -> Result<(), CredentialError> {
            delete_target(picture_target(self.sharing_prefix()?, id)?)
        }
    }

    #[test]
    fn sharing_targets_are_disjoint_for_nested_and_sibling_installations() {
        let folder = Path::new(r"C:\fixture");
        let prefix = picture_prefix("app", folder).unwrap();
        let id = "1".repeat(32);
        assert!(picture_target(prefix.clone(), &id)
            .unwrap()
            .starts_with(&prefix));
        assert!(!target_name("app", folder).unwrap().starts_with(&prefix));
        for other in [r"C:\fixture\sub", r"C:\fixture-2"] {
            let target =
                picture_target(picture_prefix("app", Path::new(other)).unwrap(), &id).unwrap();
            assert!(!target.starts_with(&prefix));
        }
        assert!(picture_target(prefix, "*").is_err());
    }

    #[cfg(test)]
    #[test]
    fn target_includes_application_private_scope_and_installation() {
        let first = target_name("fixture.app", Path::new(r"C:\fixture-a")).unwrap();
        assert_ne!(
            first,
            target_name("fixture.app", Path::new(r"C:\fixture-b")).unwrap()
        );
        assert_ne!(
            first,
            target_name("other.app", Path::new(r"C:\fixture-a")).unwrap()
        );
        assert_eq!(
            String::from_utf16_lossy(&first),
            "fixture.app:discord:private-alerts:C:\\fixture-a\0"
        );
    }
}

#[cfg(not(windows))]
impl super::channels::ChannelStore for PlatformCredentials {
    type Guard = ();
    fn lock_configuration(&self) -> Result<(), CredentialError> {
        Err(CredentialError::Unavailable)
    }
    fn destinations(&self) -> Result<super::channels::Records, CredentialError> {
        Err(CredentialError::Unavailable)
    }
    fn new_id(&self) -> Result<String, CredentialError> {
        Err(CredentialError::Unavailable)
    }
    fn put_channel(&self, _: &str, _: &[u8]) -> Result<(), CredentialError> {
        Err(CredentialError::Unavailable)
    }
    fn remove_channel(&self, _: &str) -> Result<(), CredentialError> {
        Err(CredentialError::Unavailable)
    }
}

#[cfg(not(windows))]
impl CredentialStore for PlatformCredentials {
    type Record = CredentialRecord;

    fn read(
        &mut self,
        _: PrivateAlertCredentialScope,
    ) -> Result<Option<Self::Record>, CredentialError> {
        Err(CredentialError::Unavailable)
    }

    fn write(
        &mut self,
        _: PrivateAlertCredentialScope,
        _: Self::Record,
    ) -> Result<(), CredentialError> {
        Err(CredentialError::Unavailable)
    }

    fn remove(&mut self, _: PrivateAlertCredentialScope) -> Result<(), CredentialError> {
        Err(CredentialError::Unavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_the_exact_discord_endpoint() {
        let valid = format!("{WEBHOOK_PREFIX}123/fixture_TOKEN-1");
        assert_eq!(WebhookSecret::parse(&valid).unwrap().endpoint(), valid);
        for invalid in [
            "http://discord.com/api/webhooks/123/x",
            "https://discord.com.evil.test/api/webhooks/123/x",
            "https://discord.com@evil.test/api/webhooks/123/x",
            "https://user@discord.com/api/webhooks/123/x",
            "https://discord.com:443/api/webhooks/123/x",
            "https://DISCORD.com/api/webhooks/123/x",
            "https://discord.com./api/webhooks/123/x",
            "https://discord.com/api/webhooks/123/%78",
            "https://discord.com/api/webhooks/123/x/y",
            "https://discord.com/api/webhooks/123/x?q=1",
            "https://discord.com/api/webhooks/123/x#fragment",
            "https://discord.com/api/webhooks/123/ x",
            "https://discord.com/api/webhooks/123/x\n",
            "https://discord.com/api/webhooks/0/x",
            "https://discord.com/api/webhooks/123/",
            "https://discord.com/api/webhooks/../x",
        ] {
            assert!(WebhookSecret::parse(invalid).is_none());
        }
    }

    #[test]
    fn stored_records_are_versioned_strict_and_revalidated() {
        let record = CredentialRecord::new(
            WebhookSecret::parse("https://discord.com/api/webhooks/1/fixture").unwrap(),
        );
        let encoded = record.encode().unwrap();
        assert_eq!(
            CredentialRecord::decode(&encoded)
                .unwrap()
                .secret
                .endpoint(),
            record.secret.endpoint()
        );
        let mut value = serde_json::to_value(record).unwrap();
        value["version"] = 2.into();
        assert!(CredentialRecord::decode(&serde_json::to_vec(&value).unwrap()).is_err());
        value["version"] = 1.into();
        value["secret"]["token"] = "fixture/extra".into();
        assert!(CredentialRecord::decode(&serde_json::to_vec(&value).unwrap()).is_err());
        assert!(CredentialRecord::decode(&vec![0; MAX_RECORD_BYTES + 1]).is_err());
    }
}
