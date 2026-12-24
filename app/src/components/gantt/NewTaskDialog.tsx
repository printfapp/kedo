import {
  type AtSpec,
  type DepType,
  durationToken,
  formatLocal,
  formatQuickAdd,
  formatRepeat,
  linkCycle,
  type Person,
  parseDuration,
  parseQuickAdd,
  parseRepeat,
  type QuickDraft,
  resolveAt,
  type Tag,
} from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { promptBox } from "@/lib/ask";
import { kedo, qk } from "@/lib/kedo";
import { useMovable } from "@/lib/movable";
import { personColor, sortAfter, sortAtEnd } from "@/lib/ops";
import type { Scheduled, useTaskMutations } from "@/lib/project";
import { toast, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";

interface Props {
  s: Scheduled;
  people: Person[];
  tags: Tag[];
  m: ReturnType<typeof useTaskMutations>;
}

interface FormState {
  name: string;
  dur: string;
  start: "auto" | "fixed" | "later" | "anytime";
  when: string;
  /** Repeat rule text (fixed start only), e.g. "daily", "every 5d", "每天". */
  repeat: string;
  /** Person names, the lead first; empty = nobody. */
  assignees: string[];
  tags: string; // space/comma separated
  parent: string; // task id
  after: { id: string; type: DepType }[];
  /** May or may not happen. */
  optional: boolean;
}

const empty = (me: string): FormState => ({
  name: "",
  dur: "",
  start: "auto",
  when: "",
  repeat: "",
  assignees: me ? [me] : [],
  tags: "",
  parent: "",
  after: [],
  optional: false,
});

export function NewTaskDialog({ s, people, tags, m }: Props) {
  const open = useUi((u) => u.newTaskOpen);
  const mode = useUi((u) => u.newTaskMode);
  const more = useUi((u) => u.newTaskMore);
  const selectedId = useUi((u) => u.selectedId);
  const ref = useRef<HTMLDialogElement>(null);
  const move = useMovable(ref, "new-task");
  const qc = useQueryClient();
  const me = people.find((p) => p.isSelf)?.name ?? "";
  // Who a new task gets unless told otherwise: the person last picked in the form
  // (nobody included), Me the first time.
  const lastIds = useUi((u) => u.newTaskWho);
  const lastWho = useMemo(
    () =>
      lastIds === null
        ? me
          ? [me]
          : []
        : lastIds.split(",").flatMap((id) => people.find((p) => p.id === id)?.name ?? []),
    [lastIds, me, people],
  );
  const [form, setForm] = useState<FormState>(empty(me));
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tz = s.data.project.timezone;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      // A new task goes next to the selected one, under the same parent.
      const parent = selectedId ? (s.byId.get(selectedId)?.parentId ?? "") : "";
      // The Calendar opens the dialog with a start (and person) picked on the grid.
      const preset = useUi.getState().newTaskPreset;
      // Otherwise the person the last new task got (nobody included); Me the first time.
      const picked = preset?.assigneeId ? people.find((p) => p.id === preset.assigneeId)?.name : undefined;
      const when = preset?.at != null ? formatLocal(preset.at, tz) : "";
      // The form starts with the last duration chosen.
      const dur = durationToken(useUi.getState().newTaskDur);
      setForm({
        ...empty(me),
        dur,
        parent,
        assignees: picked ? [picked] : lastWho,
        ...(when ? { start: "fixed", when } : {}),
      });
      setText(
        [
          picked && lastWho.join() !== picked ? `@${picked.includes(" ") ? `"${picked}"` : picked}` : "",
          when ? `!${when}` : "",
        ]
          .filter(Boolean)
          .map((t) => `${t} `)
          .join(""),
      );
      setError(null);
      d.showModal();
      focusMain(d);
    } else if (!open && d.open) d.close();
  }, [open, me, lastWho, selectedId, s.byId, people, tz]);

  const wbsToId = useMemo(() => new Map([...s.wbs].map(([id, n]) => [n, id])), [s.wbs]);
  const resolveTask = (ref: string): string | null => {
    const r = ref.trim();
    if (wbsToId.has(r)) return wbsToId.get(r) ?? null;
    const byKey = s.data.tasks.find((t) => t.key === r);
    if (byKey) return byKey.id;
    const byName = s.data.tasks.filter((t) => t.name.toLowerCase() === r.toLowerCase());
    return byName.length === 1 ? (byName[0]?.id ?? null) : null;
  };

  // ---- conversions ----
  const formAt = (f: FormState): AtSpec | null =>
    f.start === "fixed" && f.when.trim() ? parseQuickAdd(`x !${f.when.trim()}`).at : null;
  const formToDraft = (f: FormState): Omit<QuickDraft, "tokens"> => ({
    name: f.name.trim(),
    durationMin: f.dur.trim() ? parseDuration(f.dur.trim()) : null,
    assignee: f.assignees[0] ?? null,
    assignees: f.assignees,
    tags: f.tags
      .split(/[\s,，]+/u)
      .map((t) => t.replace(/^#/, ""))
      .filter(Boolean),
    deps: f.after.map((a) => ({ ref: s.wbs.get(a.id) ?? a.id, type: a.type, lagMin: 0 })),
    parent: f.parent ? (s.wbs.get(f.parent) ?? null) : null,
    at: formAt(f),
    later: f.start === "later",
    anytime: f.start === "anytime",
    repeat: f.start === "fixed" && f.repeat.trim() ? formRepeat(f.repeat) : null,
    optional: f.optional,
  });
  const draftToForm = (d: QuickDraft): FormState => ({
    name: d.name,
    dur: d.durationMin != null ? `${d.durationMin}m` : "",
    start: d.later ? "later" : d.anytime ? "anytime" : d.at != null ? "fixed" : "auto",
    when: d.at
      ? formatQuickAdd({
          ...d,
          name: "",
          durationMin: null,
          assignee: null,
          assignees: [],
          tags: [],
          deps: [],
          parent: null,
          repeat: null,
          optional: false,
        }).replace(/^.*?!/, "")
      : "",
    repeat: d.repeat ?? "",
    optional: d.optional,
    assignees: d.assignees.length ? d.assignees : lastWho,
    tags: d.tags.join(" "),
    parent: d.parent ? (resolveTask(d.parent) ?? "") : "",
    after: d.deps.flatMap((x) => {
      const id = resolveTask(x.ref);
      return id ? [{ id, type: x.type }] : [];
    }),
  });

  const setMode = (next: "form" | "text") => {
    if (next === mode) return;
    if (next === "text") setText(formatQuickAdd(formToDraft(form)).trim());
    else setForm(draftToForm(parseQuickAdd(text)));
    useUi.getState().set({ newTaskMode: next });
    focusMain(ref.current);
  };

  const parsed = useMemo(() => parseQuickAdd(text), [text]);
  const asText = formatQuickAdd(formToDraft(form));

  // ---- submit ----
  async function submit(keepOpen: boolean) {
    setError(null);
    const draft =
      mode === "text"
        ? parsed.assignees.length
          ? parsed
          : { ...parsed, assignee: lastWho[0] ?? null, assignees: lastWho }
        : formToDraft(form);
    const problems: string[] = [];
    if (!draft.name) problems.push("A name is required.");
    if (mode === "form" && form.dur.trim() && draft.durationMin == null)
      problems.push(`Can't read duration “${form.dur}”.`);
    if (mode === "form" && form.start === "fixed" && form.when.trim() && !draft.at)
      problems.push(`Can't read start “${form.when}”.`);
    if (mode === "form" && form.start === "fixed" && form.repeat.trim() && !parseRepeat(form.repeat))
      problems.push(`Can't read repeat “${form.repeat}”. Use daily, weekdays, every 5d or mon,wed.`);
    if (draft.repeat && !draft.at) problems.push("A repeating task needs a fixed start, e.g. !7:30.");
    if (mode === "text") for (const t of parsed.tokens) if (t.kind === "error" && t.message) problems.push(t.message);
    // Without ^parent, text mode puts the task next to the selected one (same parent), like the form's default.
    const sel = selectedId ? s.byId.get(selectedId) : undefined;
    const parentId = draft.parent ? resolveTask(draft.parent) : mode === "text" ? (sel?.parentId ?? null) : null;
    if (draft.parent && !parentId) problems.push(`No task “${draft.parent}” to put it under.`);
    const preds = draft.deps.map((d) => ({ ...d, id: resolveTask(d.ref) }));
    for (const p of preds) if (!p.id) problems.push(`No task “${p.ref}” to depend on.`);
    if (problems.length) return setError(problems.join(" "));

    setBusy(true);
    try {
      // People and tags are created on the fly.
      const assigneeIds: string[] = [];
      for (const [i, name] of draft.assignees.entries()) {
        const found = people.find((p) => p.name.toLowerCase() === name.toLowerCase());
        const id = found?.id ?? (await kedo.createPerson(name, personColor(people.length + i))).id;
        if (!found) await qc.invalidateQueries({ queryKey: qk.people });
        if (!assigneeIds.includes(id)) assigneeIds.push(id);
      }
      if (mode === "form") useUi.getState().set({ newTaskWho: assigneeIds.join(",") });
      if (draft.durationMin != null && draft.durationMin > 0) useUi.getState().set({ newTaskDur: draft.durationMin });
      const tagIds: string[] = [];
      for (const name of draft.tags) {
        const found = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
        tagIds.push(found?.id ?? (await kedo.createTag(name)).id);
        if (!found) await qc.invalidateQueries({ queryKey: qk.tags });
      }
      let pinnedStart: number | null = null;
      let durationMin = draft.durationMin ?? 0;
      if (draft.at) {
        const r = resolveAt(draft.at, Math.floor(Date.now() / 60000), tz);
        pinnedStart = r.start;
        if (r.durationMin != null && draft.durationMin == null) durationMin = r.durationMin;
      }
      const tasks = s.data.tasks;
      // Right after the selected task when they share a parent; else last under the parent.
      const place =
        sel && (sel.parentId ?? null) === parentId
          ? sortAfter(tasks, sel.id)
          : { parentId, sort: sortAtEnd(tasks, parentId) };

      const task = await m.create.mutateAsync({
        name: draft.name,
        durationMin,
        assigneeIds,
        tagIds,
        mode: pinnedStart != null || draft.later || draft.anytime ? "manual" : "auto",
        pinnedStart,
        anytime: draft.anytime,
        optional: draft.optional,
        repeat: draft.repeat,
        ...place,
      });
      for (const p of preds) {
        const dep = { id: "new", predId: p.id as string, succId: task.id, type: p.type, lagMin: p.lagMin };
        if (linkCycle([...tasks, task], s.data.deps, dep)) toast(`Skipped link from ${p.ref}: it would make a loop.`);
        else await m.createDep.mutateAsync(dep);
      }
      useUi.getState().select(task.id);
      if (keepOpen) {
        // Keep the person for the next one.
        setForm({
          ...empty(me),
          dur: draft.durationMin != null ? durationToken(draft.durationMin) : form.dur,
          parent: form.parent,
          assignees: draft.assignees,
        });
        setText("");
        focusMain(ref.current);
      } else useUi.getState().set({ newTaskOpen: false, newTaskPreset: null });
    } catch (e) {
      setError((e as Error).message || "Could not add the task.");
    } finally {
      setBusy(false);
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    // With "Create more" on, Enter keeps the dialog open too.
    void submit(more);
  };

  return (
    <dialog
      ref={ref}
      aria-label="New task"
      // The browser sends close a moment after closing: by then N may have opened it again.
      onClose={(e) => {
        if (!e.currentTarget.open) useUi.getState().set({ newTaskOpen: false, newTaskPreset: null });
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        // Esc closes it through the app's state, at once (not the browser's close, whose
        // close event comes a moment later).
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          useUi.getState().set({ newTaskOpen: false, newTaskPreset: null });
          return;
        }
        // Shift+Enter adds and keeps the dialog open for the next task; Enter adds and closes.
        const el = e.target as HTMLElement;
        if (e.key === "Enter" && e.shiftKey && !e.nativeEvent.isComposing && !el.closest("textarea, button")) {
          e.preventDefault();
          if (!busy) void submit(true);
        }
      }}
      className="m-auto w-[560px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      <form onSubmit={onSubmit} className="flex flex-col">
        <div {...move} className="flex cursor-move items-center gap-3 border-b border-line px-4 py-3 select-none">
          <b className="text-[15px]">New task</b>
          <div className="ml-auto flex gap-0.5 rounded-md bg-chip p-0.5">
            {(["form", "text"] as const).map((x) => (
              <button
                key={x}
                type="button"
                aria-pressed={x === mode}
                onClick={() => setMode(x)}
                className={cn(
                  "rounded px-3 py-1",
                  x === mode ? "bg-panel font-semibold shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted",
                )}
              >
                {x === "form" ? "Form" : "Text"}
              </button>
            ))}
          </div>
        </div>

        {mode === "form" ? (
          <div className="grid grid-cols-2 gap-x-3.5 gap-y-3 p-4">
            <F label="Name" wide>
              <input
                data-main-input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className={inputCls}
              />
            </F>
            <F label="Duration">
              <input
                placeholder="20m, 1h30, 2d"
                value={form.dur}
                onChange={(e) => setForm({ ...form, dur: e.target.value })}
                className={inputCls}
              />
            </F>
            <F group label="Start">
              <div className="flex gap-1.5">
                <div className="flex gap-0.5 rounded-md bg-chip p-0.5">
                  {(["auto", "fixed", "later", "anytime"] as const).map((x) => (
                    <button
                      key={x}
                      type="button"
                      aria-pressed={form.start === x}
                      title={
                        x === "later"
                          ? "No start yet: the task waits in the Inbox (Calendar)"
                          : x === "anytime"
                            ? "Never planned: log it when it happens (Calendar › Anytime)"
                            : undefined
                      }
                      onClick={() => setForm({ ...form, start: x })}
                      className={cn("rounded px-2 py-1", form.start === x ? "bg-panel font-semibold" : "text-muted")}
                    >
                      {{ auto: "Auto", fixed: "Fixed", later: "Later", anytime: "Anytime" }[x]}
                    </button>
                  ))}
                </div>
                {form.start === "fixed" && (
                  <input
                    aria-label="Fixed start"
                    placeholder="sat 9:30"
                    value={form.when}
                    onChange={(e) => setForm({ ...form, when: e.target.value })}
                    className={cn(inputCls, "min-w-0 flex-1")}
                  />
                )}
              </div>
            </F>
            <label
              className="col-span-2 flex items-center gap-1.5 text-muted"
              title="May or may not happen. The plan counts it until you mark it Skipped (details panel)."
            >
              <input
                type="checkbox"
                checked={form.optional}
                onChange={(e) => setForm({ ...form, optional: e.target.checked })}
              />
              Optional (may not happen)
            </label>
            {form.start === "fixed" && (
              <F label="Repeat">
                <input
                  placeholder="daily, every 5d, mon,wed, 每天"
                  value={form.repeat}
                  onChange={(e) => setForm({ ...form, repeat: e.target.value })}
                  className={inputCls}
                />
              </F>
            )}
            <F group label="Assignee">
              {/* Several people do it together; the first is the lead. */}
              <div className="flex min-h-8 flex-wrap items-center gap-1">
                {form.assignees.map((n) => (
                  <span key={n} className="flex items-center gap-1 rounded-full bg-chip px-2 py-0.5">
                    {n}
                    {!people.some((p) => p.name === n) && <span className="text-[10px] text-muted">new</span>}
                    <button
                      type="button"
                      aria-label={`Remove ${n}`}
                      className="text-muted hover:text-ink"
                      onClick={() => setForm({ ...form, assignees: form.assignees.filter((x) => x !== n) })}
                    >
                      ✕
                    </button>
                  </span>
                ))}
                {!form.assignees.length && <span className="px-1 text-muted">nobody</span>}
                <select
                  aria-label="Add a person"
                  value=""
                  onChange={async (e) => {
                    let name = e.target.value;
                    if (name === "+new") name = (await promptBox("New person's name", "", { ok: "Add" })) ?? "";
                    if (name && !form.assignees.includes(name))
                      setForm({ ...form, assignees: [...form.assignees, name] });
                  }}
                  className="h-7 rounded-md border border-field bg-panel px-1 text-muted"
                >
                  <option value="">+ person</option>
                  {people
                    .filter((p) => !form.assignees.includes(p.name))
                    .map((p) => (
                      <option key={p.id} value={p.name}>
                        {p.name}
                      </option>
                    ))}
                  <option value="+new">+ New person…</option>
                </select>
              </div>
            </F>
            <F label="Tags">
              <input
                list="kedo-tag-names"
                placeholder="chores reading"
                value={form.tags}
                onChange={(e) => setForm({ ...form, tags: e.target.value })}
                className={inputCls}
              />
              <datalist id="kedo-tag-names">
                {tags.map((t) => (
                  <option key={t.id} value={t.name} />
                ))}
              </datalist>
            </F>
            <F label="Parent">
              <select
                value={form.parent}
                onChange={(e) => setForm({ ...form, parent: e.target.value })}
                className={inputCls}
              >
                <option value="">— top level —</option>
                {s.ordered.map((r) => (
                  <option key={r.task.id} value={r.task.id}>
                    {r.wbs} {r.task.name}
                  </option>
                ))}
              </select>
            </F>
            <F group label="Depends on">
              <div className="flex flex-wrap items-center gap-1.5">
                {form.after.map((a) => (
                  <span key={a.id} className="flex items-center gap-1 rounded-full bg-chip px-2 py-0.5">
                    {s.wbs.get(a.id)} · {a.type}
                    <button
                      type="button"
                      aria-label="Remove"
                      onClick={() => setForm({ ...form, after: form.after.filter((x) => x.id !== a.id) })}
                    >
                      ✕
                    </button>
                  </span>
                ))}
                <select
                  aria-label="Add predecessor"
                  value=""
                  onChange={(e) =>
                    e.target.value && setForm({ ...form, after: [...form.after, { id: e.target.value, type: "FS" }] })
                  }
                  className={cn(inputCls, "min-w-0 flex-1 text-muted")}
                >
                  <option value="">add…</option>
                  {s.ordered
                    .filter((r) => !form.after.some((a) => a.id === r.task.id))
                    .map((r) => (
                      <option key={r.task.id} value={r.task.id}>
                        {r.wbs} {r.task.name}
                      </option>
                    ))}
                </select>
              </div>
            </F>
            <div className="col-span-2 flex items-center gap-2.5 rounded-lg bg-ground px-3 py-2 text-xs">
              <span className="text-muted">As text</span>
              <code className="truncate">{asText}</code>
              <span className="ml-auto shrink-0 text-muted">learn the shortcut →</span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col">
            <input
              data-main-input
              aria-label="Task as text"
              placeholder="Mop floor 20m @me #chores >1.1 ^1"
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="border-b border-line px-4 py-3.5 text-lg font-medium outline-none"
            />
            <div className="flex min-h-12 flex-wrap gap-2 border-b border-line bg-ground px-4 py-3">
              {parsed.tokens.length === 0 && <span className="text-muted">Type a task; the parts appear here.</span>}
              {chips(parsed).map((c) => (
                <span
                  key={c.key}
                  className={cn(
                    "rounded-md border px-2 py-0.5",
                    c.error ? "border-warn-fg/40 bg-warn-bg text-warn-fg" : "border-line bg-panel",
                  )}
                  title={c.error}
                >
                  <span className="text-muted">{c.label}</span> <b>{c.value}</b>
                </span>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 px-4 py-3 text-xs">
              {CHEATS.map(([code, what]) => (
                <div key={code} className="flex justify-between gap-2">
                  <code>{code}</code>
                  <span className="text-muted">{what}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="mx-4 mb-2 rounded-md bg-warn-bg px-3 py-2 text-warn-fg">
            {error}
          </div>
        )}
        <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          <label
            className="mr-auto flex items-center gap-1.5 text-muted"
            title="Enter adds the task and keeps this open"
          >
            <input
              type="checkbox"
              checked={more}
              onChange={(e) => useUi.getState().set({ newTaskMore: e.target.checked })}
            />
            Create more
          </label>
          <Button onClick={() => useUi.getState().set({ newTaskOpen: false, newTaskPreset: null })}>Cancel</Button>
          <Button
            disabled={busy}
            aria-label="Add & next"
            onClick={() => void submit(true)}
            title="Add, and start the next task (Shift+Enter)"
          >
            Add &amp; next <kbd className="text-[11px] font-normal text-muted">⇧↵</kbd>
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy}
            aria-label="Add task"
            title={more ? "Add, and start the next task (Enter)" : "Add and close (Enter)"}
          >
            Add task <kbd className="text-[11px] font-normal opacity-80">↵</kbd>
          </Button>
        </div>
      </form>
    </dialog>
  );
}

// showModal() focuses the first button (the Form/Text toggle); move focus to
// the Name / text input instead, once React has rendered the current mode.
const focusMain = (d: HTMLDialogElement | null) =>
  requestAnimationFrame(() => d?.querySelector<HTMLElement>("[data-main-input]")?.focus());

const inputCls = "h-8 w-full rounded-md border border-field bg-panel px-2 focus:border-accent focus:outline-none";

/** A labelled field. `group` is for fields holding several controls (buttons + inputs). */
function F({ label, wide, group, children }: { label: string; wide?: boolean; group?: boolean; children: ReactNode }) {
  const cls = cn("flex min-w-0 flex-col gap-1", wide && "col-span-2");
  const title = <span className="text-[11px] text-muted">{label}</span>;
  if (group)
    return (
      <fieldset className={cls}>
        <legend className="contents">{title}</legend>
        {children}
      </fieldset>
    );
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className={cls}>
      {title}
      {children}
    </label>
  );
}

const CHEATS: [string, string][] = [
  ["20m · 1h30 · 2d", "duration"],
  ["@alex", "assignee"],
  ["#tag", "tag"],
  [">1.1 · >ss:3.2+10m", "depends on"],
  ["^1", "parent"],
  ["!9:30 · !sat 14:00", "fixed start"],
  ["!later", "no start yet (Inbox)"],
  ["~daily · ~5d · ~mon,wed · ~每天", "repeats (needs a fixed start)"],
  ["!anytime", "log it when it happens"],
  ["!maybe", "optional: may not happen"],
  ['"20m run"', "quotes = plain text"],
  ["1小时30分钟", "Chinese units work"],
];

function chips(d: QuickDraft): { key: string; label: string; value: string; error?: string }[] {
  const out: { key: string; label: string; value: string; error?: string }[] = [];
  if (d.name) out.push({ key: "name", label: "Name", value: d.name });
  for (const t of d.tokens) {
    const label = {
      duration: "Duration",
      assignee: "Who",
      tag: "Tag",
      dep: "After",
      parent: "Parent",
      at: "Starts",
      repeat: "Repeats",
      error: "?",
    }[t.kind as Exclude<typeof t.kind, "name">];
    if (label) out.push({ key: `${t.from}`, label, value: t.text, error: t.message });
  }
  return out;
}

/** Canonical rule text, or the raw text when it can't be read (reported on submit). */
const formRepeat = (text: string) => {
  const r = parseRepeat(text);
  return r ? formatRepeat(r) : text.trim();
};
