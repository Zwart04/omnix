//! GitHub release check plus one-click install of the platform package.
//!
//! The check runs off the UI thread; the install path downloads only from the
//! release assets themselves and refuses asset names that are not plain files.

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

const API: &str = "https://api.github.com/repos/Zwart04/omnix/releases/latest";
const UA: &str = "omnix-updater";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    body: Option<String>,
    assets: Vec<Asset>,
}

#[derive(Clone, Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    size: u64,
    digest: Option<String>,
}

struct Update {
    version: String,
    asset: Asset,
    notes: String,
    preview: Option<String>,
}

/// Latest release when it is newer than this build, otherwise `None`.
fn check() -> Result<Option<Update>> {
    let release: Release =
        serde_json::from_str(&fetch(API)?).context("parse the GitHub release")?;
    let version = release
        .tag_name
        .strip_prefix('v')
        .context("invalid release tag")?;
    if !newer(&release.tag_name, env!("CARGO_PKG_VERSION")) {
        return Ok(None);
    }
    let Some(asset) = pick_asset(&release.assets) else {
        bail!("release {version} has no package for this platform");
    };
    let preview_url = format!(
        "https://github.com/Zwart04/omnix/releases/download/{}/release-preview.png",
        release.tag_name
    );
    let preview = release
        .assets
        .iter()
        .any(|a| a.name == "release-preview.png" && a.browser_download_url == preview_url)
        .then_some(preview_url);
    Ok(Some(Update {
        version: version.to_owned(),
        asset: asset.clone(),
        notes: release.body.unwrap_or_default(),
        preview,
    }))
}

/// Payload for the `updateCheck` RPC.
pub fn check_payload() -> Result<Value> {
    let current = env!("CARGO_PKG_VERSION");
    Ok(match check()? {
        Some(update) => json!({
            "available": true,
            "current": current,
            "version": update.version,
            "notes": update.notes,
            "preview": update.preview,
        }),
        None => json!({"available": false, "current": current}),
    })
}

/// Download and hand the release package to the platform installer.
///
/// `restart` is used on Linux, where a writeable binary is replaced in place
/// and a fresh process is spawned; Windows quits so the installer can finish.
pub fn install(restart: bool) -> Result<Value> {
    let Some(update) = check()? else {
        return Ok(json!({
            "ok": true,
            "quit": false,
            "message": format!("Omnix {} is up to date.", env!("CARGO_PKG_VERSION")),
        }));
    };
    // Let the browser download the ad-hoc DMG with normal macOS quarantine.
    // Never stage or open it ourselves, even if Gatekeeper settings are relaxed.
    #[cfg(target_os = "macos")]
    if update.asset.name.ends_with("-macOS-universal-adhoc.dmg") {
        crate::setup::open_url(&format!(
            "https://github.com/Zwart04/omnix/releases/tag/v{}",
            update.version
        ))?;
        return Ok(json!({
            "ok": true,
            "quit": false,
            "message": format!("Download {} manually from the GitHub release. This build is not notarized.", update.asset.name),
        }));
    }
    let bytes = download(&update.asset, &update.version)?;
    install_asset(&update.asset.name, &bytes, &update.version, restart)
}

fn fetch(url: &str) -> Result<String> {
    let response = ureq::get(url)
        .set("User-Agent", UA)
        .set("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(20))
        .call()
        .with_context(|| format!("GET {url}"))?;
    response.into_string().context("read the GitHub response")
}

fn package_url<'a>(asset: &'a Asset, version: &str) -> Result<&'a str> {
    safe_name(&asset.name)?;
    if asset.browser_download_url
        != format!(
            "https://github.com/Zwart04/omnix/releases/download/v{version}/{}",
            asset.name
        )
    {
        bail!("package URL does not match release {version}");
    }
    Ok(&asset.browser_download_url)
}

fn download(asset: &Asset, version: &str) -> Result<Vec<u8>> {
    let url = package_url(asset, version)?;
    if !(1..=300 * 1024 * 1024).contains(&asset.size) {
        bail!("invalid release download size: {} bytes", asset.size);
    }
    let response = ureq::get(url)
        .set("User-Agent", UA)
        .timeout(Duration::from_secs(120))
        .call()
        .with_context(|| format!("GET {url}"))?;
    let bytes = read_download(response.into_reader(), asset.size)?;
    verify_download(&bytes, asset.digest.as_deref())?;
    Ok(bytes)
}

