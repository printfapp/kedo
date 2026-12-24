// What this build of `kedo` is (set by rolldown.config.ts at bundle time).
//
// A source build (pnpm --filter @kedo/cli build) has no channel: it keeps its
// config in ~/.config/kedo and follows kedo Dev's open file.
// The command shipped inside the desktop app (scripts/sidecar.mjs) has the
// app's channel, so kedo Test's and kedo Dev's commands never touch kedo's
// settings: its own command name and config folder, and the app whose open
// file it follows.
import { homedir } from "node:os";
import { join } from "node:path";

declare const __KEDO_CLI_CHANNEL__: string;
declare const __KEDO_CLI_VERSION__: string;

export const VERSION = __KEDO_CLI_VERSION__;

const CHANNELS: Record<string, { name: string; app: string }> = {
  production: { name: "kedo", app: "app.printf.kedo" },
  test: { name: "kedo-test", app: "app.printf.kedo.test" },
  dev: { name: "kedo-dev", app: "app.printf.kedo.dev" },
};
const channel = CHANNELS[__KEDO_CLI_CHANNEL__];

/** The command's name: kedo, kedo-test or kedo-dev. Also its config folder. */
export const PROGRAM = channel?.name ?? "kedo";
/** The command shipped inside the desktop app (not a source build). */
export const hasChannel = !!channel;

/**
 * The desktop app's "workspace.json" (which file it has open: src-tauri
 * workspace.rs set_app_workspace), in its data folder. KEDO_APP_STATE: another
 * (tests).
 */
export function appStatePath(): string {
  if (process.env.KEDO_APP_STATE) return process.env.KEDO_APP_STATE;
  const id = channel?.app ?? "app.printf.kedo.dev";
  const data =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : process.platform === "win32"
        ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
        : process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(data, id, "workspace.json");
}
