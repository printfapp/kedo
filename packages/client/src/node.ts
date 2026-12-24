// .kedo files from Node (the kedo command and its MCP server, tests): open or
// create one, and write it the way every kedo does ("Two writers, one
// file"; the desktop app's src-tauri/src/workspace.rs does the same):
//
// 1. Take the lock: ".<name>.lock" beside the file, made only if it isn't there
//    (one left behind for 10 s by a writer that died is taken away).
// 2. Check that the file is the one last read or written here (by its hash):
//    if someone else changed it, give up the lock and say so (WorkspaceConflict,
//    with the file's text; FileStore runs its changes again on it).
// 3. Write a temporary file beside it, flush it to disk, and rename it over the
//    file (one step: a crash or a full disk never leaves half a file). The first
//    write of a session first keeps the file as it was in "<name>.bak".
import { createHash } from "node:crypto";
import { copyFile, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { KedoError } from "./errors";
import { FileStore, newWorkspace, type Persist, parseWorkspace, WorkspaceConflict } from "./file";

const hash = (text: string) => createHash("sha1").update(text).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** The lock beside a file: ".<name>.lock". */
export const lockPath = (path: string) => join(dirname(path), `.${basename(path)}.lock`);
/** A lock older than this was left by a writer that died. */
const STALE_MS = 10_000;

async function withLock<T>(path: string, f: () => Promise<T>): Promise<T> {
  const lock = lockPath(path);
  const until = Date.now() + 5_000;
  for (;;) {
    try {
      const h = await open(lock, "wx");
      await h.writeFile(`${process.pid}\n`);
      await h.close();
      break;
    } catch (e) {
      if (code(e) !== "EEXIST") throw e;
      const age = await stat(lock).then(
        (s) => Date.now() - s.mtimeMs,
        () => 0,
      );
      if (age > STALE_MS) await rm(lock, { force: true });
      else if (Date.now() > until) throw new KedoError(409, `${basename(path)} is busy (being saved by another kedo).`);
      else await sleep(25);
    }
  }
  try {
    return await f();
  } finally {
    await rm(lock, { force: true });
  }
}

const readOrNull = (path: string) =>
  readFile(path, "utf8").catch((e) => {
    if (code(e) === "ENOENT") return null;
    throw e;
  });

/** Writes `path` as above; `read` is the file's text as it was opened. */
export function filePersist(path: string, read: string): Persist {
  let base = hash(read);
  let backedUp = false;
  return {
    write: (text) =>
      withLock(path, async () => {
        const now = await readOrNull(path);
        if (now !== null && hash(now) !== base) {
          base = hash(now);
          throw new WorkspaceConflict(now);
        }
        const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
        try {
          const h = await open(tmp, "w");
          await h.writeFile(text);
          await h.sync();
          await h.close();
          if (!backedUp && now !== null) await copyFile(path, `${path}.bak`);
          backedUp = true;
          await rename(tmp, path);
        } catch (e) {
          await rm(tmp, { force: true });
          throw e;
        }
        base = hash(text);
      }),
    async changed() {
      const now = await readOrNull(path);
      if (now === null || hash(now) === base) return null;
      base = hash(now);
      return now;
    },
  };
}

/**
 * Opens a .kedo file; it must exist and be a kedo workspace. `checkOnRead`:
 * look for changes made elsewhere before every read (a long-running MCP server).
 */
export async function openFile(path: string, opts: { checkOnRead?: boolean } = {}): Promise<FileStore> {
  const text = await readOrNull(path);
  if (text === null) throw new KedoError(404, `No file at ${path}.`);
  return new FileStore(parseWorkspace(text), filePersist(path, text), opts);
}

/** Makes a new .kedo file ("Me" and the ready-made trackers); refuses to replace one. */
export async function createFile(path: string): Promise<FileStore> {
  await mkdir(dirname(path), { recursive: true });
  const store = new FileStore(newWorkspace());
  const text = store.toText();
  try {
    await writeFile(path, text, { flag: "wx" });
  } catch (e) {
    if (code(e) === "EEXIST") throw new KedoError(400, `There's a file at ${path} already.`);
    throw e;
  }
  return new FileStore(parseWorkspace(text), filePersist(path, text));
}
