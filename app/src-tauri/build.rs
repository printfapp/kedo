// Compile-time settings: KEDO_BUILD_CHANNEL is dev
// (local builds: no updates), test (pre-release builds: kedo-test.json) or
// production (kedo.json). KEDO_UPDATER_ENDPOINT overrides. The identity and name
// per channel come from tauri.dev.conf.json / tauri.test.conf.json.
fn main() {
  let channel = std::env::var("KEDO_BUILD_CHANNEL").unwrap_or_else(|_| "dev".to_string());
  let endpoint = std::env::var("KEDO_UPDATER_ENDPOINT").unwrap_or_else(|_| match channel.as_str() {
    "production" => "https://printf.app/updater/kedo.json".to_string(),
    "test" => "https://printf.app/updater/kedo-test.json".to_string(),
    _ => String::new(),
  });
  println!("cargo:rustc-env=KEDO_UPDATER_ENDPOINT={endpoint}");
  println!("cargo:rustc-env=KEDO_CHANNEL={channel}");
  println!("cargo:rerun-if-env-changed=KEDO_BUILD_CHANNEL");
  println!("cargo:rerun-if-env-changed=KEDO_UPDATER_ENDPOINT");
  tauri_build::build()
}
