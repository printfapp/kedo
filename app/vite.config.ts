import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const version = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "src-tauri/tauri.conf.json"), "utf8"),
).version;
// dev / test / production; the desktop build sets it.
const channel = process.env.KEDO_BUILD_CHANNEL || "dev";

// The add-ons this build has (src/lib/addons.ts): src/addons.ts when it's
// there, else none (the desktop app on .kedo files). KEDO_FILES_ONLY=1 builds
// without them even when they're there. They may add build settings of their
// own (vite.addons.mjs).
const withAddons = !process.env.KEDO_FILES_ONLY && existsSync(path.resolve(import.meta.dirname, "src/addons.ts"));
const addonsConfig = pathToFileURL(path.resolve(import.meta.dirname, "vite.addons.mjs")).href;
const theirs = withAddons ? await import(addonsConfig) : null;
const addonDefines: Record<string, string> = theirs ? theirs.define(channel) : {};

export default defineConfig({
  plugins: [react(), tailwindcss(), ...(theirs?.plugins ?? [])],
  define: {
    __KEDO_VERSION__: JSON.stringify(version),
    __KEDO_CHANNEL__: JSON.stringify(channel),
    ...addonDefines,
  },
  resolve: {
    alias: {
      "@addons": path.resolve(import.meta.dirname, withAddons ? "src/addons.ts" : "src/addons.none.ts"),
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  // 1441: no framework's default (Vite's 5173, create-tauri-app's 1420/1421), so it never meets another app's.
  server: { port: 1441, strictPort: true, host: "127.0.0.1" },
  clearScreen: false,
});
