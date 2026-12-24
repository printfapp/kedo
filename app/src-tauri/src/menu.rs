// The menu on macOS: Tauri's default menu, but with tabs.
// File › New Tab ⌘T and Close Tab ⌘W (Close Window moves to ⇧⌘W, as in
// browsers), Window › Show Next / Previous Tab (⌃Tab / ⌃⇧Tab). The page's tab
// strip does what they say (the "kedo://tab" event). Windows and Linux have no
// menu bar: the page takes the same keys itself (app/src/lib/tabs.ts).
use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// What the page's tab strip is told: "new", "close", "next" or "previous".
pub const TAB_EVENT: &str = "kedo://tab";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
  let name = app.package_info().name.clone();
  let sep = || PredefinedMenuItem::separator(app);
  let item = |id: &str, text: &str, keys: &str| MenuItem::with_id(app, id, text, true, Some(keys));
  let about = AboutMetadata {
    name: Some(name.clone()),
    ..Default::default()
  };
  let app_menu = Submenu::with_items(
    app,
    &name,
    true,
    &[
      &PredefinedMenuItem::about(app, None, Some(about))?,
      &sep()?,
      &PredefinedMenuItem::services(app, None)?,
      &sep()?,
      &PredefinedMenuItem::hide(app, None)?,
      &PredefinedMenuItem::hide_others(app, None)?,
      &PredefinedMenuItem::show_all(app, None)?,
      &sep()?,
      &PredefinedMenuItem::quit(app, None)?,
    ],
  )?;
  let file = Submenu::with_items(
    app,
    "File",
    true,
    &[
      &item("tab:new", "New Tab", "CmdOrCtrl+T")?,
      &sep()?,
      &item("tab:close", "Close Tab", "CmdOrCtrl+W")?,
      &item("window:close", "Close Window", "CmdOrCtrl+Shift+W")?,
    ],
  )?;
  let edit = Submenu::with_items(
    app,
    "Edit",
    true,
    &[
      &PredefinedMenuItem::undo(app, None)?,
      &PredefinedMenuItem::redo(app, None)?,
      &sep()?,
      &PredefinedMenuItem::cut(app, None)?,
      &PredefinedMenuItem::copy(app, None)?,
      &PredefinedMenuItem::paste(app, None)?,
      &PredefinedMenuItem::select_all(app, None)?,
    ],
  )?;
  let view = Submenu::with_items(
    app,
    "View",
    true,
    &[&PredefinedMenuItem::fullscreen(app, None)?],
  )?;
  let window = Submenu::with_items(
    app,
    "Window",
    true,
    &[
      &PredefinedMenuItem::minimize(app, None)?,
      &PredefinedMenuItem::maximize(app, None)?,
      &sep()?,
      &item("tab:next", "Show Next Tab", "Ctrl+Tab")?,
      &item("tab:previous", "Show Previous Tab", "Ctrl+Shift+Tab")?,
    ],
  )?;
  Menu::with_items(app, &[&app_menu, &file, &edit, &view, &window])
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
  let id = event.id().as_ref();
  if id == "window:close" {
    if let Some(w) = app.get_webview_window("main") {
      let _ = w.close();
    }
  } else if let Some(action) = id.strip_prefix("tab:") {
    let _ = app.emit(TAB_EVENT, action);
  }
}