fn read_download(reader: impl Read, size: u64) -> Result<Vec<u8>> {
    // Read one extra byte: `take(limit)` alone silently accepts a truncated binary.
    let mut bytes = Vec::with_capacity(size as usize + 1);
    reader
        .take(size + 1)
        .read_to_end(&mut bytes)
        .context("read the release download")?;
    if bytes.len() as u64 != size {
        bail!("release download size mismatch; update not installed");
    }
    Ok(bytes)
}

fn verify_download(bytes: &[u8], digest: Option<&str>) -> Result<()> {
    use sha2::{Digest, Sha256};
    let expected = digest
        .and_then(|s| s.strip_prefix("sha256:"))
        .context("release missing SHA-256; update not opened")?;
    if format!("{:x}", Sha256::digest(bytes)) != expected {
        bail!("release checksum mismatch; update not opened");
    }
    Ok(())
}

fn pick_asset(assets: &[Asset]) -> Option<&Asset> {
    if cfg!(target_os = "windows") {
        return assets.iter().find(|asset| {
            let name = asset.name.to_ascii_lowercase();
            name.ends_with(".exe") && name.contains("setup")
        });
    }
    if cfg!(target_os = "macos") {
        return assets
            .iter()
            .find(|asset| asset.name.ends_with("-macOS-universal.dmg"))
            .or_else(|| {
                assets
                    .iter()
                    .find(|asset| asset.name.ends_with("-macOS-universal-adhoc.dmg"))
            });
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        // A rename needs write and search permission on the parent directory.
        let writable = std::env::current_exe()
            .ok()
            .and_then(|exe| CString::new(exe.parent()?.as_os_str().as_bytes()).ok())
            .is_some_and(|dir| {
                // SAFETY: dir is a live NUL-terminated path.
                unsafe { libc::access(dir.as_ptr(), libc::W_OK | libc::X_OK) == 0 }
            });
        let package = if Path::new("/etc/arch-release").exists() {
            Some(".pkg.tar.zst")
        } else if Path::new("/etc/debian_version").exists() {
            Some(".deb")
        } else {
            None
        };
        pick_linux_asset(assets, writable, package)
    }
    #[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
    None
}

#[cfg(target_os = "linux")]
fn portable(name: &str) -> bool {
    name.ends_with("-Linux-x64") || name == "omnix-linux-x64"
}

#[cfg(all(target_os = "linux", any(target_arch = "x86_64", test)))]
fn pick_linux_asset<'a>(
    assets: &'a [Asset],
    writable: bool,
    package: Option<&str>,
) -> Option<&'a Asset> {
    assets
        .iter()
        .find(|asset| writable && portable(&asset.name))
        .or_else(|| {
            let suffix = package?;
            assets.iter().find(|asset| asset.name.ends_with(suffix))
        })
}

fn temp_file(name: &str, bytes: &[u8]) -> Result<PathBuf> {
    let name = safe_name(name)?;
    #[cfg(unix)]
    let dir = {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        // SAFETY: geteuid takes no arguments and has no preconditions.
        let uid = unsafe { libc::geteuid() };
        let dir = std::env::temp_dir().join(format!("omnix-update-{uid}"));
        fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(&dir)?;
        let meta = dir.symlink_metadata()?;
        if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
            bail!("unsafe update directory: {}", dir.display());
        }
        dir
    };
    #[cfg(not(unix))]
    let dir = {
        let dir = std::env::temp_dir().join("omnix-update");
        fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
        dir
    };
    // Downloads pile up when an installer is never opened; keep a week.
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|time| time.elapsed().ok())
                .map(|age| age.as_secs() > 7 * 24 * 3600)
                .unwrap_or(false);
            if old {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let path = dir.join(format!("{}-{name}", crate::agent::new_session_id()));
    let mut file =
        fs::File::create_new(&path).with_context(|| format!("create {}", path.display()))?;
    if let Err(err) = file.write_all(bytes) {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(err).with_context(|| format!("write {}", path.display()));
    }
    Ok(path)
}

fn safe_name(name: &str) -> Result<&str> {
    let path = Path::new(name);
    if name.is_empty()
        || name.contains(['\\', ':', '\0'])
        || path.file_name().and_then(|part| part.to_str()) != Some(name)
    {
        bail!("refusing unsafe asset name '{name}'");
    }
    Ok(name)
}

