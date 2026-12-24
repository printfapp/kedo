// kedo operations: the one definition of what the CLI and the MCP server can
// do. Each has a zod input schema (→ MCP inputSchema and CLI validation), a
// description (→ MCP tool descriptions and `kedo help`), and returns readable text plus
// structured data. Both clients are thin wrappers over this list.
import { addTrackerSet, type KedoStore, type TaskPatch, TRACKER_SETS } from "@kedo/client";
import {
  addLocalDays,
  assigneesOf,
  buildCounts,
  buildPivot,
  checkEntry,
  daysOverlapping,
  diffPlan,
  type Entry,
  type EpochMin,
  findDay,
  formatAmounts,
  formatClock,
  formatDuration,
  formatLocal,
  formatRepeat,
  type GroupBy,
  type Id,
  isUnscheduled,
  linkCycle,
  localDate,
  type Measure,
  type Person,
  type Project,
  parseDuration,
  parseLocal,
  parsePlan,
  parseQuickAdd,
  parseRepeat,
  parseTrack,
  partition,
  pivotToMarkdown,
  planObject,
  projectToPlan,
  resolveAt,
  startOfLocalDay,
  startOfLocalMonth,
  startOfLocalWeek,
  stringifyPlan,
  sumEntries,
  type Task,
  type Tracker,
  tasksToCsv,
  tasksToIcs,
  templateFor,
  trackTimes,
} from "@kedo/core";
import { generateNKeysBetween } from "fractional-indexing";
import { z } from "zod";
import {
  applyDayEdit,
  deleteDay,
  hasChildren,
  inRoutine,
  type Loaded,
  sortAtEnd,
  storeIfComputed,
  sync,
  taskById,
  timesOf,
} from "./project";
import { findPerson, findProject, findTask, OpError, parseDayStart, taskLabel } from "./refs";

const MIXED = "a routine repeats and a one-time task doesn't, so they can't be linked. Link routines to routines.";
/** One end is a routine (or its part) and the other a one-time task. */
function mixedLink(tasks: readonly Task[], a: string, b: string): boolean {
  const { routines, parts } = partition(tasks);
  const daily = new Set(routines.flatMap((r) => [r.id, ...(parts.get(r.id) ?? []).map((t) => t.id)]));
  return daily.has(a) !== daily.has(b);
}

export interface Ctx {
  c: KedoStore;
  now: () => EpochMin;
  /** Time zone for days and times shown across projects (the machine's). */
  tz: string;
  /** Project used when an operation names none (`kedo use`). */
  defaultProject?: string | null;
}

export interface OpResult {
  text: string;
  data: unknown;
}

export interface Op<S extends z.ZodObject = z.ZodObject> {
  name: string;
  /** One line, for `kedo help` and MCP titles. */
  title: string;
  /** Full description for MCP clients (syntax, defaults, examples). */
  description: string;
  input: S;
  /** Deletes or overwrites data. */
  destructive?: boolean;
  readOnly?: boolean;
  run: (ctx: Ctx, input: z.infer<S>) => Promise<OpResult>;
}
const op = <S extends z.ZodObject>(o: Op<S>): Op<S> => o;

const PALETTE = ["#3B6FD8", "#C25E14", "#2E8A57", "#8B5CF6", "#D0342C", "#0E8C9A", "#B7791F", "#6B7280"];
const personColor = (n: number) => PALETTE[n % PALETTE.length] as string;

// ---------- shared pieces ----------

const projectArg = z
  .string()
  .optional()
  .describe("Project name or id. Default: the project chosen with `kedo use`, or the only project.");
const taskArg = z.string().describe('Task: WBS number ("1.2"), text id ("sweep"), or name ("Sweep floor").');

async function projectFor(ctx: Ctx, ref?: string): Promise<Project> {
  const projects = await ctx.c.listProjects();
  // A default project of another workspace (another of an account's) isn't one here.
  const d = ctx.defaultProject;
  const def = d && projects.some((p) => p.id === d || p.name === d) ? d : null;
  const r = ref ?? def ?? null;
  if (r) return findProject(projects, r);
  if (projects.length === 1) return projects[0] as Project;
  if (!projects.length)
    throw new OpError("not_found", "No projects yet. Make one with new-project (or in the app, or with import).");
  throw new OpError(
    "invalid",
    `Several projects: name one (${projects.map((p) => p.name).join(", ")}), or set a default with \`kedo use\`.`,
  );
}

async function loadFor(ctx: Ctx, ref?: string): Promise<Loaded> {
  const p = await projectFor(ctx, ref);
  return sync(ctx.c, p.id, ctx.now());
}

async function personFor(ctx: Ctx, people: Person[], name: string | null | undefined, create: boolean) {
  if (name == null || name === "") return null;
  const found = findPerson(people, name);
  if (found) return found;
  if (!create) throw new OpError("not_found", `No person “${name}”.`);
  const p = await ctx.c.createPerson(name, personColor(people.length));
  people.push(p);
  return p;
}

