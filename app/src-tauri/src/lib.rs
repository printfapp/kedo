// kedo desktop shell: the app's pages in a native window.
//
// A workspace is a .kedo file on this computer (or kept elsewhere). The
// page keeps a file's workspace in memory and writes it through workspace.rs,
// which also hands it the files the system asks kedo to open (double-click,
// "Open with": RunEvent::Opened on macOS, the program's arguments elsewhere).
// One kedo runs at a time: on Windows and Linux opening a file starts the
// program again, and the single-instance plugin hands its arguments to the
// running one, whose page opens the file in a tab (or the tab it's in). No
// server runs on this computer. The dialog + fs plugins let exports save
// files, which a webview can't do with browser-style downloads. The `kedo`
// command ships inside the app; Settings puts it on the PATH (cli.rs).
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(desktop)]
mod cli;
#[cfg(target_os = "macos")]
mod menu;
#[cfg(mobile)]
mod native;
#[cfg(all(feature = "updates", desktop))]
mod updates;
mod workspace;

/// The window's title: the open tab's name, then the app's ("Family — kedo").
#[tauri::command]
fn set_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
  let app = window.app_handle().package_info().name.clone();
  let t = if title.is_empty() { app } else { format!("{title} — {app}") };
  window.set_title(&t).map_err(|e| e.to_string())
}

/// Opens a web page in the default browser: https links only.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
  if !url.starts_with("https://") || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
    return Err("Not a web link.".into());
  }
  #[cfg(target_os = "macos")]
  let r = std::process::Command::new("open").arg(&url).spawn();
  // Not `cmd /c start`: cmd reads the link's & as its own.
  #[cfg(target_os = "windows")]
  let r = std::process::Command::new("rundll32")
    .args(["url.dll,FileProtocolHandler", &url])
    .spawn();
  #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
  let r = std::process::Command::new("xdg-open").arg(&url).spawn();
  r.map(|_| ()).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default();
  // First, so a second kedo stops before it sets anything up.
  #[cfg(desktop)]
  let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
    for f in workspace::kedo_files(args.into_iter().skip(1), Some(std::path::Path::new(&cwd))) {
      workspace::open(app, f);
    }
    if let Some(w) = app.get_webview_window("main") {
      let _ = w.unminimize();
      let _ = w.show();
      let _ = w.set_focus();
    }
  }));
  // Mobile: reminders as local notifications (scheduled by the page).
  #[cfg(mobile)]
  let builder = builder
    .plugin(tauri_plugin_notification::init())
    .manage(native::Links::default());
  // In-app updates (the `updates` feature): the updater plugin and its state.
  #[cfg(all(feature = "updates", desktop))]
  let builder = builder
    .plugin(tauri_plugin_updater::Builder::new().build())
    .manage(printf_updater::PendingUpdate::default());
  builder
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .manage(workspace::Opened::default())
    .manage(workspace::Files::default())
    .invoke_handler(tauri::generate_handler![
      #[cfg(all(feature = "updates", desktop))]
      updates::get_update_settings,
      #[cfg(all(feature = "updates", desktop))]
      updates::set_update_mode,
      #[cfg(all(feature = "updates", desktop))]
      updates::get_pending_update,
      #[cfg(all(feature = "updates", desktop))]
      updates::installed_update_version,
      #[cfg(all(feature = "updates", desktop))]
      updates::check_for_updates,
      #[cfg(all(feature = "updates", desktop))]
      updates::install_pending_update,
      #[cfg(all(feature = "updates", desktop))]
      updates::retry_update,
      #[cfg(all(feature = "updates", desktop))]
      updates::skip_pending_update,
      #[cfg(all(feature = "updates", desktop))]
      updates::restart_app,
      workspace::read_workspace,
      workspace::write_workspace,
      workspace::workspace_changed,
      workspace::set_app_workspace,
      workspace::workspaces_exist,
      workspace::opened_files,
      workspace::reveal_file,
      set_window_title,
      open_link,
      #[cfg(desktop)]
      cli::cli_status,
      #[cfg(desktop)]
      cli::install_cli,
      #[cfg(desktop)]
      cli::remove_cli,
      #[cfg(mobile)]
      native::opened_links,
      #[cfg(mobile)]
      native::native_sync,
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      for f in workspace::files_in_args() {
        workspace::open(app.handle(), f);
      }
      // The desktop app: a window of its own, and the page told it's the desktop
      // app (files, tabs). On a mobile device the page is a plain page (an add-on may lay it out).
      #[cfg(desktop)]
      {
        let init = format!("window.__KEDO_DESKTOP__ = {};", serde_json::json!({ "files": true }));
        WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
          // "kedo", "kedo Test" or "kedo Dev" (the channel's productName).
          .title(app.package_info().name.clone())
          .inner_size(1440.0, 900.0)
          .min_inner_size(1100.0, 640.0)
          .resizable(true)
          .initialization_script(&init)
          .build()?;
      }
      #[cfg(mobile)]
      {
        let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default()).build()?;
        // iOS: the page lays out the screen's safe areas itself (env(safe-area-inset-*));
        // the web view adding its own insets on top shifts it down and cuts its edges.
        #[cfg(target_os = "ios")]
        window.with_webview(|view| unsafe {
          use objc2::{msg_send, runtime::AnyObject};
          // WKWebView.scrollView.contentInsetAdjustmentBehavior = .never (2).
          let web = view.inner() as *mut AnyObject;
          let scroll: *mut AnyObject = msg_send![web, scrollView];
          let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: 2isize];
        })?;
        #[cfg(not(target_os = "ios"))]
        let _ = window;
      }
      // macOS: the menu with tabs (⌘T, ⌘W closes the tab; menu.rs).
      #[cfg(target_os = "macos")]
      {
        app.set_menu(menu::build(app.handle())?)?;
        app.on_menu_event(|app, e| menu::on_event(app, e));
      }
      #[cfg(all(feature = "updates", desktop))]
      updates::start_boot_check(app.handle());
      #[cfg(desktop)]
      {
        let handle = app.handle().clone();
        std::thread::spawn(move || cli::refresh(&handle));
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      // macOS: a .kedo file double-clicked or dropped on the Dock icon.
      #[cfg(target_os = "macos")]
      if let tauri::RunEvent::Opened { urls } = &event {
        for u in urls {
          if let Ok(p) = u.to_file_path() {
            workspace::open(app, p.to_string_lossy().into_owned());
          }
        }
      }
      // Mobile: a widget's or the lock screen's kedo:// link (native.rs).
      #[cfg(mobile)]
      if let tauri::RunEvent::Opened { urls } = &event {
        for u in urls {
          native::opened(app, u.to_string());
        }
      }
      let _ = (app, event);
    });
}
