//! The `kedo` command.
//!
//! The CLI ships inside the app as a sidecar: `kedo-cli` next to the app's own
//! program, compiled for each platform by packages/cli/scripts/sidecar.mjs. It
//! needs no Node. "Install the kedo command" (Settings) puts it on the PATH
//! under this channel's name (kedo, kedo-test or kedo-dev, so a test build never
//! replaces the real one):
//!   macOS    a link in /usr/local/bin (an administrator's password when that
//!            folder isn't writable); it follows the app's updates
//!   Linux    a copy in ~/.local/bin (an AppImage's own files move on each run)
//!   Windows  a copy in %LOCALAPPDATA%\<identifier>\bin, added to the user's Path
//! A copy is replaced when a newer app starts (`refresh`); cli.json in the app's
//! local data folder remembers where it went and from which version.

use std::path::{Path, PathBuf};
#[cfg(any(target_os = "macos", windows))]
use std::process::Command;

use tauri::{AppHandle, Manager};

fn name() -> &'static str {
  match env!("KEDO_CHANNEL") {
    "production" => "kedo",
    "test" => "kedo-test",
    _ => "kedo-dev",
  }
}

const SIDECAR: &str = if cfg!(windows) {
  "kedo-cli.exe"
} else {
  "kedo-cli"
};

/// The command inside the app: next to the app's program, or on Linux gzipped
/// among its resources (the AppImage step can't take a Bun-compiled program).
#[cfg(target_os = "linux")]
fn bundled(app: &AppHandle) -> Result<PathBuf, String> {
  let d = app.path().resource_dir().map_err(|e| e.to_string())?;
  Ok(d.join("kedo-cli.gz"))
}

#[cfg(not(target_os = "linux"))]
fn bundled(_app: &AppHandle) -> Result<PathBuf, String> {
  let exe = std::env::current_exe().map_err(|e| e.to_string())?;
  Ok(
    exe
      .parent()
      .ok_or("The app's folder is unknown.")?
      .join(SIDECAR),
  )
}

#[cfg(target_os = "macos")]
fn target(_app: &AppHandle) -> Result<PathBuf, String> {
  Ok(PathBuf::from("/usr/local/bin").join(name()))
}

#[cfg(target_os = "linux")]
fn target(app: &AppHandle) -> Result<PathBuf, String> {
  let home = app.path().home_dir().map_err(|e| e.to_string())?;
  Ok(home.join(".local").join("bin").join(name()))
}

#[cfg(windows)]
fn target(app: &AppHandle) -> Result<PathBuf, String> {
  let d = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
  Ok(d.join("bin").join(format!("{}.exe", name())))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
  /// The command: kedo, kedo-test or kedo-dev.
  name: String,
  /// Where it is (or would be) installed.
  path: String,
  /// This app has the command inside (every build made by tauri dev / build).
  bundled: bool,
  installed: bool,
  /// Its folder is on the PATH (a new terminal finds it).
  on_path: bool,
  /// Something else, not kedo's, is at `path`.
  other: bool,
}

// ---------- copies (Linux, Windows) ----------

#[derive(serde::Serialize, serde::Deserialize)]
struct Marker {
  path: String,
  version: String,
}

fn marker_file(app: &AppHandle) -> Result<PathBuf, String> {
  Ok(
    app
      .path()
      .app_local_data_dir()
      .map_err(|e| e.to_string())?
      .join("cli.json"),
  )
}

fn read_marker(app: &AppHandle) -> Option<Marker> {
  let text = std::fs::read_to_string(marker_file(app).ok()?).ok()?;
  serde_json::from_str(&text).ok()
}

fn write_marker(app: &AppHandle, path: &Path) -> Result<(), String> {
  let f = marker_file(app)?;
  if let Some(d) = f.parent() {
    std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
  }
  let m = Marker {
    path: path.display().to_string(),
    version: app.package_info().version.to_string(),
  };
  std::fs::write(f, serde_json::to_string(&m).unwrap_or_default()).map_err(|e| e.to_string())
}