fn newer(candidate: &str, current: &str) -> bool {
    // Latest also distributes the public Beta to 0.9.x Alpha installations.
    let parse = |s: &str| semver::Version::parse(s.strip_prefix('v').unwrap_or(s));
    let (Ok(next), Ok(installed)) = (parse(candidate), parse(current)) else {
        return false;
    };
    (next.pre.is_empty() || next.pre.as_str() == "beta") && next.cmp_precedence(&installed).is_gt()
}

#[cfg(target_os = "windows")]
fn install_asset(name: &str, bytes: &[u8], _version: &str, _restart: bool) -> Result<Value> {
    let path = temp_file(name, bytes)?;
    crate::syscmd::command(&path)
        .args(["/SILENT", "/CLOSEAPPLICATIONS", "/NORESTART"])
        .spawn()
        .with_context(|| format!("run {}", path.display()))?;
    Ok(json!({
        "ok": true,
        "quit": true,
        "message": "Installer started. Omnix will close and update.",
    }))
}

#[cfg(target_os = "macos")]
fn install_asset(name: &str, bytes: &[u8], version: &str, _restart: bool) -> Result<Value> {
    let path = temp_file(name, bytes)?;
    let assessment = crate::syscmd::command("/usr/sbin/spctl")
        .args([
            "--assess",
            "--type",
            "open",
            "--context",
            "context:primary-signature",
        ])
        .arg(&path)
        .output()
        .context("check installer with Gatekeeper")?;
    if !assessment.status.success() {
        bail!("Gatekeeper did not approve the update; disk image not opened");
    }
    if !crate::syscmd::command("/usr/bin/open")
        .arg(&path)
        .status()
        .context("open the disk image")?
        .success()
    {
        bail!("macOS could not open the disk image");
    }
    Ok(json!({
        "ok": true,
        "quit": true,
        "message": format!("Omnix {version} disk image opened. Drag Omnix into Applications."),
    }))
}

#[cfg(target_os = "linux")]
fn install_asset(name: &str, bytes: &[u8], version: &str, restart: bool) -> Result<Value> {
    if portable(name) {
        let exe = replace_exe(bytes)?;
        if restart {
            crate::syscmd::command(&exe).spawn().with_context(|| {
                format!(
                    "Omnix {version} installed; could not restart {}",
                    exe.display()
                )
            })?;
        }
        return Ok(json!({
            "ok": true,
            "quit": restart,
            "message": format!("Omnix {version} installed."),
        }));
    }
    let path = temp_file(name, bytes)?;
    let opened = crate::syscmd::command("xdg-open")
        .arg(&path)
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    Ok(if opened {
        json!({
            "ok": true,
            "quit": false,
            "message": format!("Omnix {version} package opened in your installer."),
        })
    } else {
        json!({
            "ok": false,
            "quit": false,
            "message": format!("Package saved to {}. Install it with your package manager.", path.display()),
        })
    })
}

#[cfg(target_os = "linux")]
fn replace_exe(bytes: &[u8]) -> Result<PathBuf> {
    let exe = std::env::current_exe().context("locate the running binary")?;
    replace_at(&exe, bytes)
}

