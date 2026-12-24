import { describe, expect, it } from "vitest";
import { ancestors, buildTree, descendants, flatten, isSummary, wbsNumbers } from "./tree";

const t = (id: string, parentId: string | null, sort: string) => ({ id, parentId, sort });
const tasks = [
  t("dinner", null, "b"),
  t("clean", null, "a"),
  t("mop", "clean", "b"),
  t("sweep", "clean", "a"),
  t("rice", "dinner", "a"),
  t("rinse", "rice", "a"),
  t("orphan", "gone", "c"),
];

describe("tree", () => {
  const tree = buildTree(tasks);

  it("orders by sort and treats missing parents as roots", () => {
    expect(flatten(tree).map((x) => x.id)).toEqual(["clean", "sweep", "mop", "dinner", "rice", "rinse", "orphan"]);
  });

  it("numbers the WBS", () => {
    const w = wbsNumbers(tree);
    expect([w.get("clean"), w.get("mop"), w.get("rinse"), w.get("orphan")]).toEqual(["1", "1.2", "2.1.1", "3"]);
  });

  it("finds summaries, descendants and ancestors", () => {
    expect(isSummary(tree, "clean")).toBe(true);
    expect(isSummary(tree, "mop")).toBe(false);
    expect(descendants(tree, "dinner").sort()).toEqual(["rice", "rinse"]);
    expect(ancestors(tree, "rinse")).toEqual(["rice", "dinner"]);
  });
});
