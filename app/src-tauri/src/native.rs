// Mobile-native parts: the page hands iOS what the lock screen
// and widgets show (`native_sync`: a JSON snapshot, read by KedoNative.swift
// in the app, which stores it for the widgets and keeps the Live Activities of
// running timers in step); and links the widgets open (kedo://…) come back to
// the page: kept here until it asks (`opened_links`, at start) and sent to it
// as they come (the "kedo-link" event).
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
pub struct Links(Mutex<Vec<String>>);

/// The links opened before the page was listening (then none).
#[tauri::command]
pub fn opened_links(links: tauri::State<'_, Links>) -> Vec<String> {
  std::mem::take(&mut *links.0.lock().unwrap_or_else(|e| e.into_inner()))
}

/// A link from a widget or the lock screen: to the page (and kept until it asks).
pub fn opened(app: &AppHandle, url: String) {
  if !url.starts_with("kedo://") {
    return;
  }
  if let Some(links) = app.try_state::<Links>() {
    links.0.lock().unwrap_or_else(|e| e.into_inner()).push(url.clone());
  }
  let _ = app.emit("kedo-link", url);
}

/// What the widgets and the Live Activities show (JSON; KedoSnapshot.swift).
#[tauri::command]
pub fn native_sync(json: String) -> Result<(), String> {
  #[cfg(target_os = "ios")]
  unsafe {
    use objc2::{msg_send, runtime::AnyClass};
    let text = std::ffi::CString::new(json).map_err(|e| e.to_string())?;
    // KedoNative.swift, compiled into the app (gen/apple/Sources/kedo).
    let Some(cls) = AnyClass::get(c"KedoNative") else {
      return Err("KedoNative is missing".into());
    };
    let read: bool = msg_send![cls, sync: text.as_ptr()];
    if !read {
      return Err("the widgets couldn't read what kedo sent".into());
    }
  }
  #[cfg(not(target_os = "ios"))]
  let _ = json;
  Ok(())
}
