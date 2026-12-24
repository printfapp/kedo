// Bundles the CLI (with @kedo/core, client, ops, its add-ons, zod, yaml) into
// one self-contained Node script: dist/kedo.mjs.
//
// KEDO_CLI_CHANNEL (production / test / dev) builds the command shipped inside
// the desktop app instead (scripts/sidecar.mjs): dist/kedo-<channel>.mjs, with
// that channel's name and config folder (src/build.ts).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "rolldown";

const channel = process.env.KEDO_CLI_CHANNEL ?? "";
const app = new URL("../../app/src-tauri/tauri.conf.json", import.meta.url);
const version: string = JSON.parse(readFileSync(app, "utf8")).version;

// The add-ons this build has (src/addon.ts): src/addons.ts when it's there,
// else none (`kedo` on .kedo files). KEDO_FILES_ONLY=1 builds without them.
// fileURLToPath, not .pathname: on Windows that is "/D:/…", which can't be opened.
const addons = fileURLToPath(
  new URL(
    !process.env.KEDO_FILES_ONLY && existsSync(new URL("src/addons.ts", import.meta.url))
      ? "src/addons.ts"
      : "src/addons.none.ts",
    import.meta.url,
  ),
);

export default defineConfig({
  input: "src/main.ts",
  platform: "node",
  // A plugin, not resolve.alias: tsconfig's paths would win over an alias.
  plugins: [{ name: "kedo-addons", resolveId: (id) => (id === "@addons" ? addons : null) }],
  transform: {
    define: {
      __KEDO_CLI_CHANNEL__: JSON.stringify(channel),
      __KEDO_CLI_VERSION__: JSON.stringify(version),
    },
  },
  output: {
    file: channel ? `dist/kedo-${channel}.mjs` : "dist/kedo.mjs",
    format: "esm",
    banner: "#!/usr/bin/env node",
  },
});