/// Copies through a temporary file, so a running copy (an MCP server, say) is
/// never half-written: renamed over on Unix; moved aside first on Windows, which
/// can't replace a running program but can rename it.
fn copy_into(src: &Path, dst: &Path) -> std::io::Result<()> {
  if let Some(d) = dst.parent() {
    std::fs::create_dir_all(d)?;
  }
  let tmp = dst.with_extension("new");
  #[cfg(target_os = "linux")]
  {
    let mut gz = flate2::read::GzDecoder::new(std::fs::File::open(src)?);
    std::io::copy(&mut gz, &mut std::fs::File::create(&tmp)?)?;
  }
  #[cfg(not(target_os = "linux"))]
  std::fs::copy(src, &tmp)?;
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))?;
  }
  #[cfg(windows)]
  {
    let old = dst.with_extension("old");
    let _ = std::fs::remove_file(&old);
    if dst.exists() {
      let _ = std::fs::rename(dst, &old);
    }
  }
  std::fs::rename(&tmp, dst)
}

/// At launch: a copy installed by an older version is replaced with this one's.
pub fn refresh(app: &AppHandle) {
  if cfg!(target_os = "macos") {
    return;
  }
  let Some(m) = read_marker(app) else { return };
  if m.version == app.package_info().version.to_string() {
    return;
  }
  let dst = PathBuf::from(&m.path);
  let Ok(src) = bundled(app) else { return };
  if !dst.exists() || !src.exists() {
    return;
  }
  match copy_into(&src, &dst) {
    Ok(()) => {
      let _ = write_marker(app, &dst);
    }
    Err(e) => log::warn!("kedo command: couldn't update {}: {e}", dst.display()),
  }
}

// ---------- the link (macOS) ----------

/// A link to some app's kedo-cli (this one's, or one that moved or was removed).
fn is_our_link(p: &Path) -> bool {
  std::fs::read_link(p)
    .ok()
    .is_some_and(|t| t.file_name().is_some_and(|n| n == SIDECAR))
}

/// Runs `script` with sh as an administrator: macOS asks for the password.
#[cfg(target_os = "macos")]
fn as_admin(script: &str) -> Result<(), String> {
  let esc = script.replace('\\', "\\\\").replace('"', "\\\"");
  let out = Command::new("osascript")
    .args([
      "-e",
      &format!("do shell script \"{esc}\" with administrator privileges"),
    ])
    .output()
    .map_err(|e| e.to_string())?;
  if out.status.success() {
    return Ok(());
  }
  let err = String::from_utf8_lossy(&out.stderr);
  Err(if err.contains("-128") {
    "Cancelled.".to_string()
  } else {
    err.trim().to_string()
  })
}

#[cfg(target_os = "macos")]
fn sh_quote(p: &Path) -> String {
  format!("'{}'", p.display().to_string().replace('\'', "'\\''"))
}

// ---------- the PATH (Windows) ----------