async function tagIdsFor(ctx: Ctx, l: Loaded, names: string[]): Promise<Id[]> {
  const ids: Id[] = [];
  for (const raw of names) {
    const name = raw.replace(/^#/, "").trim();
    if (!name) continue;
    let tag = l.tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (!tag) {
      tag = await ctx.c.createTag(name);
      l.tags.push(tag);
    }
    if (!ids.includes(tag.id)) ids.push(tag.id);
  }
  return ids;
}

/** "9:30", "sat 14:00", "2026-12-12 9:30", "14:00-15:00" in the project's zone. */
function parseStart(text: string, now: EpochMin, tz: string): { start: EpochMin; durationMin: number | null } {
  const full = parseLocal(text, tz);
  if (full != null) return { start: full, durationMin: null };
  const at = parseQuickAdd(`x !${text.trim()}`).at;
  if (!at)
    throw new OpError("invalid", `Can't read time “${text}”. Use 9:30, sat 14:00, 2026-12-12 9:30 or 9:00-9:40.`);
  return resolveAt(at, now, tz);
}

const clock = (t: EpochMin, tz: string) => formatClock(t, tz);
const dayTitle = (t: EpochMin, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(
    new Date(t * 60000),
  );
const dur = (m: number) => formatDuration(m);

/** A task as data: what both the CLI's JSON and MCP's structured output carry. */
function taskData(l: Loaded, t: Task) {
  const tt = timesOf(l, t);
  const tz = l.data.project.timezone;
  // Everyone on it (lead first), as "Me, Alex".
  const people = assigneesOf(t).flatMap((id) => l.people.find((p) => p.id === id)?.name ?? []);
  const who = people.length ? people.join(", ") : undefined;
  return {
    id: t.id,
    key: t.key,
    wbs: l.wbs.get(t.id) ?? "",
    name: t.name,
    kind: t.kind,
    scheduling: t.anytime ? "anytime" : isUnscheduled(t) ? "later" : t.mode,
    start: tt && !isUnscheduled(t) ? formatLocal(tt.start, tz) : null,
    end: tt && !isUnscheduled(t) ? formatLocal(tt.end, tz) : null,
    durationMin: t.durationMin,
    who: who ?? null,
    people,
    tags: t.tagIds.map((id) => l.tags.find((x) => x.id === id)?.name ?? "?"),
    done: t.doneAt != null,
    /** May or may not happen; "skipped" when it won't. */
    optional: t.skipped ? ("skipped" as const) : t.optional,
    repeat: t.repeat,
    checklist: t.checklist,
    parent: t.parentId ? (l.wbs.get(t.parentId) ?? null) : null,
  };
}

function taskLine(l: Loaded, t: Task): string {
  const d = taskData(l, t);
  const when =
    d.scheduling === "anytime"
      ? "anytime"
      : d.scheduling === "later"
        ? "no time yet"
        : `${d.start}–${d.end?.slice(11)}`;
  const bits = [
    `${d.wbs} ${d.name}`,
    when,
    t.kind === "milestone" ? "milestone" : dur(t.durationMin),
    d.people.map((x) => `@${x}`).join(" "),
    d.tags.map((x) => `#${x}`).join(" "),
    d.repeat && `↻ ${d.repeat}`,
    t.checklist.length && `☑ ${t.checklist.filter((c) => c.done).length}/${t.checklist.length}`,
    d.done && "✓ done",
    d.optional === "skipped" ? "skipped (optional)" : d.optional && "optional",
  ];
  return bits.filter(Boolean).join(" · ");
}

// ---------- operations ----------

export const projects = op({
  name: "projects",
  title: "List projects",
  description: "Lists the projects you can open, with their time zone and start. The default project is marked.",
  readOnly: true,
  input: z.object({}),
  async run(ctx) {
    const list = await ctx.c.listProjects();
    const def = ctx.defaultProject
      ? list.find((p) => p.id === ctx.defaultProject || p.name === ctx.defaultProject)
      : null;
    const data = list.map((p) => ({
      id: p.id,
      name: p.name,
      timezone: p.timezone,
      start: p.startAt == null ? null : formatLocal(p.startAt, p.timezone),
      default: p.id === def?.id,
    }));
    const text = data.length
      ? data
          .map((p) => `${p.default ? "* " : "  "}${p.name}  (${p.timezone}${p.start ? `, starts ${p.start}` : ""})`)
          .join("\n")
      : "No projects yet.";
    return { text, data };
  },
});

export const newProject = op({
  name: "new-project",
  title: "Make a project",
  description:
    "Makes a new project (a plan of its own: tasks, links, Gantt chart) in the workspace. It starts at the next whole hour, in your time zone unless one is given. Names must be new.",
  input: z.object({
    name: z.string().trim().min(1).describe("The project's name"),
    timezone: z.string().optional().describe("IANA time zone, e.g. Europe/London (default: this computer's)"),
  }),
  async run(ctx, input) {
    const list = await ctx.c.listProjects();
    if (list.some((p) => p.name.toLowerCase() === input.name.toLowerCase()))
      throw new OpError("invalid", `There's a project “${input.name}” already.`);
    const timezone = input.timezone ?? ctx.tz;
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      throw new OpError("invalid", `Unknown time zone “${timezone}”.`);
    }
    const p = await ctx.c.createProject({ name: input.name, timezone, startAt: Math.ceil((ctx.now() + 1) / 60) * 60 });
    return {
      text: `Made project “${p.name}” (${p.timezone}, starts ${formatLocal(p.startAt ?? 0, p.timezone)}).`,
      data: { id: p.id, name: p.name, timezone: p.timezone },
    };
  },
});

export const agenda = op({
  name: "agenda",
  title: "What's planned for a day (or a few)",
  description:
    "The plan for a day: scheduled tasks in time order (start–end, who, tags, done, timer running), plus tasks waiting for a time (Inbox) and anytime tasks. Covers all projects unless one is named. Use it before planning, to see what is already there.",
  readOnly: true,
  input: z.object({
    date: z
      .string()
      .optional()
      .describe("Day: today (default), tomorrow, yesterday, mon…sun, 12-24, 2026-12-24, 今天, 明天."),
    days: z.number().int().min(1).max(31).optional().describe("How many days from `date` (default 1)."),
    project: z.string().optional().describe("Only this project (name or id). Default: all projects."),
    who: z.string().optional().describe("Only this person's tasks (name, or “me”)."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const tz = ctx.tz;
    const from = parseDayStart(input.date, now, tz);
    const to = addLocalDays(from, input.days ?? 1, tz);
    const list = input.project ? [findProject(await ctx.c.listProjects(), input.project)] : await ctx.c.listProjects();
    const running = await ctx.c.listRunning();
    const items: (ReturnType<typeof taskData> & {
      project: string;
      startMin: number;
      endMin: number;
      running: boolean;
    })[] = [];
    const inbox: { project: string; name: string; durationMin: number }[] = [];
    const anytime: { project: string; name: string; today: number }[] = [];
    const overlaps: string[] = [];
    for (const p of list) {
      const l = await sync(ctx.c, p.id, now);
      const who = input.who ? findPerson(l.people, input.who) : null;
      if (input.who && !who) throw new OpError("not_found", `No person “${input.who}”.`);
      // Routines' days in range: their parts, or the day itself. Named <template>@<date>.
      for (const d of daysOverlapping(l.data.tasks, l.data.deps, from, to, l.data.project.timezone)) {
        const parents = new Set(d.tasks.map((t) => t.parentId).filter(Boolean));
        const parts = l.parts.parts.get(d.routine.id) ?? [];
        for (const t of d.tasks) {
          const tt = d.times.get(t.id);
          if (!tt || parents.has(t.id) || (who && !assigneesOf(t).includes(who.id))) continue;
          const template = templateFor(d, t.id, parts);
          items.push({
            ...taskData(l, t),
            wbs: `${template ? (l.wbs.get(template) ?? "?") : "?"}@${d.date}`,
            project: p.name,
            startMin: tt.start,
            endMin: tt.end,
            running: running.some((r) => r.log.taskId === t.id),
          });
        }
      }
      for (const t of l.ordered) {
        // A skipped (optional) task won't happen: not on the agenda.
        if (hasChildren(l, t.id) || t.repeat || inRoutine(l, t) || t.skipped) continue;
        if (who && !assigneesOf(t).includes(who.id)) continue;
        if (t.anytime) {
          const today = l.data.logs.filter((x) => x.taskId === t.id && x.startedAt >= startOfLocalDay(now, tz)).length;
          anytime.push({ project: p.name, name: t.name, today });
          continue;
        }
        if (isUnscheduled(t)) {
          if (t.doneAt == null) inbox.push({ project: p.name, name: t.name, durationMin: t.durationMin });
          continue;
        }
        const tt = l.result?.times.get(t.id);
        if (!tt || tt.start >= to || Math.max(tt.end, tt.start + 1) <= from) continue;
        items.push({
          ...taskData(l, t),
          project: p.name,
          startMin: tt.start,
          endMin: tt.end,
          running: running.some((r) => r.log.taskId === t.id),
        });
      }
      for (const o of l.result?.overlaps ?? []) {
        if (o.to <= from || o.from >= to) continue;
        const name = l.people.find((x) => x.id === o.personId)?.name ?? "?";
        overlaps.push(
          `${name}: ${taskLabel(l, o.a)} and ${taskLabel(l, o.b)}, ${clock(o.from, tz)}–${clock(o.to, tz)}`,
        );
      }
    }
    items.sort((a, b) => a.startMin - b.startMin);
    const many = list.length > 1;
    const lines: string[] = [];
    for (let d = from; d < to; d = addLocalDays(d, 1, tz)) {
      const next = addLocalDays(d, 1, tz);
      const day = items.filter((it) => it.startMin < next && Math.max(it.endMin, it.startMin + 1) > d);
      lines.push(`${dayTitle(d, tz)}${day.length ? "" : " — nothing planned"}`);
      for (const it of day) {
        const span =
          it.endMin > it.startMin
            ? `${clock(it.startMin, tz)}–${clock(it.endMin, tz)}`
            : `${clock(it.startMin, tz)}      `;
        lines.push(
          `  ${span}  ${it.name}${it.people.map((x) => ` @${x}`).join("")}${it.tags.map((x) => ` #${x}`).join("")}` +
            `${it.checklist.length ? ` ☑${it.checklist.filter((c) => c.done).length}/${it.checklist.length}` : ""}` +
            `${it.done ? "  ✓" : ""}${it.running ? "  ▶ running" : ""}  [${many ? `${it.project} ` : ""}${it.wbs}]`,
        );
      }
    }
    if (inbox.length)
      lines.push(
        `Waiting for a time: ${inbox.map((x) => `${x.name} (${dur(x.durationMin)}${many ? `, ${x.project}` : ""})`).join("; ")}`,
      );
    if (anytime.length)
      lines.push(`Anytime: ${anytime.map((x) => `${x.name}${x.today ? ` ×${x.today} today` : ""}`).join("; ")}`);
    if (overlaps.length) lines.push(`Overlaps: ${overlaps.join("; ")}`);
    lines.push(`(times in ${tz})`);
    return {
      text: lines.join("\n"),
      data: {
        from: formatLocal(from, tz),
        to: formatLocal(to, tz),
        timezone: tz,
        tasks: items.map(({ startMin: _s, endMin: _e, ...x }) => x),
        inbox,
        anytime,
        overlaps,
      },
    };
  },
});

export const tasks = op({
  name: "tasks",
  title: "List a project's tasks",
  description:
    "All tasks of a project as an outline: WBS number, name, start–end, duration, who, tags, repeat rule, checklist progress, done. A routine's subtasks are its parts (each day gets a copy); its days are listed by `agenda`.",
  readOnly: true,
  input: z.object({
    project: projectArg,
    filter: z.string().optional().describe("Only tasks whose name contains this text."),
  }),
  async run(ctx, input) {
    const l = await loadFor(ctx, input.project);
    const f = input.filter?.toLowerCase();
    const shown = l.ordered.filter((t) => !f || t.name.toLowerCase().includes(f));
    const depth = (t: Task) => (l.wbs.get(t.id) ?? "").split(".").length - 1;
    return {
      text: [
        `${l.data.project.name} (${l.data.project.timezone})`,
        ...shown.map((t) => `${"  ".repeat(depth(t))}${taskLine(l, t)}`),
        ...(l.cycle ? [`Links form a loop: ${l.cycle.map((id) => taskLabel(l, id)).join(", ")}`] : []),
      ].join("\n"),
      data: { project: l.data.project.name, tasks: shown.map((t) => taskData(l, t)) },
    };
  },
});

export const add = op({
  name: "add",
  title: "Add tasks with the quick-add syntax",
  description: [
    "Adds one task per line, written in kedo's quick-add syntax. Whatever isn't a token is the name (any language).",
    "Tokens: 30m / 1h30 / 2d duration · @alex who (created if new; default: me; @me @alex for both) · #tag · !9:30, !sat 14:00, !14:00-15:00 fixed start · !later no time yet (Inbox) · !anytime logged when it happens · !maybe optional (may not happen) · ~daily / ~weekdays / ~5d / ~mon,wed / ~每天 repeat (needs a fixed start) · >1.1 or >sweep after that task (>ss:1.1 start together, >1.1+10m with a gap) · ^1 under that task.",
    'A name with spaces needs quotes after > or ^ or @: >"Buy groceries", >ss:"Cook rice", ^"Dinner prep", @"Alex Wang".',
    'Example lines: "Buy groceries 40m @alex #errands !sat 10:30", "Cook rice 30m >"Buy groceries"", "Laundry 30m !9:00 ~5d".',
    "Without a fixed start a task is auto-scheduled after its links (or at the project start). Later lines can refer to earlier ones by name.",
  ].join("\n"),
  input: z.object({
    project: projectArg,
    lines: z.array(z.string()).min(1).describe("One task per line, quick-add syntax."),
    under: z.string().optional().describe("Parent task for all lines without their own ^parent."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    let l = await loadFor(ctx, input.project);
    const tz = l.data.project.timezone;
    const me = l.people.find((p) => p.isSelf) ?? null;
    const created: Task[] = [];
    for (const line of input.lines) {
      const d = parseQuickAdd(line);
      const errs = d.tokens.filter((t) => t.kind === "error").map((t) => t.message);
      if (errs.length) throw new OpError("invalid", `“${line}”: ${errs.join(" ")}`);
      if (!d.name) throw new OpError("invalid", `“${line}”: a name is required.`);
      const parentRef = d.parent ?? input.under;
      const parent = parentRef ? findTask(l, parentRef) : null;
      const preds = d.deps.map((x) => ({ ...x, task: findTask(l, x.ref) }));
      const who: { id: string }[] = [];
      for (const a of d.assignees) {
        const p = await personFor(ctx, l.people, a, true);
        if (p) who.push(p);
      }
      if (!d.assignees.length && me) who.push(me);
      const tagIds = await tagIdsFor(ctx, l, d.tags);
      let pinnedStart: EpochMin | null = null;
      let durationMin = d.durationMin ?? 0;
      if (d.at) {
        const r = resolveAt(d.at, now, tz);
        pinnedStart = r.start;
        if (r.durationMin != null && d.durationMin == null) durationMin = r.durationMin;
      }
      if (d.repeat && pinnedStart == null)
        throw new OpError("invalid", `“${line}”: a repeating task needs a fixed start, e.g. !7:30.`);
      const task = await ctx.c.createTask(l.data.project.id, {
        name: d.name,
        durationMin,
        assigneeIds: who.map((p) => p.id),
        tagIds,
        mode: pinnedStart != null || d.later || d.anytime ? "manual" : "auto",
        pinnedStart,
        anytime: d.anytime,
        optional: d.optional,
        repeat: d.repeat,
        parentId: parent?.id ?? null,
        sort: sortAtEnd(l, parent?.id ?? null),
      });
      for (const p of preds) {
        const dep = { id: "new", predId: p.task.id, succId: task.id, type: p.type, lagMin: p.lagMin };
        if (mixedLink([...l.data.tasks, task], dep.predId, dep.succId))
          throw new OpError("invalid", `“${line}”: ${MIXED}`);
        if (linkCycle([...l.data.tasks, task], l.data.deps, dep))
          throw new OpError("invalid", `“${line}”: the link from ${p.ref} would make a loop.`);
        await ctx.c.createDep(l.data.project.id, dep);
      }
      created.push(task);
      l = await sync(ctx.c, l.data.project.id, now);
    }
    const fresh = created.map((t) => l.byId.get(t.id) ?? t);
    return {
      text: `Added ${fresh.length} task(s) to ${l.data.project.name}:\n${fresh.map((t) => `  ${taskLine(l, t)}`).join("\n")}`,
      data: { project: l.data.project.name, tasks: fresh.map((t) => taskData(l, t)) },
    };
  },
});

export const update = op({
  name: "update",
  title: "Change a task",
  description:
    'Changes a task: name, duration ("45m"), start ("9:30", "sat 14:00", "auto" to let links place it, "later" for no time yet, "anytime"), who ("" for nobody), tags to add or remove, notes, repeat rule ("daily", "every 5d", "" to stop), parent ("root" for top level), done, optional ("yes", "no", or "skipped" if it isn\'t going to happen). Only the fields given change. A routine\'s day is named <routine>@<day> (e.g. wake@today); scope says which days change.',
  input: z.object({
    project: projectArg,
    task: taskArg,
    name: z.string().optional(),
    duration: z.string().optional().describe("e.g. 45m, 1h30."),
    start: z.string().optional().describe("9:30 · sat 14:00 · 2026-12-12 9:30 · 9:00-9:40 · auto · later · anytime."),
    who: z
      .string()
      .optional()
      .describe('Person name (created if new), "me", several as "Me, Alex" (they do it together), or "" for nobody.'),
    addTags: z.array(z.string()).optional(),
    removeTags: z.array(z.string()).optional(),
    notes: z.string().optional(),
    repeat: z.string().optional().describe('Repeat rule, or "" to stop repeating.'),
    parent: z.string().optional().describe('New parent task, or "root".'),
    done: z.boolean().optional(),
    optional: z
      .enum(["yes", "no", "skipped"])
      .optional()
      .describe(
        'May or may not happen: "yes", "no", or "skipped" when it won\'t (it then takes no time; its successors wait only for what it waited for).',
      ),
    scope: z
      .enum(["day", "following", "all"])
      .optional()
      .describe(
        "For a routine's day (<routine>@<day>): this day only (default), this and following days, or all days.",
      ),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    let l = await loadFor(ctx, input.project);
    const t = findTask(l, input.task, ctx.now());
    const tz = l.data.project.timezone;
    const patch: TaskPatch = {};
    if (input.name != null) patch.name = input.name.trim();
    if (input.duration != null) {
      const m = parseDuration(input.duration);
      if (m == null || m < 0) throw new OpError("invalid", `Can't read duration “${input.duration}”.`);
      patch.durationMin = m;
    }
    if (input.start != null) {
      const s = input.start.trim().toLowerCase();
      if (s === "auto") Object.assign(patch, { mode: "auto", pinnedStart: null, anytime: false });
      else if (s === "later") Object.assign(patch, { mode: "manual", pinnedStart: null, anytime: false });
      else if (s === "anytime")
        Object.assign(patch, { mode: "manual", pinnedStart: null, anytime: true, repeat: null });
      else {
        const r = parseStart(input.start, now, tz);
        Object.assign(patch, { mode: "manual", pinnedStart: r.start, anytime: false });
        if (r.durationMin != null && input.duration == null) patch.durationMin = r.durationMin;
      }
    }
    if (input.who != null) {
      const ids: string[] = [];
      for (const name of input.who
        .split(/[,，]/u)
        .map((x) => x.trim())
        .filter(Boolean)) {
        const p = await personFor(ctx, l.people, name, true);
        if (p && !ids.includes(p.id)) ids.push(p.id);
      }
      patch.assigneeIds = ids;
    }
    if (input.addTags || input.removeTags) {
      const add = await tagIdsFor(ctx, l, input.addTags ?? []);
      const remove = new Set(
        (input.removeTags ?? []).map(
          (n) => l.tags.find((x) => x.name.toLowerCase() === n.replace(/^#/, "").toLowerCase())?.id,
        ),
      );
      patch.tagIds = [...new Set([...t.tagIds, ...add])].filter((id) => !remove.has(id));
    }
    if (input.notes != null) patch.notes = input.notes;
    if (input.repeat != null) {
      if (!input.repeat.trim()) patch.repeat = null;
      else {
        const rule = parseRepeat(input.repeat);
        if (!rule)
          throw new OpError(
            "invalid",
            `Can't read repeat “${input.repeat}”. Use daily, weekdays, every 5d or mon,wed.`,
          );
        const pinned = patch.pinnedStart !== undefined ? patch.pinnedStart : t.pinnedStart;
        const mode = patch.mode ?? t.mode;
        if (mode !== "manual" || pinned == null)
          throw new OpError("invalid", "A repeating task needs a fixed start: give start too.");
        patch.repeat = formatRepeat(rule);
      }
    }
    if (input.parent != null) {
      const p = input.parent.trim().toLowerCase() === "root" ? null : findTask(l, input.parent);
      if (p && (p.id === t.id || l.wbs.get(p.id)?.startsWith(`${l.wbs.get(t.id)}.`)))
        throw new OpError("invalid", "A task can't go under itself or its own subtasks.");
      patch.parentId = p?.id ?? null;
      patch.sort = sortAtEnd(l, p?.id ?? null);
    }
    if (input.done != null) patch.doneAt = input.done ? (t.doneAt ?? now) : null;
    if (input.optional != null)
      Object.assign(patch, { optional: input.optional !== "no", skipped: input.optional === "skipped" });
    if (!Object.keys(patch).length) throw new OpError("invalid", "Nothing to change: give at least one field.");
    // Repeat off on a routine: it ends after today; its past days stay.
    if (patch.repeat === null && t.repeat) {
      delete patch.repeat;
      patch.repeatUntil = localDate(now, tz);
    }
    const shown = await applyDayEdit(ctx.c, l, t.id, patch, input.scope ?? "day", now);
    l = await sync(ctx.c, l.data.project.id, now);
    const fresh = taskById(l, shown) ?? t;
    return { text: `Updated: ${taskLine(l, fresh)}`, data: taskData(l, fresh) };
  },
});

export const done = op({
  name: "done",
  title: "Mark a task done (or not)",
  description: "Marks a task done now, or not done with undo: true.",
  input: z.object({ project: projectArg, task: taskArg, undo: z.boolean().optional() }),
  async run(ctx, input) {
    return update.run(ctx, { project: input.project, task: input.task, done: !input.undo });
  },
});

export const check = op({
  name: "check",
  title: "Tick a checklist item",
  description:
    "Ticks (or unticks) one item of a task's checklist, by its text or 1-based number. Ticking the last item marks the task done. For a routine's day, name it <routine>@<day> (e.g. wake@today, as `agenda` shows); the day is saved first.",
  input: z.object({
    project: projectArg,
    task: taskArg,
    item: z.string().describe("Item text (or a unique part of it) or its number, 1 = first."),
    done: z.boolean().optional().describe("false to untick. Default true."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const l = await loadFor(ctx, input.project);
    const t = findTask(l, input.task, ctx.now());
    if (!t.checklist.length) throw new OpError("invalid", `${taskLabel(l, t.id)} has no checklist.`);
    const n = Number(input.item);
    const i = Number.isInteger(n)
      ? n - 1
      : (() => {
          const hits = t.checklist
            .map((c, j) => [c, j] as const)
            .filter(([c]) => c.text.toLowerCase().includes(input.item.toLowerCase()));
          if (hits.length !== 1)
            throw new OpError(hits.length ? "ambiguous" : "not_found", `No single item matching “${input.item}”.`);
          return hits[0]?.[1] ?? -1;
        })();
    if (i < 0 || i >= t.checklist.length) throw new OpError("not_found", `No item ${input.item}.`);
    const checklist = t.checklist.map((c, j) => (j === i ? { ...c, done: input.done ?? true } : c));
    const all = checklist.every((c) => c.done);
    const wasAll = t.checklist.every((c) => c.done);
    const patch: TaskPatch = { checklist };
    if (!t.repeat && all !== wasAll) patch.doneAt = all ? now : null;
    const real = await storeIfComputed(ctx.c, l, t.id);
    await ctx.c.updateTask(real, patch);
    const fresh = await sync(ctx.c, l.data.project.id, now);
    const ft = taskById(fresh, real) ?? t;
    return {
      text: `${ft.name}: ${checklist.map((c) => `${c.done ? "☑" : "☐"} ${c.text}`).join("  ")}${ft.doneAt != null ? "  ✓ done" : ""}`,
      data: taskData(fresh, ft),
    };
  },
});

const depTypes = z.enum(["FS", "SS", "FF", "SF"]);

export const link = op({
  name: "link",
  title: "Make one task wait for another",
  description:
    "Links two tasks: by default the second starts when the first finishes (FS). Types: FS finish→start, SS start→start, FF finish→finish, SF start→finish; lag like 10m or -5m. Refused when it would make a loop.",
  input: z.object({
    project: projectArg,
    before: taskArg.describe("The task that comes first."),
    after: taskArg.describe("The task that waits."),
    type: depTypes.optional(),
    lag: z.string().optional().describe("e.g. 10m, -5m."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    let l = await loadFor(ctx, input.project);
    const a = findTask(l, input.before);
    const b = findTask(l, input.after);
    if (
      findDay(l.data.tasks, l.data.deps, a.id, l.data.project.timezone) ||
      findDay(l.data.tasks, l.data.deps, b.id, l.data.project.timezone)
    )
      throw new OpError("invalid", "Links between a routine's parts are set on the routine itself, not on one day.");
    let lagMin = 0;
    if (input.lag) {
      const neg = input.lag.trim().startsWith("-");
      const m = parseDuration(input.lag.replace(/^[+-]/, ""));
      if (m == null) throw new OpError("invalid", `Can't read lag “${input.lag}”.`);
      lagMin = neg ? -m : m;
    }
    const type = input.type ?? "FS";
    const existing = l.data.deps.find((d) => d.predId === a.id && d.succId === b.id);
    if (existing) await ctx.c.updateDep(existing.id, { type, lagMin });
    else {
      const dep = { id: "new", predId: a.id, succId: b.id, type, lagMin };
      if (mixedLink(l.data.tasks, a.id, b.id)) throw new OpError("invalid", MIXED);
      if (a.id === b.id || linkCycle(l.data.tasks, l.data.deps, dep))
        throw new OpError("invalid", "That link would make a loop (a task would wait for itself).");
      await ctx.c.createDep(l.data.project.id, dep);
    }
    l = await sync(ctx.c, l.data.project.id, now);
    const fb = l.byId.get(b.id) ?? b;
    return {
      text: `${taskLabel(l, a.id)} → ${taskLabel(l, b.id)} (${type}${lagMin ? ` ${lagMin > 0 ? "+" : "-"}${dur(Math.abs(lagMin))}` : ""}). Now: ${taskLine(l, fb)}`,
      data: { before: taskData(l, l.byId.get(a.id) ?? a), after: taskData(l, fb), type, lagMin },
    };
  },
});

export const unlink = op({
  name: "unlink",
  title: "Remove a link between two tasks",
  description: "Removes the link that makes `after` wait for `before`.",
  destructive: true,
  input: z.object({ project: projectArg, before: taskArg, after: taskArg }),
  async run(ctx, input) {
    const now = ctx.now();
    const l = await loadFor(ctx, input.project);
    const a = findTask(l, input.before);
    const b = findTask(l, input.after);
    const d = l.data.deps.find((x) => x.predId === a.id && x.succId === b.id);
    if (!d) throw new OpError("not_found", `${taskLabel(l, b.id)} doesn't wait for ${taskLabel(l, a.id)}.`);
    await ctx.c.deleteDep(d.id);
    await sync(ctx.c, l.data.project.id, now);
    return { text: `Removed the link ${taskLabel(l, a.id)} → ${taskLabel(l, b.id)}.`, data: { removed: d.id } };
  },
});

export const remove = op({
  name: "delete",
  title: "Delete a task",
  description:
    "Deletes a task together with its subtasks, links and logged time. A task with subtasks needs withSubtasks: true.",
  destructive: true,
  input: z.object({
    project: projectArg,
    task: taskArg,
    withSubtasks: z.boolean().optional().describe("Confirm deleting a task that has subtasks."),
    scope: z
      .enum(["day", "following", "all"])
      .optional()
      .describe(
        "For a routine's day (<routine>@<day>): skip this day (default), end the routine before it, or delete the routine.",
      ),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const l = await loadFor(ctx, input.project);
    const t = findTask(l, input.task, ctx.now());
    const day = findDay(l.data.tasks, l.data.deps, t.id, l.data.project.timezone);
    if (day) {
      const scope = input.scope ?? "day";
      await deleteDay(ctx.c, l, t.id, scope);
      await sync(ctx.c, l.data.project.id, now);
      const what = { day: `skipped ${day.day.date}`, following: `ended before ${day.day.date}`, all: "deleted" }[scope];
      return {
        text: `“${day.day.routine.name}”: ${what}.`,
        data: { routine: day.day.routine.id, date: day.day.date, scope },
      };
    }
    const kids = l.children.get(t.id)?.length ?? 0;
    if (kids && !input.withSubtasks)
      throw new OpError(
        "invalid",
        `${taskLabel(l, t.id)} has ${kids} subtask(s); pass withSubtasks to delete them too.`,
      );
    const label = taskLabel(l, t.id);
    await ctx.c.deleteTask(t.id);
    await sync(ctx.c, l.data.project.id, now);
    return { text: `Deleted ${label}${kids ? ` and its ${kids} subtask(s)` : ""}.`, data: { deleted: t.id } };
  },
});

/** A tracker by id (a time log's: the tracker it's logged as). */
async function trackerOf(ctx: Ctx, id: string | null | undefined): Promise<Tracker | undefined> {
  return id ? (await ctx.c.listTrackers()).find((t) => t.id === id) : undefined;
}

export const timerStart = op({
  name: "start",
  title: "Start a timer on a task",
  description:
    "Starts logging time on a task now. A person has one running timer: starting another stops the first. A task whose tracker records spans (Feed, Sleep) is logged as that tracker: the timer's entry is the tracker's entry too.",
  input: z.object({ project: projectArg, task: taskArg, who: z.string().optional().describe("Default: me.") }),
  async run(ctx, input) {
    const l = await loadFor(ctx, input.project);
    const t = findTask(l, input.task, ctx.now());
    const who = await personFor(ctx, l.people, input.who ?? "me", false);
    const log = await ctx.c.startTimer(await storeIfComputed(ctx.c, l, t.id), who?.id ?? null, ctx.now());
    const tracker = await trackerOf(ctx, log.trackerId);
    return {
      text: `▶ ${taskLabel(l, t.id)} — timer started at ${clock(ctx.now(), l.data.project.timezone)}${tracker ? `, logged as ${tracker.name}` : ""}.`,
      data: { task: t.id, tracker: tracker?.name ?? null },
    };
  },
});

export const timerStop = op({
  name: "stop",
  title: "Stop the running timer",
  description:
    "Stops a person's running timer (default: me) and says how long it ran. A timer logged as a tracker with a unit (Feed, ml) takes the amount.",
  input: z.object({
    who: z.string().optional().describe("Default: me."),
    amount: z
      .number()
      .optional()
      .describe("How much (in the tracker's unit), for a timer logged as a tracker with a unit."),
  }),
  async run(ctx, input) {
    const people = await ctx.c.listPeople();
    const who = findPerson(people, input.who ?? "me");
    const running = (await ctx.c.listRunning()).filter(
      (r) => !who || r.log.personId === who.id || (!r.log.personId && who.isSelf),
    );
    if (!running.length) throw new OpError("not_found", "No timer is running.");
    const now = ctx.now();
    const trackers = await ctx.c.listTrackers();
    const out: { task: string; minutes: number; amount: number | null; unit: string }[] = [];
    for (const r of running) {
      await ctx.c.updateLog(r.log.id, { endedAt: Math.max(now, r.log.startedAt) });
      const t = trackers.find((x) => x.id === r.log.trackerId);
      const amount = t?.unit && input.amount != null ? input.amount : null;
      if (amount != null) await ctx.c.updateEntry(r.log.id, { amount, unit: t?.unit ?? "" });
      out.push({ task: r.taskName, minutes: Math.max(0, now - r.log.startedAt), amount, unit: t?.unit ?? "" });
    }
    if (input.amount != null && !out.some((o) => o.amount != null))
      throw new OpError("invalid", "The timer isn't logged as a tracker with a unit, so it takes no amount.");
    return {
      text: out
        .map((o) => `■ ${o.task} — ${dur(o.minutes)}${o.amount != null ? `, ${o.amount} ${o.unit}` : ""}`)
        .join("\n"),
      data: out,
    };
  },
});

export const log = op({
  name: "log",
  title: "Log time spent on a task",
  description:
    'Records time already spent: "9:00-9:40", "9:00 40m", or just "25m" (ending now). Use it for anytime tasks when they happen ("10m"), or to fill in actual time afterwards.',
  input: z.object({
    project: projectArg,
    task: taskArg,
    time: z.string().describe('"9:00-9:40", "9:00 40m", "25m" (ending now); a day may lead: "yesterday 9:00-9:40".'),
    who: z.string().optional().describe("Default: me."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const l = await loadFor(ctx, input.project);
    const t = findTask(l, input.task, ctx.now());
    const tz = l.data.project.timezone;
    const who = await personFor(ctx, l.people, input.who ?? "me", false);
    const s = input.time.trim();
    let start: number;
    let end: number;
    const onlyDur = parseDuration(s);
    if (onlyDur != null && !/[:：]/.test(s)) {
      end = now;
      start = now - onlyDur;
    } else {
      const m = /^(.*?)(\d{1,2}[:：]\d{2})\s+(\S+)$/.exec(s);
      const lenAfter = m ? parseDuration(m[3] ?? "") : null;
      if (m && lenAfter != null) {
        start = parseStart(`${m[1] ?? ""}${m[2]}`.trim(), now, tz).start;
        end = start + lenAfter;
      } else {
        const r = parseStart(s, now, tz);
        if (r.durationMin == null)
          throw new OpError("invalid", `Give a range or a length: “9:00-9:40”, “9:00 40m” or “25m”.`);
        start = r.start;
        end = r.start + r.durationMin;
      }
    }
    if (end <= start) throw new OpError("invalid", "The time must be longer than zero.");
    const made = await ctx.c.createLog({
      taskId: await storeIfComputed(ctx.c, l, t.id),
      personId: who?.id ?? null,
      startedAt: start,
      endedAt: end,
    });
    const tracker = await trackerOf(ctx, made.trackerId);
    return {
      text: `Logged ${dur(end - start)} on ${taskLabel(l, t.id)} (${formatLocal(start, tz)}–${clock(end, tz)}${who ? `, ${who.name}` : ""})${tracker ? `, as ${tracker.name}` : ""}.`,
      data: { task: t.id, start: formatLocal(start, tz), end: formatLocal(end, tz), minutes: end - start },
    };
  },
});

// ---- entries and trackers ----

const entryLine = (e: Entry, t: Tracker | undefined, tz: string) => {
  const when = e.end == null ? clock(e.at, tz) : `${clock(e.at, tz)}–${clock(e.end, tz)}`;
  const parts = (t?.fields ?? []).flatMap((f) => (e.values[f.key] != null ? [String(e.values[f.key])] : []));
  if (e.amount != null) parts.push(formatAmounts({ [e.unit]: e.amount }));
  if (e.note) parts.push(e.note);
  return `${when} ${t ? `${t.icon} ${t.name}`.trim() : "Entry"}${parts.length ? ` · ${parts.join(" · ")}` : ""}`;
};

export const track = op({
  name: "track",
  title: "Track something that happened (Water, Feed, …)",
  description:
    'Logs an entry of a tracker, now or at a time. The line starts with the tracker, then its choices, an amount, a time or range, a length; the rest is a note. Examples: "poop soft", "feed bottle formula 120ml 14:20", "feed breast L 14:00-14:25", "feed breast R 15m". See `trackers` for the trackers and their choices.',
  input: z.object({
    line: z.string().describe('e.g. "poop soft", "feed formula 120ml 14:20", "feed breast L 14:00-14:25".'),
    who: z.string().optional().describe("Who it's about. Default: the tracker's person, else me."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const tz = ctx.tz;
    const [trackers, people] = await Promise.all([ctx.c.listTrackers(), ctx.c.listPeople()]);
    if (!trackers.length)
      throw new OpError(
        "invalid",
        `No trackers yet. Add a ready-made set first: add-trackers ${TRACKER_SETS.map((x) => x.id).join(" | ")}.`,
      );
    const r = parseTrack(input.line, trackers);
    if ("error" in r) throw new OpError("invalid", r.error);
    const times = trackTimes(r, now, tz);
    if ("error" in times) throw new OpError("invalid", times.error);
    const { at, end } = times;
    const problems = checkEntry(r.tracker, { end, values: r.values });
    if (problems.length) throw new OpError("invalid", problems.join(" "));
    const who = input.who
      ? await personFor(ctx, people, input.who, false)
      : (people.find((p) => p.id === r.tracker.personId) ?? people.find((p) => p.isSelf) ?? null);
    const e = await ctx.c.createEntry({
      trackerId: r.tracker.id,
      personId: who?.id ?? null,
      at,
      end,
      values: r.values,
      amount: r.tracker.unit ? r.amount : null,
      unit: r.tracker.unit,
      note: r.note,
    });
    return {
      text: `Logged ${entryLine(e, r.tracker, tz)}${who && !who.isSelf ? ` (${who.name})` : ""}.`,
      data: {
        id: e.id,
        tracker: r.tracker.name,
        at: formatLocal(e.at, tz),
        end: e.end == null ? null : formatLocal(e.end, tz),
        values: e.values,
        amount: e.amount,
        unit: e.unit || undefined,
        note: e.note || undefined,
        who: who?.name,
      },
    };
  },
});

export const entries = op({
  name: "entries",
  title: "Tracked entries of a day",
  description:
    "The entries of a day (default today), oldest first, with each tracker's count, amount and the time since its last one.",
  readOnly: true,
  input: z.object({
    day: z.string().optional().describe("today, yesterday, mon, 2026-12-12. Default: today."),
    tracker: z.string().optional().describe("Only this tracker."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const tz = ctx.tz;
    const from = parseDayStart(input.day, now, tz);
    const to = addLocalDays(from, 1, tz);
    const trackers = await ctx.c.listTrackers();
    const only = input.tracker
      ? trackers.find((t) => t.name.toLowerCase().startsWith(input.tracker?.toLowerCase() ?? ""))
      : undefined;
    if (input.tracker && !only) throw new OpError("not_found", `No tracker “${input.tracker}”.`);
    const list = (await ctx.c.listEntries({ from, to, trackerId: only?.id })).filter((e) => e.trackerId);
    const byId = new Map(trackers.map((t) => [t.id, t]));
    const lines = list.map((e) => entryLine(e, byId.get(e.trackerId ?? ""), tz));
    const summary = (only ? [only] : trackers).map((t) => {
      const mine = list.filter((e) => e.trackerId === t.id);
      const s = sumEntries(mine, now);
      const last = mine.at(-1);
      const ago = last && last.at <= now ? `, last ${dur(now - (last.end ?? last.at))} ago` : "";
      const amt = Object.keys(s.amounts).length ? `, ${formatAmounts(s.amounts)}` : "";
      return {
        tracker: t.name,
        count: s.count,
        amounts: s.amounts,
        text: `${t.icon} ${t.name}: ${s.count}${amt}${ago}`,
      };
    });
    return {
      text: [
        `${dayTitle(from, tz)}`,
        ...summary.map((s) => s.text),
        "",
        ...(lines.length ? lines : ["Nothing tracked."]),
      ].join("\n"),
      data: {
        day: localDate(from, tz),
        summary: summary.map(({ text: _t, ...rest }) => rest),
        entries: list.map((e) => ({
          id: e.id,
          tracker: byId.get(e.trackerId ?? "")?.name,
          at: formatLocal(e.at, tz),
          end: e.end == null ? null : formatLocal(e.end, tz),
          values: e.values,
          amount: e.amount,
          unit: e.unit || undefined,
          note: e.note || undefined,
        })),
      },
    };
  },
});

export const trackersList = op({
  name: "trackers",
  title: "The trackers and their choices",
  description: "Lists the trackers (Poop, Feed, …) with their choices and unit, to know what `track` accepts.",
  readOnly: true,
  input: z.object({}),
  async run(ctx) {
    const trackers = await ctx.c.listTrackers();
    const describeT = (t: Tracker) =>
      [
        `${t.icon} ${t.name} (${t.kind === "either" ? "a moment or a span" : `a ${t.kind}`}${t.unit ? `, amount in ${t.unit}` : ""})`,
        ...t.fields.map((f) => `  ${f.label}: ${f.type === "choice" ? (f.options ?? []).join(" · ") : f.type}`),
      ].join("\n");
    return {
      text: trackers.length
        ? trackers.map(describeT).join("\n")
        : `No trackers yet. Add a ready-made set: add-trackers ${TRACKER_SETS.map((x) => x.id).join(" | ")}.`,
      data: {
        trackers: trackers.map(({ id, name, icon, kind, unit, fields }) => ({ id, name, icon, kind, unit, fields })),
      },
    };
  },
});

export const addTrackers = op({
  name: "add-trackers",
  title: "Add a ready-made set of trackers",
  description: `Adds a ready-made set of trackers; those of the same name already there are kept. ${TRACKER_SETS.map(
    (x) => `${x.id}: ${x.trackers.map((t) => t.name).join(", ")}`,
  ).join("; ")}.`,
  input: z.object({
    set: z.enum(TRACKER_SETS.map((x) => x.id) as [string, ...string[]]).describe("Which set."),
  }),
  async run(ctx, input) {
    const made = await addTrackerSet(ctx.c, input.set as (typeof TRACKER_SETS)[number]["id"]);
    return {
      text: made.length
        ? `Added ${made.map((t) => `${t.icon} ${t.name}`).join(", ")}.`
        : "Nothing added: the workspace has them all.",
      data: { added: made.map(({ id, name }) => ({ id, name })) },
    };
  },
});

export const report = op({
  name: "report",
  title: "Time report by tag / person",
  description:
    "Planned and actual (logged) time over a range, grouped by tag, person or tag × person, as a table. Ranges: today, yesterday, week (this week, Monday first), last-week, month, last-month, a day (2026-12-12) or from..to (2026-12-01..2026-12-07). All projects unless one is named.",
  readOnly: true,
  input: z.object({
    range: z.string().optional().describe("Default: week."),
    by: z.enum(["tag", "person", "tagPerson"]).optional().describe("Default: tagPerson."),
    measure: z.enum(["planned", "actual", "both"]).optional().describe("Default: both."),
    project: z.string().optional().describe("Only this project. Default: all."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const tz = ctx.tz;
    const r = (input.range ?? "week").trim().toLowerCase();
    let from: number;
    let to: number;
    const span = /^(.+?)\.\.(.+)$/.exec(r);
    if (r === "today") [from, to] = [startOfLocalDay(now, tz), addLocalDays(now, 1, tz)];
    else if (r === "yesterday") [from, to] = [addLocalDays(now, -1, tz), startOfLocalDay(now, tz)];
    else if (r === "week" || r === "last-week") {
      from = startOfLocalWeek(now, tz);
      if (r === "last-week") from = addLocalDays(from, -7, tz);
      to = addLocalDays(from, 7, tz);
    } else if (r === "month" || r === "last-month") {
      const n = r === "month" ? 0 : -1;
      [from, to] = [startOfLocalMonth(now, tz, n), startOfLocalMonth(now, tz, n + 1)];
    } else if (span) {
      from = parseDayStart(span[1], now, tz);
      to = addLocalDays(parseDayStart(span[2], now, tz), 1, tz);
    } else {
      from = parseDayStart(r, now, tz);
      to = addLocalDays(from, 1, tz);
    }
    const list = input.project ? [findProject(await ctx.c.listProjects(), input.project)] : await ctx.c.listProjects();
    const all: Task[] = [];
    const logs: Loaded["data"]["logs"] = [];
    let people: Person[] = [];
    let tags: Loaded["tags"] = [];
    for (const p of list) {
      const l = await sync(ctx.c, p.id, now);
      people = l.people;
      tags = l.tags;
      for (const t of l.parts.plan) {
        if (hasChildren(l, t.id)) continue;
        const tt = l.result?.times.get(t.id);
        all.push({ ...t, start: tt?.start ?? t.start, end: tt?.end ?? t.end });
      }
      for (const d of daysOverlapping(l.data.tasks, l.data.deps, from, to, l.data.project.timezone)) {
        const parents = new Set(d.tasks.map((t) => t.parentId).filter(Boolean));
        for (const t of d.tasks)
          if (!parents.has(t.id))
            all.push({ ...t, start: d.times.get(t.id)?.start ?? null, end: d.times.get(t.id)?.end ?? null });
      }
      logs.push(...l.data.logs);
    }
    const groupBy = (input.by ?? "tagPerson") as GroupBy;
    const measure = (input.measure ?? "both") as Measure;
    const pivot = buildPivot(
      { tasks: all, logs, from, to, groupBy, now },
      {
        tags: [...tags].sort((a, b) => a.name.localeCompare(b.name)).map((t) => t.id),
        people: people.map((p) => p.id),
      },
    );
    const names = {
      tagName: (id: string | null) => (id ? `#${tags.find((t) => t.id === id)?.name ?? "?"}` : "(untagged)"),
      personName: (id: string | null) => (id ? (people.find((p) => p.id === id)?.name ?? "?") : "Nobody"),
    };
    const head = `${dayTitle(from, tz)} – ${dayTitle(addLocalDays(to, -1, tz), tz)}${input.project ? ` · ${list[0]?.name}` : " · all projects"}`;
    const table = pivot.rows.length
      ? pivotToMarkdown(pivot, { ...names, measure })
      : "Nothing planned or logged in this range.\n";
    // Counts and amounts: tracker entries aren't in a project, so all of them count.
    const taskIds = new Set(all.map((t) => t.id));
    const [entries, trackers] = await Promise.all([ctx.c.listEntries({ from, to }), ctx.c.listTrackers()]);
    const counts = buildCounts({
      tasks: all,
      entries: entries.filter((e) => (e.taskId ? taskIds.has(e.taskId) : !!e.trackerId)),
      from,
      to,
    });
    const countLine = [
      `Tasks: ${counts.planned} planned, ${counts.done} done`,
      // In the trackers' own order (Poop, Feed, …), as the app shows them.
      ...[...counts.trackers]
        .sort(
          (a, b) => trackers.findIndex((x) => x.id === a.trackerId) - trackers.findIndex((x) => x.id === b.trackerId),
        )
        .map((r) => {
          const t = trackers.find((x) => x.id === r.trackerId);
          const amt = Object.keys(r.amounts).length ? ` (${formatAmounts(r.amounts)})` : "";
          return `${t ? `${t.icon} ${t.name}` : "Other"}: ${r.count}${amt}`;
        }),
      ...counts.amounts.map((a) => `Planned amounts: ${a.actual} / ${a.planned}${a.unit ? ` ${a.unit}` : ""}`),
    ].join(" · ");
    return {
      text: `${head}\nPlanned ${dur(pivot.total.plannedMin)} · actual ${dur(pivot.total.actualMin)}${measure === "both" ? " (cells: planned / actual)" : ""}\n${countLine}\n\n${table}`,
      data: {
        from: formatLocal(from, tz),
        to: formatLocal(to, tz),
        total: pivot.total,
        counts: {
          ...counts,
          trackers: counts.trackers.map((r) => ({ ...r, tracker: trackers.find((x) => x.id === r.trackerId)?.name })),
        },
        rows: pivot.rows.map((row) => ({
          [groupBy === "person" ? "person" : "tag"]: groupBy === "person" ? names.personName(row) : names.tagName(row),
          total: pivot.rowTotal(row),
          ...(groupBy === "tagPerson"
            ? { byPerson: Object.fromEntries(pivot.cols.map((c) => [names.personName(c), pivot.cell(row, c) ?? null])) }
            : {}),
        })),
      },
    };
  },
});

export const exportPlan = op({
  name: "export",
  title: "Export a project as text",
  description:
    "The project as kedo YAML (default; edit and import it back), JSON (same schema), CSV (the task grid) or ICS (calendar events).",
  readOnly: true,
  input: z.object({ project: projectArg, format: z.enum(["yaml", "json", "csv", "ics"]).optional() }),
  async run(ctx, input) {
    const l = await loadFor(ctx, input.project);
    const fmt = input.format ?? "yaml";
    if (fmt === "yaml" || fmt === "json") {
      const { doc, newKeys } = projectToPlan({ ...l.data, people: l.people, tags: l.tags });
      // Ids handed out now are saved so a later import matches these tasks.
      if (newKeys.size) await ctx.c.setTaskKeys(newKeys);
      const text = fmt === "yaml" ? stringifyPlan(doc) : `${JSON.stringify(planObject(doc), null, 2)}\n`;
      return { text, data: { format: fmt, content: text } };
    }
    const flat = {
      tasks: l.ordered,
      deps: l.data.deps,
      times: l.result?.times ?? new Map(),
      wbs: l.wbs,
      people: l.people,
      tags: l.tags,
      timezone: l.data.project.timezone,
    };
    const text =
      fmt === "csv" ? tasksToCsv(flat) : tasksToIcs({ ...flat, projectName: l.data.project.name, now: ctx.now() });
    return { text, data: { format: fmt, content: text } };
  },
});

export const importPlan = op({
  name: "import",
  title: "Import kedo YAML / JSON",
  description:
    "Reads a plan in kedo's YAML (or JSON) format. Without apply it only previews what would change. Into an existing project tasks match by their id; tasks missing from the file are deleted unless keepMissing. With newProject a new project is made from the file.",
  destructive: true,
  input: z.object({
    text: z.string().describe("The YAML or JSON document."),
    project: z
      .string()
      .optional()
      .describe("Project to update (default: the default project). Ignored with newProject."),
    newProject: z.boolean().optional().describe("Create a new project from the file."),
    apply: z.boolean().optional().describe("Apply the changes. Default: preview only."),
    keepMissing: z.boolean().optional().describe("Keep tasks that are not in the file."),
  }),
  async run(ctx, input) {
    const now = ctx.now();
    const { doc, issues } = parsePlan(input.text);
    if (!doc)
      throw new OpError(
        "invalid",
        `The file has ${issues.length} problem(s):\n${issues.map((i) => `  ${i.path ? `${i.path}: ` : ""}${i.message}`).join("\n")}`,
      );
    const [people, tags] = await Promise.all([ctx.c.listPeople(), ctx.c.listTags()]);
    const sortKeys = (n: number) => generateNKeysBetween(null, null, n);
    let target: Loaded | null = null;
    if (!input.newProject) target = await loadFor(ctx, input.project);
    const diff = target
      ? diffPlan(doc, { ...target.data, people, tags }, sortKeys)
      : diffPlan(doc, { project: doc.project, tasks: [], deps: [], people, tags }, sortKeys);
    const removing = target && !input.keepMissing ? diff.remove : [];
    const links = diff.depsAdd.length + diff.depsUpdate.length + diff.depsRemove.length;
    const lines = [
      target ? `Changes to ${target.data.project.name}:` : `New project “${doc.project.name}”:`,
      `  ${diff.create.length} to add, ${target ? diff.update.length : 0} to change, ${removing.length} to delete, ${links} link change(s)`,
      ...(diff.newPeople.length ? [`  new people: ${diff.newPeople.join(", ")}`] : []),
      ...(diff.newTags.length ? [`  new tags: ${diff.newTags.map((t) => `#${t}`).join(" ")}`] : []),
      ...(target && diff.project.changes.length ? [`  project: ${diff.project.changes.join(", ")}`] : []),
      ...diff.create.map((t) => `  + ${t.name}`),
      ...(target ? diff.update.map((u) => `  ~ ${u.task.name} (${u.changes.join(", ")})`) : []),
      ...removing.map((r) => `  − ${r.name}`),
    ];
    if (!input.apply) {
      lines.push(
        diff.empty && target ? "Nothing to change." : "Preview only: run again with apply to make these changes.",
      );
      return { text: lines.join("\n"), data: { applied: false, diff } };
    }
    let pid = target?.data.project.id;
    if (!pid) pid = (await ctx.c.createProject(doc.project)).id;
    const r = await ctx.c.applyImport(pid, diff, { deleteMissing: !input.keepMissing, personColor });
    await sync(ctx.c, pid, now);
    return {
      text: `Imported into ${target ? target.data.project.name : `new project “${doc.project.name}”`}: ${r.created} added, ${r.updated} changed, ${r.deleted} deleted.`,
      data: { applied: true, projectId: pid, ...r },
    };
  },
});

/** Every operation, in the order `kedo help` lists them. */
export const OPS: Op[] = [
  agenda,
  tasks,
  add,
  update,
  done,
  check,
  link,
  unlink,
  remove,
  timerStart,
  timerStop,
  log,
  track,
  entries,
  trackersList,
  addTrackers,
  report,
  projects,
  newProject,
  exportPlan,
  importPlan,
] as unknown as Op[];
