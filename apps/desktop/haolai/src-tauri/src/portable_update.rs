#[tauri::command]
pub(crate) fn can_update_portable() -> bool {
    #[cfg(windows)]
    return windows::installation().is_ok();
    #[cfg(not(windows))]
    false
}

#[tauri::command]
pub(crate) async fn install_portable_update(
    app: tauri::AppHandle,
    version: String,
    url: String,
) -> Result<(), String> {
    #[cfg(windows)]
    return windows::install(app, version, url).await;
    #[cfg(not(windows))]
    {
        let _ = (app, version, url);
        Err("便携版更新仅支持 Windows".to_owned())
    }
}

#[cfg(windows)]
mod windows {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use reqwest::{Client, Url};
    use ring::signature::{UnparsedPublicKey, ED25519};
    use semver::Version;
    use std::{
        collections::HashSet,
        fs::{self, File},
        io::{self, Cursor, Read},
        os::windows::{fs::MetadataExt, process::CommandExt},
        path::{Path, PathBuf},
        process::{Command, Stdio},
        time::{Duration, Instant},
    };

    #[cfg(test)]
    mod tests {
        use super::*;
        use ring::signature::{Ed25519KeyPair, KeyPair};

        #[test]
        fn release_is_bound_to_version_and_expected_paths() {
            let signer = Ed25519KeyPair::from_seed_unchecked(&[42; 32]).unwrap();
            let key = signer.public_key().as_ref().try_into().unwrap();
            let sig = signer.sign(b"phoenix-portable-v1\n1.0.0\nzip bytes");
            let sig = hex::encode(sig.as_ref());
            assert!(verify(key, "1.0.0", b"zip bytes", sig.as_bytes()).is_ok());
            assert!(verify(key, "1.0.1", b"zip bytes", sig.as_bytes()).is_err());
            assert!(verify(key, "1.0.0", b"modified", sig.as_bytes()).is_err());
            let current = Version::parse("1.0.0-beta.10").unwrap();
            let url = "https://example.com/desktop-downloads/phoenix-1.0.0-portable.zip";
            assert!(package_url(&current, "1.0.0", url).is_ok());
            assert!(package_url(&current, "1.0.0-beta.9", url).is_err());
            assert!(package_url(&current, "1.0.0", &format!("{url}?token=x")).is_err());
            assert_eq!(
                asset_name("static-data/assets/icon-goyu.png"),
                Some("icon-goyu.png")
            );
            for path in [
                "../evil.exe",
                "static-data/assets/con.png",
                "static-data/assets/cache/icon.png",
                "static-data/heroes.json",
            ] {
                assert!(asset_name(path).is_none());
            }
        }
    }

    const MARKER: &str = ".phoenix-portable";
    const EXE: &str = "号来 Phoenix.exe";
    const STAGING: &str = ".phoenix-update";
    const DOWNLOAD_LIMIT: usize = 16 * 1024 * 1024;
    const EXPANDED_LIMIT: u64 = 64 * 1024 * 1024;
    const REPARSE_POINT: u32 = 0x400;

    fn plain(path: &Path, directory: bool) -> bool {
        fs::symlink_metadata(path).is_ok_and(|metadata| {
            metadata.file_attributes() & REPARSE_POINT == 0
                && if directory {
                    metadata.is_dir()
                } else {
                    metadata.is_file()
                }
        })
    }

    pub(super) fn installation() -> Result<(PathBuf, [u8; 32]), String> {
        let unavailable = || "当前程序未启用 Windows 便携版更新".to_owned();
        if cfg!(debug_assertions) {
            return Err(unavailable());
        }
        let mut key = [0; 32];
        hex::decode_to_slice(
            option_env!("PHOENIX_PORTABLE_UPDATE_PUBLIC_KEY").unwrap_or(""),
            &mut key,
        )
        .map_err(|_| unavailable())?;
        let exe = std::env::current_exe().map_err(|_| unavailable())?;
        let root = exe.parent().ok_or_else(unavailable)?;
        if !root.ancestors().all(|p| plain(p, true))
            || !plain(&exe, false)
            || !plain(&root.join(MARKER), false)
        {
            return Err(unavailable());
        }
        Ok((exe, key))
    }

