// What every new workspace starts with: a "Me" person, and no trackers. The
// ready-made sets of trackers are offered where trackers are shown
// while there are none (and on the Trackers page), and added with one tap:
// `addTrackerSet`.
import type { Tracker, TrackerField } from "@kedo/core";
import type { KedoStore } from "./index";

export const ME = { name: "Me", color: "#3B6FD8" };

export interface ReadyTracker {
  name: string;
  icon: string;
  kind: "moment" | "span" | "either";
  unit?: string;
  fields: TrackerField[];
}

export interface TrackerSet {
  id: "health" | "habits" | "baby";
  name: string;
  trackers: ReadyTracker[];
}

const choice = (key: string, label: string, options: string[]): TrackerField => ({
  key,
  label,
  type: "choice",
  options,
});

export const TRACKER_SETS: TrackerSet[] = [
  {
    id: "health",
    name: "Health",
    trackers: [
      { name: "Water", icon: "💧", kind: "moment", unit: "ml", fields: [] },
      { name: "Medicine", icon: "💊", kind: "moment", fields: [{ key: "what", label: "What", type: "text" }] },
      { name: "Weight", icon: "⚖️", kind: "moment", unit: "kg", fields: [] },
      {
        name: "Mood",
        icon: "🙂",
        kind: "moment",
        fields: [choice("mood", "Mood", ["great", "good", "okay", "low", "bad"])],
      },
    ],
  },
  {
    id: "habits",
    name: "Habits",
    trackers: [
      {
        name: "Exercise",
        icon: "🏃",
        kind: "span",
        fields: [choice("kind", "Kind", ["walk", "run", "gym", "yoga", "other"])],
      },
      { name: "Reading", icon: "📖", kind: "span", fields: [] },
    ],
  },
  {
    id: "baby",
    name: "Baby",
    trackers: [
      {
        name: "Poop",
        icon: "💩",
        kind: "moment",
        fields: [
          choice("consistency", "Consistency", ["watery", "soft", "normal", "hard"]),
          choice("colour", "Colour", ["yellow", "green", "brown", "other"]),
        ],
      },
      {
        name: "Feed",
        icon: "🍼",
        kind: "either",
        unit: "ml",
        fields: [
          choice("kind", "Kind", ["breast L", "breast R", "bottle (formula)", "bottle (breast milk)", "solids"]),
        ],
      },
      { name: "Sleep", icon: "😴", kind: "span", fields: [] },
      { name: "Diaper", icon: "🧷", kind: "moment", fields: [choice("kind", "Kind", ["wet", "dirty", "both"])] },
    ],
  },
];

const key = (name: string) => name.trim().toLowerCase();

/** The set's trackers the workspace doesn't have yet (by name: names are unique). */
export function missingFrom(set: TrackerSet, have: readonly Pick<Tracker, "name">[]): ReadyTracker[] {
  const names = new Set(have.map((t) => key(t.name)));
  return set.trackers.filter((t) => !names.has(key(t.name)));
}

/** Adds a ready-made set's trackers, after the ones there; those of the same name already there are kept as they are. */
export async function addTrackerSet(
  store: Pick<KedoStore, "listTrackers" | "createTracker">,
  id: TrackerSet["id"],
): Promise<Tracker[]> {
  const set = TRACKER_SETS.find((s) => s.id === id);
  if (!set) throw new Error(`No set of trackers “${id}”.`);
  const have = await store.listTrackers();
  let sort = Math.max(0, ...have.map((t) => t.sort));
  const made: Tracker[] = [];
  for (const t of missingFrom(set, have))
    made.push(await store.createTracker({ ...structuredClone(t), unit: t.unit ?? "", sort: ++sort }));
  return made;
}
