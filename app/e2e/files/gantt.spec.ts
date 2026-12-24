// The Gantt view on a .kedo file: a project typed in as text, scheduled by the
// engine (links, overlap, a fixed start), outdented, the Depends on column,
// everything saved in the file and there again after a reload.
import { expect, type FrameLocator, test } from "@playwright/test";
import { newFileWorkspace } from "./workspace";

const row = (app: FrameLocator, name: string) =>
  app.locator('section[aria-label="Tasks"] > div > div').filter({ hasText: name }).first();

const wbs = (app: FrameLocator, name: string) => row(app, name).locator("> div").first();

async function addText(app: FrameLocator, text: string) {
  await app.getByLabel("Task as text").fill(text);
  // Shift+Enter is Add & next.
  await app.getByLabel("Task as text").press("Shift+Enter");
  await expect(app.getByLabel("Task as text")).toHaveValue("");
}

test("plan a small project on the Gantt view, in a file", async ({ page }) => {
  const { app, projectId, store } = await newFileWorkspace(page);

  // Project start
  await app.getByRole("button", { name: /^Starts / }).click();
  await app.getByLabel("Project start as text").fill("2026-12-12 09:00");
  await app.getByLabel("Project start as text").press("Enter");
  await expect(app.getByRole("button", { name: /^Starts Sat 12 Dec/ })).toBeVisible();

  // Tasks in text mode
  await page.keyboard.press("n");
  await app.getByRole("button", { name: "Text", exact: true }).click();
  await addText(app, "Clean house");
  await addText(app, "Sweep floor 30m #chores ^1");
  await addText(app, "Mop floor 20m #chores >1.1 ^1");
  await addText(app, "Laundry 1h20 @Alex #chores ^1");
  await app.getByLabel("Task as text").fill("Read 30m !2026-12-12 9:00");
  await app.getByLabel("Task as text").press("Enter");
  await expect(app.getByLabel("Task as text")).toBeHidden();

  // Scheduled by the engine
  await expect(row(app, "Mop floor")).toContainText("1.2");
  await expect(row(app, "Mop floor")).toContainText("09:30");
  await expect(row(app, "Mop floor")).toContainText("09:50");
  await expect(row(app, "Laundry")).toContainText("Alex");
  await expect(row(app, "Clean house")).toContainText("1h 20m");
  await expect(row(app, "Read")).toContainText("manual");
  // Read (manual 9:00, Me) overlaps Sweep floor (9:00–9:30, Me)
  await expect(row(app, "Sweep floor")).toContainText("overlap");

  // Outdent Read to the top level with Shift+Tab
  await row(app, "Read").getByText("Read", { exact: true }).click();
  await page.keyboard.press("Shift+Tab");
  await expect(wbs(app, "Read")).toHaveText("2");

  // In the file: the engine's times, the link, the tag, Alex.
  await expect
    .poll(async () => {
      const data = await (await store()).loadProject(projectId);
      const mop = data.tasks.find((t) => t.name === "Mop floor");
      const read = data.tasks.find((t) => t.name === "Read");
      return [(mop?.end ?? 0) - (mop?.start ?? 0), data.deps.length, read?.parentId ?? null];
    })
    .toEqual([20, 1, null]);
  const s = await store();
  expect((await s.listTags()).map((t) => t.name)).toEqual(["chores"]);
  expect((await s.listPeople()).map((p) => p.name).sort()).toEqual(["Alex", "Me"]);

  // Everything survives a reload
  await page.reload();
  await expect(row(app, "Mop floor")).toContainText("09:50");
  await expect(wbs(app, "Read")).toHaveText("2");

  // The Depends on column (off by default) shows and edits a task's links.
  const depCell = (name: string) => row(app, name).getByTitle(/^Depends on/);
  await expect(depCell("Mop floor")).toHaveCount(0);
  await app.getByRole("button", { name: "Choose columns" }).click();
  await app.getByRole("checkbox", { name: "Depends on" }).check();
  await page.keyboard.press("Escape");
  await expect(depCell("Mop floor")).toHaveText("1.1");
  await depCell("Laundry").click();
  await page.keyboard.type("1.2+10m");
  await page.keyboard.press("Enter");
  await expect(depCell("Laundry")).toHaveText("1.2+10m");
  await expect(row(app, "Laundry")).toContainText("10:00"); // Mop floor ends 09:50
  await expect.poll(async () => (await (await store()).loadProject(projectId)).deps.length).toBe(2);
});

test("a change made in the file (the kedo command) shows up in the app", async ({ page }) => {
  const { app, projectId, store } = await newFileWorkspace(page, "Shared");
  const s = await store();
  await s.createTask(projectId, { name: "Added from the command", sort: "a0", durationMin: 45 });
  await expect(row(app, "Added from the command")).toContainText("45m");
});
