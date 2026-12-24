// planCopy on its own: what's joined, what stays behind, new ids, the order records are added in.
import { describe, expect, it } from "vitest";
import { planCopy, type WorkspaceRecords } from "./copy";
import { newWorkspace } from "./file";

const empty = (): WorkspaceRecords => {
  const { kedo: _k, version: _v, ...r } = newWorkspace();
  return { ...r, people: [], trackers: [] };
};

describe("planCopy", () => {
  it("leaves behind what belongs to the cloud workspace: shared calendar links, the account a person is", () => {
    const from = empty();
    from.projects.push({
      id: "p1",
      name: "P",
      startAt: null,
      timezone: "UTC",
      defaultMode: "auto",
      archived: true,
      icsToken: "secret",
      icsCreatedAt: 5,
      icsExpiresAt: 9,
      icsLastUsedAt: 7,
    } as never);
    from.people.push({ id: "u1", name: "Alex", color: "#f00", userId: "user1", isSelf: false } as never);
    const { add } = planCopy(from, empty());
    expect(add.projects[0]).toMatchObject({ name: "P", archived: true, icsToken: null, icsExpiresAt: null });
    expect(add.people[0]).toMatchObject({ name: "Alex", userId: null });
    expect(add.projects[0]?.id).not.toBe("p1");
  });

  it("joins people, tags and trackers by name (any case); “Me” with “Me”; a taken project name gets (2)", () => {
    const from = empty();
    const there = empty();
    from.people.push({ id: "me", name: "Me", color: "", userId: null, isSelf: true } as never);
    there.people.push({ id: "self", name: "Kim", color: "", userId: "u", isSelf: true } as never);
    from.tags.push(
      { id: "t1", name: "Errands", color: "" } as never,
      { id: "t2", name: "errands ", color: "" } as never,
    );
    there.tags.push({ id: "x", name: "errands", color: "" } as never);
    from.projects.push({ id: "p", name: "Home" } as never);
    there.projects.push({ id: "q", name: "home" } as never, { id: "r", name: "Home (2)" } as never);
    from.tasks.push({ id: "a", projectId: "p", tagIds: ["t1", "t2"], assigneeIds: ["me"] } as never);
    const plan = planCopy(from, there);
    expect(plan.add.people).toEqual([]);
    expect(plan.add.tags).toEqual([]);
    expect(plan.joined).toEqual({ people: 1, tags: 2, trackers: 0 });
    expect(plan.add.projects.map((p) => p.name)).toEqual(["Home (3)"]);
    expect(plan.add.tasks[0]).toMatchObject({ tagIds: ["x"], assigneeIds: ["self"] });
  });

  it("puts a task after its parent and a routine's day after the routine; leaves out links to what isn't there", () => {
    const from = empty();
    from.projects.push({ id: "p", name: "P" } as never);
    from.tasks.push(
      { id: "kid", projectId: "p", parentId: "day" } as never,
      { id: "day", projectId: "p", occurrenceOf: "routine" } as never,
      { id: "routine", projectId: "p" } as never,
    );
    from.dependencies.push(
      { id: "d1", projectId: "p", predId: "routine", succId: "kid" } as never,
      { id: "d2", projectId: "p", predId: "gone", succId: "kid" } as never,
    );
    let n = 0;
    const plan = planCopy(from, empty(), () => `n${++n}`);
    const id = (old: string) => ({ p: "n1", kid: "n2", day: "n3", routine: "n4", d1: "n5", d2: "n6" })[old];
    expect(plan.add.tasks.map((t) => t.id)).toEqual([id("routine"), id("day"), id("kid")]);
    expect(plan.add.tasks.map((t) => [t.parentId, t.occurrenceOf])).toEqual([
      [null, null],
      [null, id("routine")],
      [id("day"), null],
    ]);
    expect(plan.add.dependencies.map((d) => d.id)).toEqual([id("d1")]);
  });
});
