// .kedo workspace files: reading, writing safely, noticing changes
// made elsewhere, the files the system asks kedo to open, showing one in the
// file manager, and telling the kedo command which file the app has open. The
// page keeps the workspace in memory (@kedo/client FileStore) and writes the
// whole file after each change through `write_workspace`.
//
// Writing, as every kedo does (the kedo
// command's half is packages/client/src/node.ts):
// 1. take the lock ".<name>.lock" beside the file (made only if it isn't
//    there; one left behind for 10 s is taken away);
// 2. check that the file is the one the page last read or wrote (by hash): if
//    someone else changed it, answer "conflict" with the file's text (the page
//    runs its changes again on it and writes again);
// 3. write a temporary file beside it, flush it to disk, rename it over the
//    file (a crash or a full disk never leaves half a file). The first write of
//    each file in a session first keeps the file as it was in "<name>.bak".
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use tauri::{AppHandle, Emitter, Manager, State};

/// Files the system asked to open (double-click, "Open with"), until the page takes them.
#[derive(Default)]
pub struct Opened(pub Mutex<Vec<String>>);

/// Per file: the hash of the text the page last read or wrote; and the files backed up this session.
#[derive(Default)]
pub struct Files {
  seen: Mutex<HashMap<PathBuf, u64>>,
  backed_up: Mutex<HashSet<PathBuf>>,
}

/// The page is told about a file to open while it runs.
pub const OPEN_EVENT: &str = "kedo://open-file";

/// The answer when the file changed elsewhere: this, a newline, the file's text now.
const CONFLICT: &str = "conflict";

fn hash(text: &str) -> u64 {
  let mut h = DefaultHasher::new();
  text.hash(&mut h);
  h.finish()
}

fn read_or_none(path: &Path) -> std::io::Result<Option<String>> {
  match fs::read_to_string(path) {
    Ok(t) => Ok(Some(t)),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
    Err(e) => Err(e),
  }
}

/// What a failed read says: "missing" when there's no file (the page offers Locate…).
#[tauri::command]
pub fn read_workspace(files: State<'_, Files>, path: String) -> Result<String, String> {
  let p = PathBuf::from(&path);
  match read_or_none(&p) {
    Ok(Some(text)) => {
      if let Ok(mut seen) = files.seen.lock() {
        seen.insert(p, hash(&text));
      }
      Ok(text)
    }
    Ok(None) => Err("missing".to_string()),
    Err(e) => Err(format!("Can't read {path}: {e}")),
  }
}

/// The file's text if it changed since the page last read or wrote it (the page checks every few seconds).
#[tauri::command]
pub fn workspace_changed(files: State<'_, Files>, path: String) -> Result<Option<String>, String> {
  let p = PathBuf::from(&path);
  let Ok(Some(text)) = read_or_none(&p) else {
    return Ok(None);
  };
  let h = hash(&text);
  let mut seen = files.seen.lock().map_err(|e| e.to_string())?;
  if seen.get(&p) == Some(&h) {
    return Ok(None);
  }
  seen.insert(p, h);
  Ok(Some(text))
}

#[tauri::command]
pub fn write_workspace(files: State<'_, Files>, path: String, text: String) -> Result<(), String> {
  let p = PathBuf::from(&path);
  with_lock(&p, || {
    let now = read_or_none(&p).map_err(|e| format!("Can't read {path}: {e}"))?;
    let mut seen = files.seen.lock().map_err(|e| e.to_string())?;
    if let Some(now) = &now {
      let h = hash(now);
      if seen.get(&p).is_some_and(|s| *s != h) {
        seen.insert(p.clone(), h);
        return Err(format!("{CONFLICT}\n{now}"));
      }
    }
    let first = files
      .backed_up
      .lock()
      .map(|mut s| s.insert(p.clone()))
      .unwrap_or(false);
    write_safely(&p, &text, first && now.is_some())
      .map_err(|e| format!("Can't save {}: {e}", p.display()))?;
    seen.insert(p.clone(), hash(&text));
    Ok(())
  })
}

/// The lock beside a file: ".<name>.lock".
fn lock_path(path: &Path) -> PathBuf {
  let name = path
    .file_name()
    .and_then(|n| n.to_str())
    .unwrap_or("workspace.kedo");
  path
    .parent()
    .unwrap_or_else(|| Path::new("."))
    .join(format!(".{name}.lock"))
}