/// Swap a binary in place and hand back the path captured before the rename.
/// Afterwards `/proc/self/exe` reports `"<path> (deleted)"`, so the caller must
/// relaunch this path instead of asking for `current_exe()` again.
#[cfg(target_os = "linux")]
pub(crate) fn replace_at(exe: &Path, bytes: &[u8]) -> Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let staged = exe.with_file_name(format!(".omnix-{}.new", crate::agent::new_session_id()));
    let mut file =
        fs::File::create_new(&staged).with_context(|| format!("create {}", staged.display()))?;
    let written = file
        .write_all(bytes)
        .and_then(|()| file.set_permissions(fs::Permissions::from_mode(0o755)))
        .and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = written.and_then(|()| fs::rename(&staged, exe)) {
        let _ = fs::remove_file(&staged);
        return Err(err).with_context(|| format!("replace {}", exe.display()));
    }
    Ok(exe.to_path_buf())
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn install_asset(_name: &str, _bytes: &[u8], _version: &str, _restart: bool) -> Result<Value> {
    bail!("self-update is not supported on this platform")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_rejects_short_or_oversized_downloads() {
        assert!(read_download(&b"ab"[..], 3).is_err());
        assert!(read_download(&b"abcd"[..], 3).is_err());
        assert_eq!(read_download(&b"abc"[..], 3).unwrap(), b"abc");
    }

    #[test]
    fn update_rejects_missing_or_changed_digest() {
        let digest =
            Some("sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(verify_download(b"abc", digest).is_ok());
        assert!(verify_download(b"abd", digest).is_err());
        assert!(verify_download(b"abc", None).is_err());
    }

    #[test]
    fn package_must_come_from_the_selected_release() {
        let mut asset = Asset {
            name: "Omnix-1.0.0-beta-Linux-x64".into(),
            browser_download_url: "https://github.com/Zwart04/omnix/releases/download/v1.0.0-beta/Omnix-1.0.0-beta-Linux-x64".into(),
            size: 3,
            digest: None,
        };
        assert!(package_url(&asset, "1.0.0-beta").is_ok());
        assert!(package_url(&asset, "1.0.0").is_err());
        asset.browser_download_url = asset.browser_download_url.replace("Zwart04", "other");
        assert!(package_url(&asset, "1.0.0-beta").is_err());
    }

    #[test]
    fn newer_compares_numerically() {
        assert!(newer("0.6.0", "0.5.9"));
        assert!(newer("v0.10.0", "0.9.9"));
        assert!(newer("v1.0.0", "1.0.0-beta"));
        assert!(!newer("v0.9.9", "1.0.0-beta"));
        assert!(newer("v1.0.0-beta", "0.9.0"));
        assert!(newer("v1.0.0-beta", "0.9.9"));
        assert!(!newer("v1.0.0-beta", "1.0.0-beta"));
        assert!(!newer("v1.0.0-beta", "1.0.0"));
        assert!(!newer("v1.0.0-beta", "1.0.1"));
        assert!(!newer("v2.0.0-alpha", "1.0.0-beta"));
        assert!(!newer("v2.0.0oops", "1.0.0-beta"));
        assert!(!newer("v1.0.0", "1.0.0+local-build"));
        assert!(!newer("0.6.0", "0.6.0"));
        assert!(!newer("0.5.9", "0.6.0"));
    }

    #[test]
    fn asset_names_stay_in_the_temp_dir() {
        assert!(safe_name("Omnix-0.8.0-Windows-x64-Setup.exe").is_ok());
        assert!(safe_name("omnix-setup-x64.exe").is_ok());
        assert!(safe_name("../evil").is_err());
        assert!(safe_name(r"..\evil").is_err());
        assert!(safe_name("download:setup.exe").is_err());
        assert!(safe_name("").is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_update_uses_native_package_when_directory_is_read_only() {
        let assets = vec![
            Asset {
                name: "Omnix-0.8.0-Linux-Debian-Ubuntu-x64.deb".into(),
                browser_download_url: "https://example.invalid/deb".into(),
                size: 3,
                digest: None,
            },
            Asset {
                name: "Omnix-0.8.0-Linux-x64".into(),
                browser_download_url: "https://example.invalid/bin".into(),
                size: 3,
                digest: None,
            },
        ];
        assert_eq!(
            pick_linux_asset(&assets, true, Some(".deb")).map(|asset| asset.name.as_str()),
            Some("Omnix-0.8.0-Linux-x64")
        );
        assert_eq!(
            pick_linux_asset(&assets, false, Some(".deb")).map(|asset| asset.name.as_str()),
            Some("Omnix-0.8.0-Linux-Debian-Ubuntu-x64.deb")
        );
        assert!(pick_linux_asset(&assets, false, None).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn replace_hands_back_the_path_to_relaunch() {
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::control::TestDir::new("omnix-update");
        let exe = dir.join("omnix");
        fs::write(&exe, b"old").unwrap();
        let other = dir.join("unrelated");
        fs::write(&other, b"keep").unwrap();
        std::os::unix::fs::symlink(&other, exe.with_extension("new")).unwrap();
        let path = replace_at(&exe, b"new").unwrap();
        assert_eq!(path, exe, "the pre-rename path is the one callers spawn");
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_ne!(fs::metadata(&path).unwrap().permissions().mode() & 0o111, 0);
        assert_eq!(fs::read(other).unwrap(), b"keep");
    }
}
