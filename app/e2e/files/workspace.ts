// A new .kedo workspace in the pretend desktop app, for tests that need no
// server: made from the start screen, with one project open. `store()` reads
// the file as the kedo command would (a FileStore), and writes back to it: the
// app sees those changes within a couple of seconds, as it sees the kedo
// command's.
import { FileStore, parseWorkspace, WorkspaceConflict } from "@kedo/client";
import { expect, type FrameLocator, type Page } from "@playwright/test";
import { asDesktop, fakeFiles, nextDialog, tab } from "./fake";

export interface FileWorkspace {
  /** The app, in the open tab's frame. */
  app: FrameLocator;
  path: string;
  projectId: string;
  /** The file as a store (as the kedo command has it): it reads what the app saved, and what it changes is written to the file. */
  store: () => Promise<FileStore>;
}

export async function newFileWorkspace(page: Page, name = "Family"): Promise<FileWorkspace> {
  const path = `/Users/me/Documents/${name}.kedo`;
  await asDesktop(page);
  await page.goto("/");
  await nextDialog(page, "save", path);
  const app = tab(page);
  await app.getByRole("button", { name: /^New workspace…/ }).click();
  // It opens on its first project, named after the file.
  await expect(app.getByText("No tasks yet")).toBeVisible();
  const projectId = await expect
    .poll(async () => {
      const text = (await fakeFiles(page))[path];
      return text ? (JSON.parse(text).projects?.[0]?.id ?? "") : "";
    })
    .not.toBe("")
    .then(async () => JSON.parse((await fakeFiles(page))[path] ?? "{}").projects[0].id as string);
  // One store for the test: it reads the file again whenever the app has changed it.
  let made: FileStore | null = null;
  const store = async () => {
    if (made) return made;
    const read = async () => {
      const text = (await fakeFiles(page))[path];
      if (text === undefined) throw new Error(`No file at ${path}`);
      return text;
    };
    let seen = await read();
    made = new FileStore(
      parseWorkspace(seen),
      {
        // Changed by the app since: the store takes its text, does its change again, writes again.
        write: async (t) => {
          const now = await read();
          if (now !== seen) {
            seen = now;
            throw new WorkspaceConflict(now);
          }
          seen = t;
          await page.evaluate(
            ([p, x]) => {
              const f = JSON.parse(localStorage.getItem("__fake.fs") ?? "{}");
              f[p] = x;
              localStorage.setItem("__fake.fs", JSON.stringify(f));
            },
            [path, t] as const,
          );
        },
        changed: async () => {
          const now = await read();
          if (now === seen) return null;
          seen = now;
          return now;
        },
      },
      { checkOnRead: true },
    );
    return made;
  };
  return { app, path, projectId, store };
}