    fn package_url(current: &Version, version: &str, address: &str) -> Result<Url, String> {
        let target = Version::parse(version).map_err(|_| "便携版版本号无效".to_owned())?;
        if version.len() > 128 || !target.cmp_precedence(current).is_gt() {
            return Err("便携版更新版本必须高于当前版本".to_owned());
        }
        let url = crate::release::validate_release_url(address, false)?;
        if url.path() != format!("/desktop-downloads/phoenix-{version}-portable.zip")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("便携版下载地址与版本不匹配".to_owned());
        }
        Ok(url)
    }

    async fn download(client: &Client, url: Url, limit: usize) -> Result<Vec<u8>, String> {
        let mut response = client
            .get(url)
            .send()
            .await
            .map_err(|_| "便携版下载失败或超时".to_owned())?;
        if response.status() != reqwest::StatusCode::OK {
            return Err("服务器未返回便携版更新文件".to_owned());
        }
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err("便携版更新文件过大".to_owned());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "便携版下载中断".to_owned())?
        {
            if chunk.len() > limit - bytes.len() {
                return Err("便携版更新文件过大".to_owned());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    fn verify(key: &[u8; 32], version: &str, bytes: &[u8], sig_hex: &[u8]) -> Result<(), String> {
        let invalid = || "便携版更新签名无效".to_owned();
        let mut sig = [0; 64];
        hex::decode_to_slice(sig_hex, &mut sig).map_err(|_| invalid())?;
        let mut message = format!("phoenix-portable-v1\n{version}\n").into_bytes();
        message.extend_from_slice(bytes);
        UnparsedPublicKey::new(&ED25519, key)
            .verify(&message, &sig)
            .map_err(|_| invalid())
    }

    fn asset_name(path: &str) -> Option<&str> {
        let name = path.strip_prefix("static-data/assets/")?;
        let stem = name.strip_suffix(".png")?;
        // Bundled assets are flat PNGs; nested directories are runtime cache.
        if stem.is_empty()
            || stem.len() > 80
            || !stem
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
        {
            return None;
        }
        if matches!(stem, "con" | "prn" | "aux" | "nul")
            || stem.len() == 4
                && (stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.as_bytes()[3].is_ascii_digit()
        {
            return None;
        }
        Some(name)
    }

    fn unpack(bytes: &[u8], stage: &Path) -> Result<(), String> {
        let invalid = || "便携版压缩包结构无效".to_owned();
        let io_failed = || "无法暂存便携版更新文件".to_owned();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
        if zip.len() > 128 {
            return Err(invalid());
        }
        let assets = stage.join("assets");
        fs::create_dir(&assets).map_err(|_| io_failed())?;
        let mut names = HashSet::new();
        let mut total = 0;
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index).map_err(|_| invalid())?;
            let path = std::str::from_utf8(entry.name_raw()).map_err(|_| invalid())?;
            if !names.insert(path.to_owned()) {
                return Err(invalid());
            }
            let kind = entry.unix_mode().unwrap_or(0) & 0o170000;
            if entry.is_dir() {
                if !matches!(path, "static-data/" | "static-data/assets/")
                    || !matches!(kind, 0 | 0o040000)
                    || entry.size() != 0
                {
                    return Err(invalid());
                }
                continue;
            }
            if !matches!(kind, 0 | 0o100000) {
                return Err(invalid());
            }
            let destination = match path {
                EXE if entry.size() > 0 => stage.join("candidate.exe"),
                MARKER if entry.size() <= 1024 => {
                    io::copy(&mut entry.take(1025), &mut io::sink()).map_err(|_| invalid())?;
                    continue;
                }
                _ => assets.join(asset_name(path).ok_or_else(invalid)?),
            };
            let remaining = EXPANDED_LIMIT - total;
            let size = entry.size();
            if size > remaining {
                return Err("便携版解压文件过大".to_owned());
            }
            let mut output = File::create_new(destination).map_err(|_| io_failed())?;
            let copied = io::copy(&mut entry.by_ref().take(remaining + 1), &mut output)
                .map_err(|_| invalid())?;
            if copied != size {
                return Err(invalid());
            }
            output.sync_all().map_err(|_| io_failed())?;
            total += copied;
        }
        if !names.contains(EXE) {
            return Err(invalid());
        }
        Ok(())
    }

    struct Stage(PathBuf);

    impl Drop for Stage {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn start_helper(exe: &Path, stage: &Path) -> Result<(), String> {
        let system32 = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or_else(|| "无法定位 Windows PowerShell".to_owned())?
            .join("System32");
        let script = include_str!("portable_update.ps1");
        let encoded = STANDARD.encode(
            script
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        let mut child = Command::new(system32.join("WindowsPowerShell/v1.0/powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded])
            .env("PHOENIX_UPDATE_EXE", exe)
            .env("PHOENIX_UPDATE_PID", std::process::id().to_string())
            .current_dir(system32)
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "无法启动 Windows 更新助手".to_owned())?;
        let ready = stage.join("ready");
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if !matches!(child.try_wait(), Ok(None)) {
                break;
            }
            if plain(&ready, false) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = child.kill();
        let _ = child.wait();
        Err("Windows 更新助手未能就绪，当前程序未退出".to_owned())
    }

    pub(super) async fn install(
        app: tauri::AppHandle,
        version: String,
        url: String,
    ) -> Result<(), String> {
        let (exe, key) = installation()?;
        let url = package_url(&app.package_info().version, &version, &url)?;
        let sig_url =
            Url::parse(&format!("{url}.sig")).map_err(|_| "便携版签名地址无效".to_owned())?;
        let stage = exe.parent().unwrap().join(STAGING);
        fs::create_dir(&stage).map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                "已有便携版更新进行中，或上次更新保留了恢复文件".to_owned()
            } else {
                "无法创建便携版更新目录，请检查写入权限".to_owned()
            }
        })?;
        let stage = Stage(stage);
        let client = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|_| "无法创建便携版下载请求".to_owned())?;
        let sig = download(&client, sig_url, 128).await?;
        let zip = download(&client, url, DOWNLOAD_LIMIT).await?;
        let stage = tauri::async_runtime::spawn_blocking(move || {
            verify(&key, &version, &zip, &sig)?;
            unpack(&zip, &stage.0)?;
            start_helper(&exe, &stage.0)?;
            Ok::<_, String>(stage)
        })
        .await
        .map_err(|_| "无法处理便携版更新文件".to_owned())??;
        // The helper now owns staging and will wait for this process to stop before moving files.
        std::mem::forget(stage);
        app.exit(0);
        Ok(())
    }
}
