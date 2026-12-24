// The words the workspace schema (./collections.ts) is written in, and what is
// worked out from it, once, for both stores:
//
// - toRecord / fromRecord: an object as a server stores it (a record), and back;
// - applyPatch: a change, with exactly a server's rules (empty is null, no
//   amount clears its unit …), by going through the record form;
// - blank: a new object with every default;
// - referencesTo: who points at a collection, and whether a delete takes them
//   along (cascade) or only clears the reference.
//
// The .kedo file store uses all of these; a server's client uses the first three.
import type { EpochMin } from "../types";

/** The collections of a workspace (the names a .kedo file and a server both use). */
export type CollectionName = "projects" | "people" | "tags" | "tasks" | "dependencies" | "entries" | "trackers";

export type FieldKind =
  /** Text. `nullable`: empty is null. `default`: what empty reads as otherwise. */
  | { kind: "text"; nullable?: boolean; default?: string; required?: boolean; editor?: boolean }
  /** One of `values`; empty reads as `default`. */
  | { kind: "select"; values: readonly string[]; default: string; required?: boolean }
  | { kind: "number"; int?: boolean; default?: number }
  | { kind: "bool" }
  /** A moment (EpochMin) or null. */
  | { kind: "date"; required?: boolean }
  /** Any JSON; `default` is an empty array or object. */
  | { kind: "json"; default: readonly unknown[] | Record<string, never> }
  /**
   * An id (or `many`: ids) of a record in `to`. `cascade`: deleting that record
   * deletes this one; otherwise the reference is cleared. "users" exists only on a server.
   */
  | { kind: "relation"; to: CollectionName | "users"; many?: boolean; required?: boolean; cascade?: boolean }
  /** A number or null, stored as 0 when none; 0 with a unit in `unit` (that field) is a real 0. */
  | { kind: "amount"; unit: string }
  /**
   * Whole minutes or null (none). A server stores minutes + 1, so the 0 every
   * existing record has reads as none, and 0 minutes ("at the start") is 1.
   */
  | { kind: "minutes" };

/** A field: its kind, and its name on a server when that differs (snake_case). */
export type Field = FieldKind & { cloud?: string };

/** One Field for every key of `T` but its id. */
export type Fields<T> = { [K in Exclude<keyof T, "id">]-?: Field };

export interface Unique<T> {
  fields: readonly (Exclude<keyof T, "id"> & string)[];
  /** Only when this field isn't empty. */
  unlessEmpty?: Exclude<keyof T, "id"> & string;
  /** Per workspace on a server, where an account has several (its index also has `workspace`). */
  perWorkspace?: boolean;
}

export interface CollectionDef<T = Record<string, unknown>> {
  name: CollectionName;
  /**
   * A server keeps an `owner` (the account) and a `workspace` (one of the
   * account's) on each record; the others belong to a project.
   */
  owned: boolean;
  fields: Fields<T>;
  unique: readonly Unique<T>[];
}

/** Checks a collection against its type: a Field for each key, the same key names in `unique`. */
export const collection = <T extends { id: string }>(def: CollectionDef<T>): CollectionDef<T> => def;

type Rec = Record<string, unknown>;
const entries = (c: CollectionDef<unknown>) => Object.entries(c.fields as Record<string, Field>);
export const cloudName = (key: string, f: Field) => f.cloud ?? key;

const toMin = (iso: unknown): EpochMin | null =>
  typeof iso === "string" && iso !== "" ? Math.floor(Date.parse(iso) / 60000) : null;
const toIso = (min: unknown): string => (typeof min === "number" ? new Date(min * 60000).toISOString() : "");

/** A field's value when nothing is stored. */
export function emptyValue(f: Field): unknown {
  switch (f.kind) {
    case "text":
      return f.nullable ? null : (f.default ?? "");
    case "select":
      return f.default;
    case "number":
      return f.default ?? 0;
    case "bool":
      return false;
    case "json":
      return Array.isArray(f.default) ? [] : {};
    case "relation":
      return f.many ? [] : null;
    case "date":
    case "amount":
    case "minutes":
      return null;
  }
}

