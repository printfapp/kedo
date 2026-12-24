#!/usr/bin/env node
// The `kedo` command shipped inside the desktop app: the CLI
// bundled for the app's channel (rolldown, KEDO_CLI_CHANNEL) and compiled with
// Bun into one executable that needs no Node, put where Tauri's externalBin
// expects it: app/src-tauri/binaries/kedo-cli-<target triple>[.exe].
//
// Run by tauri dev / build (tauri.conf.json before*Command).
// Target: TAURI_ENV_TARGET_TRIPLE (set by tauri), or --target=…, or the host.
// Channel: KEDO_BUILD_CHANNEL (as app/src-tauri/build.rs; default dev).
// Bun: $BUN, else `bun` on PATH, else ~/.bun/bin/bun. Building for another
// platform downloads that platform's Bun once (Bun caches it).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(cli, "..", "..");
const win = process.platform === "win32";

const argTarget = process.argv.find((a) => a.startsWith("--target="))?.slice(9);
const host = () => /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))?.[1];
const target = process.env.TAURI_ENV_TARGET_TRIPLE || argTarget || host();
// "baseline": also CPUs without AVX2 (older Intel Macs and PCs).
const BUN = {
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-apple-darwin": "bun-darwin-x64-baseline",
  "x86_64-pc-windows-msvc": "bun-windows-x64-baseline",
  "x86_64-unknown-linux-gnu": "bun-linux-x64-baseline",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
}[target];
if (!BUN) throw new Error(`sidecar: no Bun build for target ${target}`);
const channel = process.env.KEDO_BUILD_CHANNEL || "dev";

const bun = (() => {
  if (process.env.BUN) return process.env.BUN;
  try {
    execFileSync("bun", ["--version"], { stdio: "ignore", shell: win });
    return "bun";
  } catch {}
  const home = join(homedir(), ".bun", "bin", win ? "bun.exe" : "bun");
  if (existsSync(home)) return home;
  throw new Error("sidecar: the kedo command is compiled with Bun; install it from https://bun.sh");
})();

// 1. The bundle for this channel (dist/kedo-<channel>.mjs).
execFileSync("pnpm", ["exec", "rolldown", "-c", "rolldown.config.ts"], {
  cwd: cli,
  stdio: "inherit",
  shell: win,
  env: { ...process.env, KEDO_CLI_CHANNEL: channel },
});

// 2. One executable.
const exe = target.includes("windows") ? ".exe" : "";
const out = join(root, "app", "src-tauri", "binaries", `kedo-cli-${target}${exe}`);
mkdirSync(dirname(out), { recursive: true });
// On Windows, Bun fails to unpack a downloaded runtime ("Failed to extract
// executable"), so it builds for itself there: the running Bun is the runtime.
const self = win && target === host();
// Building for another platform downloads its Bun once; on a slow network that
// can break off (KEDO_SIDECAR_RETRIES, set by the release workflow's local runners).
const tries = Number(process.env.KEDO_SIDECAR_RETRIES) || 1;
for (let i = 1; ; i++) {
  try {
    execFileSync(
      bun,
      [
        "build",
        join(cli, "dist", `kedo-${channel}.mjs`),
        "--compile",
        ...(self ? [] : [`--target=${BUN}`]),
        "--outfile",
        out,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    break;
  } catch (e) {
    if (i >= tries) throw e;
    console.log(`sidecar: bun build failed (attempt ${i}), trying again`);
  }
}
// 3. Linux ships it gzipped, as a plain resource (tauri.linux.conf.json):
// the AppImage step runs ldd on every program in the bundle, and ldd fails on
// a Bun-compiled one. Install unpacks it (it's copied on Linux anyway).
if (target.includes("linux")) {
  const gz = join(dirname(out), "kedo-cli.gz");
  writeFileSync(gz, gzipSync(readFileSync(out)));
  console.log(`sidecar: ${gz}`);
}
console.log(`sidecar: ${out} (${channel})`);