fn with_lock<T>(path: &Path, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
  let lock = lock_path(path);
  let until = Instant::now() + Duration::from_secs(5);
  loop {
    match fs::OpenOptions::new()
      .write(true)
      .create_new(true)
      .open(&lock)
    {
      Ok(mut h) => {
        let _ = writeln!(h, "{}", std::process::id());
        break;
      }
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
        let age = fs::metadata(&lock)
          .and_then(|m| m.modified())
          .ok()
          .and_then(|t| SystemTime::now().duration_since(t).ok())
          .unwrap_or_default();
        if age > Duration::from_secs(10) {
          let _ = fs::remove_file(&lock);
        } else if Instant::now() > until {
          return Err(format!(
            "{} is busy (being saved by another kedo).",
            path.display()
          ));
        } else {
          std::thread::sleep(Duration::from_millis(25));
        }
      }
      Err(e) => return Err(format!("Can't save {}: {e}", path.display())),
    }
  }
  let out = f();
  let _ = fs::remove_file(&lock);
  out
}

fn write_safely(path: &Path, text: &str, backup: bool) -> std::io::Result<()> {
  let dir = path.parent().unwrap_or_else(|| Path::new("."));
  let name = path
    .file_name()
    .and_then(|n| n.to_str())
    .unwrap_or("workspace.kedo");
  let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
  let written = (|| {
    let mut f = fs::File::create(&tmp)?;
    f.write_all(text.as_bytes())?;
    f.sync_all()?;
    if backup {
      fs::copy(path, dir.join(format!("{name}.bak")))?;
    }
    // Replaces the old file in one step (on Windows too).
    fs::rename(&tmp, path)
  })();
  if written.is_err() {
    let _ = fs::remove_file(&tmp);
  }
  written
}

/// Which of these files are there (Recent marks the others "Can't find").
#[tauri::command]
pub fn workspaces_exist(paths: Vec<String>) -> Vec<bool> {
  paths.iter().map(|p| Path::new(p).is_file()).collect()
}

/// The files the system asked to open so far (each once).
#[tauri::command]
pub fn opened_files(opened: State<'_, Opened>) -> Vec<String> {
  opened
    .0
    .lock()
    .map(|mut v| std::mem::take(&mut *v))
    .unwrap_or_default()
}

/// Tells the kedo command which file the app has open (none: a workspace that isn't a file, or the start screen):
/// "workspace.json" in the app's data folder, which the command follows when nothing says otherwise.
#[tauri::command]
pub fn set_app_workspace(app: AppHandle, file: Option<String>) -> Result<(), String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let json = serde_json::json!({ "file": file });
  fs::write(dir.join("workspace.json"), format!("{json}\n")).map_err(|e| e.to_string())
}

/// Shows the file in Finder / Explorer / the file manager.
#[tauri::command]
pub fn reveal_file(path: String) -> Result<(), String> {
  let p = Path::new(&path);
  #[cfg(target_os = "macos")]
  let r = std::process::Command::new("open").arg("-R").arg(p).spawn();
  #[cfg(target_os = "windows")]
  let r = std::process::Command::new("explorer")
    .arg(format!("/select,{}", p.display()))
    .spawn();
  #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
  let r = std::process::Command::new("xdg-open")
    .arg(p.parent().unwrap_or(p))
    .spawn();
  r.map(|_| ()).map_err(|e| e.to_string())
}

/// .kedo files among the program's arguments (Windows and Linux open files this way).
pub fn files_in_args() -> Vec<String> {
  kedo_files(std::env::args().skip(1), None)
}

/// The .kedo files among some arguments; a relative one is taken from `cwd` (a
/// second launch's folder, handed over by the single-instance plugin).
pub fn kedo_files(args: impl IntoIterator<Item = String>, cwd: Option<&Path>) -> Vec<String> {
  args
    .into_iter()
    .filter(|a| a.to_lowercase().ends_with(".kedo"))
    .map(|a| match cwd {
      Some(dir) if Path::new(&a).is_relative() => dir.join(&a).to_string_lossy().into_owned(),
      _ => a,
    })
    .filter(|a| Path::new(a).is_file())
    .collect()
}

/// A file to open: kept for the page, and the page told if it's running.
pub fn open(app: &AppHandle, path: String) {
  if let Some(opened) = app.try_state::<Opened>() {
    if let Ok(mut v) = opened.0.lock() {
      v.push(path.clone());
    }
  }
  let _ = app.emit(OPEN_EVENT, path);
}
