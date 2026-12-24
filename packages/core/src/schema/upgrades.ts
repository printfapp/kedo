// .kedo file versions. Every change to the schema
// (./collections.ts) gives files a new version, even a new field with a
// default: a kedo that doesn't know a field would drop it when it saves, so an
// older kedo must refuse a newer file. schema.test.ts fails until the version,
// its fingerprint below and (where old data needs it) an upgrade step are added.
import { ALL } from "./collections";
import type { CollectionDef } from "./define";

/** The version this kedo writes. */
export const FILE_VERSION = 3;

/**
 * The schema's fingerprint at each version (schemaFingerprint()). The newest
 * must match the schema as it is now; older ones stay as they were.
 */
export const FINGERPRINTS: Readonly<Record<number, string>> = {
  1: "d47a250a27d6f52e",
  // Since 2026-12-16 server-only words (CLOUD_ONLY) are left out; version 2
  // files are the same (it was "b528d43f9a019599" with them).
  2: "d9ae6fdf737b05e9",
  // 3: reminders (tasks' remindMin, trackers' remindAfterMin); older files read as none.
  3: "fc0f299ab02fbab2",
};

type RawDoc = Record<string, unknown> & { version: number };

/**
 * Steps from each older version to the next: `UPGRADES[1]` turns a version 1
 * file into version 2. Fields added with a default need no step (an older
 * file's missing fields read as their defaults); renames, moves and new
 * meanings do.
 */
export const UPGRADES: Readonly<Record<number, (doc: RawDoc) => RawDoc>> = {
  // 2: a running timer says so (entries.running); before, it was an entry on a
  // task with no tracker, no end and no amount.
  1: (d) => ({
    ...d,
    entries: ((d.entries as Record<string, unknown>[] | undefined) ?? []).map((e) => ({
      ...e,
      running: !!e.taskId && !e.trackerId && e.end == null && e.amount == null,
    })),
  }),
};

/** An older file's data, brought up to FILE_VERSION. */
export function upgrade(doc: RawDoc): RawDoc {
  let d = doc;
  while (d.version < FILE_VERSION) {
    const step = UPGRADES[d.version];
    d = { ...(step ? step(d) : d), version: d.version + 1 };
  }
  return d;
}

/** What only a server has: no .kedo file changes with it. */
const CLOUD_ONLY = new Set(["perWorkspace"]);

/** A short hash of what the schema says (fields, kinds, relations, unique rules). */
export function schemaFingerprint(all: readonly CollectionDef<unknown>[] = ALL): string {
  const canon = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(canon)
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.keys(x)
              .filter((k) => !CLOUD_ONLY.has(k))
              .sort()
              .map((k) => [k, canon((x as Record<string, unknown>)[k])]),
          )
        : x;
  const text = JSON.stringify(canon(all));
  // FNV-1a, 64-bit as two 32-bit halves: stable, no crypto needed.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
