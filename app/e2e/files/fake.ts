// A pretend desktop app for end-to-end tests that need no server: .kedo files
// in a fake file system, the Open / Save dialogs, the tab strip.
import type { FrameLocator, Page } from "@playwright/test";

/** Answers kedo's own question (lib/ask.ts): types `text` when it asks for some, then clicks `ok`. */
export async function answerAsk(page: Page | FrameLocator, ok: string, text?: string) {
  const d = page
    .locator("dialog[open]")
    .filter({ has: page.getByRole("button", { name: ok, exact: true }) })
    .last();
  if (text !== undefined) await d.getByRole("textbox").fill(text);
  await d.getByRole("button", { name: ok, exact: true }).click();
}

/**
 * Pretends to be the desktop app: `window.__KEDO_DESKTOP__`, and the
 * native commands answered here: .kedo files in a fake file system kept in
 * localStorage ("__fake.fs", so it outlives reloads), the Open / Save dialogs
 * (they answer "__fake.open" / "__fake.save"), writes that fail while
 * "__fake.fail" is set, Tauri's event bridge, and the kedo command (Settings ›
 * Command line).
 */
export async function asDesktop(page: Page) {
  await page.addInitScript(() => {
    // As Tauri does: in the window only (a tab's frame takes it from there), not enumerable.
    if (window.parent !== window) return;
    const w = window as unknown as Record<string, unknown>;
    const ls = window.localStorage;
    const fs = (): Record<string, string> => JSON.parse(ls.getItem("__fake.fs") ?? "{}");
    const save = (f: Record<string, string>) => ls.setItem("__fake.fs", JSON.stringify(f));
    // What the page last read or wrote, per file (as workspace.rs remembers it).
    const seen: Record<string, string> = {};
    w.__KEDO_DESKTOP__ = { files: true };
    let callbacks = 0;
    const internals = {
      transformCallback: (cb: unknown) => {
        const id = ++callbacks;
        w[`_cb${id}`] = cb;
        return id;
      },
      invoke: async (cmd: string, a: Record<string, unknown> = {}) => {
        switch (cmd) {
          case "read_workspace": {
            const text = fs()[a.path as string];
            if (text === undefined) throw "missing";
            seen[a.path as string] = text;
            return text;
          }
          case "workspace_changed": {
            const text = fs()[a.path as string];
            if (text === undefined || text === seen[a.path as string]) return null;
            seen[a.path as string] = text;
            return text;
          }
          case "write_workspace": {
            if (ls.getItem("__fake.fail")) throw "Can't save: the disk is full";
            const f = fs();
            const path = a.path as string;
            if (f[path] !== undefined && seen[path] !== undefined && f[path] !== seen[path]) {
              seen[path] = f[path];
              throw `conflict\n${f[path]}`;
            }
            f[path] = a.text as string;
            seen[path] = a.text as string;
            save(f);
            return null;
          }
          case "set_app_workspace":
            ls.setItem("__fake.appWorkspace", JSON.stringify(a.file ?? null));
            return null;
          case "workspaces_exist":
            return (a.paths as string[]).map((p) => p in fs());
          case "opened_files": {
            const o = JSON.parse(ls.getItem("__fake.opened") ?? "[]");
            ls.removeItem("__fake.opened");
            return o;
          }
          case "set_window_title":
            ls.setItem("__fake.title", a.title as string);
            return null;
          case "reveal_file":
            ls.setItem("__fake.revealed", a.path as string);
            return null;
          case "plugin:dialog|save":
            return ls.getItem("__fake.save");
          case "plugin:dialog|open":
            return ls.getItem("__fake.open");
          case "plugin:path|resolve_directory":
            return "/Users/me/Documents";
          case "plugin:path|join":
            return (a.paths as string[]).join("/");
          case "plugin:event|listen": {
            if (!w.__fakeListeners) w.__fakeListeners = {};
            (w.__fakeListeners as Record<string, unknown>)[a.event as string] = a.handler;
            return 1;
          }
          case "plugin:event|unlisten":
            return null;
          case "cli_status":
          case "install_cli":
          case "remove_cli": {
            const cli = { name: "kedo", path: "/usr/local/bin/kedo", bundled: true, onPath: true, other: false };
            if (cmd === "install_cli") w.cliInstalled = true;
            if (cmd === "remove_cli") w.cliInstalled = false;
            return { ...cli, installed: !!w.cliInstalled };
          }
        }
        throw new Error(`not in this test: ${cmd}`);
      },
    };
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: internals, enumerable: false });
  });
}

/** The desktop app's window shows tabs; the app is in the open tab's frame (routes/TabStrip.tsx). */
export const tab = (page: Page) => page.frameLocator("iframe[data-active]");

/** The system asks the running kedo to open a file (a double-click; asDesktop). */
export const systemOpens = (page: Page, path: string) =>
  page.evaluate((p) => {
    const w = window as unknown as Record<string, unknown>;
    const id = (w.__fakeListeners as Record<string, number>)["kedo://open-file"];
    (w[`_cb${id}`] as (e: unknown) => void)({ event: "kedo://open-file", id: 1, payload: p });
  }, path);

/** The fake desktop's files (asDesktop). */
export const fakeFiles = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("__fake.fs") ?? "{}") as Record<string, string>);

/** What the fake Save / Open dialog answers next (asDesktop). */
export const nextDialog = (page: Page, kind: "save" | "open", path: string) =>
  page.evaluate(([k, p]) => localStorage.setItem(`__fake.${k}`, p), [kind, path] as const);
