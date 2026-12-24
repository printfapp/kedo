// Amounts: Done on a task with a planned amount asks how much (what's
// left of the plan) and records it as an entry on the task; stopping a timer
// that's logged as a tracker with a unit (Feed, ml) asks how much and keeps it
// on the timer's own entry. AmountDialog shows the question.
import type { Entry, Task, TimeLog } from "@kedo/core";
import { create } from "zustand";
import { kedo } from "./kedo";

export interface AmountQuestion {
  title: string;
  unit: string;
  /** The plan, shown beside the box. */
  planned: number | null;
  /** What the box starts with. */
  prefill: number | null;
  /** Asked on Stop (Save / No amount), not on Done (Done / Done, no amount / Cancel). */
  stop?: boolean;
}

interface Asking extends AmountQuestion {
  resolve: (amount: number | null | "cancel") => void;
}

export const useAmountAsk = create<{ open: Asking | null }>(() => ({ open: null }));

/** How much was it? A number, null (no amount), or "cancel". */
export function askAmount(q: AmountQuestion): Promise<number | null | "cancel"> {
  return new Promise((resolve) => {
    useAmountAsk.setState({
      open: {
        ...q,
        resolve: (a) => {
          useAmountAsk.setState({ open: null });
          resolve(a);
        },
      },
    });
  });
}

/** How much of a task's planned amount its entries have so far (same unit). */
export function amountSoFar(task: Task, entries: readonly Entry[] | undefined): number {
  let n = 0;
  for (const e of entries ?? [])
    if (e.taskId === task.id && e.amount != null && e.unit === (task.planUnit ?? "")) n += e.amount;
  return n;
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Before marking a task done: when it has a planned amount, asks how much (what
 * the entries so far leave of the plan) and records it. Nothing is asked when
 * the plan is met already (a timer's entries recorded it). False when the
 * person cancelled (then it isn't marked done).
 */
export async function recordAmountOnDone(task: Task, at: number, soFar = 0): Promise<boolean> {
  if (task.planAmount == null || task.doneAt != null) return true;
  const left = round(task.planAmount - soFar);
  if (soFar > 0 && left <= 0) return true;
  const a = await askAmount({
    title: `How much for “${task.name}”?`,
    unit: task.planUnit ?? "",
    planned: task.planAmount,
    prefill: left,
  });
  if (a === "cancel") return false;
  if (a != null)
    await kedo.createEntry({
      taskId: task.id,
      trackerId: task.trackerId ?? null,
      personId: task.assigneeIds?.[0] ?? null,
      at,
      amount: a,
      unit: task.planUnit ?? "",
    });
  return true;
}

/**
 * After a timer is stopped: when it's logged as a tracker with a unit (Feed,
 * ml), asks how much (what's left of the task's plan) and puts it on the same
 * entry. The amount, or null.
 */
export async function recordAmountOnStop(log: TimeLog, task?: Task, soFar = 0): Promise<number | null> {
  if (!log.trackerId) return null;
  const t = (await kedo.listTrackers()).find((x) => x.id === log.trackerId);
  if (!t?.unit) return null;
  const planned = task && task.trackerId === t.id && task.planUnit === t.unit ? (task.planAmount ?? null) : null;
  const a = await askAmount({
    title: `How much ${t.name}${task ? ` for “${task.name}”` : ""}?`,
    unit: t.unit,
    planned,
    prefill: planned != null ? Math.max(0, round(planned - soFar)) : null,
    stop: true,
  });
  if (typeof a !== "number") return null;
  await kedo.updateEntry(log.id, { amount: a, unit: t.unit });
  return a;
}