#[cfg(windows)]
fn user_path(edit: Option<(&Path, bool)>) -> Result<String, String> {
  let script = match edit {
    None => "[Environment]::GetEnvironmentVariable('Path','User')".to_string(),
    Some((_, add)) => format!(
      "$d=$env:KEDO_BIN_DIR; $p=[Environment]::GetEnvironmentVariable('Path','User'); \
       $parts=@(\"$p\" -split ';' | Where-Object {{ $_ -and $_ -ne $d }}); \
       {} [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')",
      if add { "$parts += $d;" } else { "" }
    ),
  };
  let mut cmd = Command::new("powershell");
  cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
  if let Some((dir, _)) = edit {
    cmd.env("KEDO_BIN_DIR", dir);
  }
  hide_window(&mut cmd);
  let out = cmd.output().map_err(|e| e.to_string())?;
  if !out.status.success() {
    return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
  }
  Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

// ---------- status, install, remove ----------

fn on_path(dir: &Path) -> bool {
  if cfg!(target_os = "macos") {
    // In /etc/paths: every terminal has it (the app itself, opened from the
    // Finder, has a shorter PATH).
    return true;
  }
  #[cfg(windows)]
  let path = user_path(None).unwrap_or_default();
  #[cfg(not(windows))]
  let path = std::env::var("PATH").unwrap_or_default();
  let sep = if cfg!(windows) { ';' } else { ':' };
  path
    .split(sep)
    .any(|p| Path::new(p.trim_end_matches(['/', '\\'])) == dir)
}

fn status(app: &AppHandle) -> Result<CliStatus, String> {
  let src = bundled(app)?;
  let dst = target(app)?;
  let exists = dst.symlink_metadata().is_ok();
  let installed = if cfg!(target_os = "macos") {
    match (std::fs::canonicalize(&dst), std::fs::canonicalize(&src)) {
      (Ok(a), Ok(b)) => a == b,
      _ => false,
    }
  } else {
    exists && read_marker(app).is_some_and(|m| Path::new(&m.path) == dst)
  };
  let ours = installed || (cfg!(target_os = "macos") && is_our_link(&dst));
  Ok(CliStatus {
    name: name().to_string(),
    path: dst.display().to_string(),
    bundled: src.exists(),
    installed,
    on_path: dst.parent().is_some_and(on_path),
    other: exists && !ours,
  })
}

fn install(app: &AppHandle) -> Result<(), String> {
  let s = status(app)?;
  let src = bundled(app)?;
  let dst = target(app)?;
  if !s.bundled {
    return Err(format!(
      "This build of the app has no kedo command inside ({} is missing).",
      src.display()
    ));
  }
  if s.other {
    return Err(format!(
      "{} already exists and isn't kedo's. Remove or rename it, then try again.",
      dst.display()
    ));
  }
  #[cfg(target_os = "macos")]
  {
    let _ = app;
    let direct = (|| {
      if dst.symlink_metadata().is_ok() {
        std::fs::remove_file(&dst)?;
      }
      std::fs::create_dir_all("/usr/local/bin")?;
      std::os::unix::fs::symlink(&src, &dst)
    })();
    match direct {
      Ok(()) => Ok(()),
      Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => as_admin(&format!(
        "mkdir -p /usr/local/bin && ln -sfn {} {}",
        sh_quote(&src),
        sh_quote(&dst)
      )),
      Err(e) => Err(e.to_string()),
    }
  }
  #[cfg(not(target_os = "macos"))]
  {
    copy_into(&src, &dst).map_err(|e| format!("{}: {e}", dst.display()))?;
    write_marker(app, &dst)?;
    #[cfg(windows)]
    if let Some(dir) = dst.parent() {
      user_path(Some((dir, true)))?;
    }
    Ok(())
  }
}

fn remove(app: &AppHandle) -> Result<(), String> {
  let s = status(app)?;
  let dst = target(app)?;
  if s.other {
    return Err(format!(
      "{} isn't kedo's; it was left alone.",
      dst.display()
    ));
  }
  #[cfg(target_os = "macos")]
  {
    let _ = app;
    match std::fs::remove_file(&dst) {
      Ok(()) => Ok(()),
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
      Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
        as_admin(&format!("rm -f {}", sh_quote(&dst)))
      }
      Err(e) => Err(e.to_string()),
    }
  }
  #[cfg(not(target_os = "macos"))]
  {
    for p in [dst.clone(), dst.with_extension("old")] {
      match std::fs::remove_file(&p) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{}: {e}", p.display())),
      }
    }
    #[cfg(windows)]
    if let Some(dir) = dst.parent() {
      user_path(Some((dir, false)))?;
    }
    if let Ok(f) = marker_file(app) {
      let _ = std::fs::remove_file(f);
    }
    Ok(())
  }
}

#[tauri::command]
pub async fn cli_status(app: AppHandle) -> Result<CliStatus, String> {
  tauri::async_runtime::spawn_blocking(move || status(&app))
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_cli(app: AppHandle) -> Result<CliStatus, String> {
  tauri::async_runtime::spawn_blocking(move || {
    install(&app)?;
    status(&app)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn remove_cli(app: AppHandle) -> Result<CliStatus, String> {
  tauri::async_runtime::spawn_blocking(move || {
    remove(&app)?;
    status(&app)
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Runs a helper program without flashing a console window.
#[cfg(windows)]
fn hide_window(cmd: &mut std::process::Command) {
  use std::os::windows::process::CommandExt;
  cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
}