/** A server's record as the object the app uses. */
export function fromRecord<T>(c: CollectionDef<T>, r: Rec): T {
  const out: Rec = { id: r.id };
  for (const [key, f] of entries(c as CollectionDef<unknown>)) {
    const v = r[cloudName(key, f)];
    switch (f.kind) {
      case "text":
      case "select":
        out[key] = typeof v === "string" && v !== "" ? v : emptyValue(f);
        break;
      case "number":
        out[key] = typeof v === "number" ? v : emptyValue(f);
        break;
      case "bool":
        out[key] = !!v;
        break;
      case "date":
        out[key] = toMin(v);
        break;
      case "json":
        out[key] = Array.isArray(f.default)
          ? Array.isArray(v)
            ? v
            : []
          : v && typeof v === "object" && !Array.isArray(v)
            ? v
            : {};
        break;
      case "relation":
        out[key] = f.many ? (Array.isArray(v) ? v : []) : typeof v === "string" && v !== "" ? v : null;
        break;
      case "minutes":
        out[key] = typeof v === "number" && v >= 1 ? Math.round(v) - 1 : null;
        break;
      case "amount": {
        const unitField = (c.fields as Record<string, Field>)[f.unit];
        const unit = unitField ? r[cloudName(f.unit, unitField)] : "";
        out[key] = typeof v === "number" && (v !== 0 || !!unit) ? v : null;
        break;
      }
    }
  }
  return out as T;
}

/**
 * The fields a change sets, as a server stores them. Only keys present (and
 * not undefined) are written; null empties a field; no amount empties its unit.
 */
export function toRecord<T>(c: CollectionDef<T>, patch: NoInfer<Partial<T>>): Rec {
  const p = patch as Rec;
  const r: Rec = {};
  const fields = c.fields as Record<string, Field>;
  for (const [key, f] of entries(c as CollectionDef<unknown>)) {
    if (!(key in p) || p[key] === undefined) continue;
    const v = p[key];
    const name = cloudName(key, f);
    switch (f.kind) {
      case "text":
      case "select":
        r[name] = v ?? "";
        break;
      case "number":
        r[name] = v ?? 0;
        break;
      case "bool":
        r[name] = !!v;
        break;
      case "date":
        r[name] = toIso(v);
        break;
      case "json":
        r[name] = v ?? emptyValue(f);
        break;
      case "relation":
        r[name] = f.many ? [...new Set((v as string[] | null) ?? [])] : (v ?? "");
        break;
      case "amount":
        r[name] = v ?? 0;
        break;
      case "minutes":
        r[name] = v == null ? 0 : Math.max(0, Math.round(v as number)) + 1;
        break;
    }
  }
  // No amount: its unit goes too (whatever the patch said about the unit).
  for (const [key, f] of entries(c as CollectionDef<unknown>))
    if (f.kind === "amount" && key in p && p[key] === null) {
      const unitField = fields[f.unit];
      if (unitField) r[cloudName(f.unit, unitField)] = "";
    }
  return r;
}

/** `current` changed by `patch`, as a server would store and read it back. */
export function applyPatch<T extends { id: string }>(
  c: CollectionDef<T>,
  current: NoInfer<T>,
  patch: NoInfer<Partial<T>>,
): T {
  return fromRecord(c, { ...toRecord(c, current), ...toRecord(c, patch), id: current.id });
}

/** A new object: every field at its default, then `values` (as a patch would set them). */
export function blank<T extends { id: string }>(c: CollectionDef<T>, id: string, values: NoInfer<Partial<T>> = {}): T {
  return fromRecord(c, { ...toRecord(c, values), id });
}

/** Who points at collection `to`: [collection, field key, the field]. */
export function referencesTo(
  all: readonly CollectionDef<unknown>[],
  to: CollectionName,
): { from: CollectionDef<unknown>; key: string; field: Extract<Field, { kind: "relation" }> }[] {
  return all.flatMap((from) =>
    entries(from).flatMap(([key, f]) => (f.kind === "relation" && f.to === to ? [{ from, key, field: f }] : [])),
  );
}
