// Reports on a .kedo file: tag × person with planned / actual, drill-down,
// Markdown copy and CSV export, from data written into the file.
import { readFile } from "node:fs/promises";
import { startOfLocalDay } from "@kedo/core";
import { expect, test } from "@playwright/test";
import { newFileWorkspace } from "./workspace";

test("tag × person report with drill-down and export, in a file", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { app, projectId, store } = await newFileWorkspace(page);

  // Today 09:00: Sweep (Me, 30m) and Laundry (Alex, 1h 20m), both #chores; 35m logged on Sweep.
  const c = await store();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const nine = startOfLocalDay(Math.floor(Date.now() / 60000), tz) + 9 * 60;
  await c.updateProject(projectId, { startAt: nine });
  const me = (await c.listPeople()).find((p) => p.isSelf);
  const alex = await c.createPerson("Alex", "#C25E14");
  const chores = await c.createTag("chores");
  const sweep = await c.createTask(projectId, {
    name: "Sweep",
    sort: "a0",
    durationMin: 30,
    assigneeId: me?.id ?? null,
    tagIds: [chores.id],
  });
  await c.createTask(projectId, {
    name: "Laundry",
    sort: "a1",
    durationMin: 80,
    assigneeId: alex.id,
    tagIds: [chores.id],
  });
  await c.createLog({ taskId: sweep.id, personId: me?.id ?? null, startedAt: nine + 5, endedAt: nine + 40 });

  await page.reload();
  await app.getByRole("link", { name: "Reports" }).click();
  await app.getByRole("button", { name: "Today", exact: true }).first().click();
  await app.getByRole("button", { name: "Tag × Person" }).click();
  await app.getByRole("button", { name: "Both" }).click();

  const table = app.getByRole("table", { name: "Report" });
  await expect(table.getByRole("columnheader")).toHaveText(["Tag", "Me", "Alex", "Total"]);
  const row = table.getByRole("row", { name: /#chores/ });
  await expect(row.getByRole("cell")).toHaveText(["30m / 35m", "1h 20m / 0m", "1h 50m / 35m"]);
  await expect(app.getByRole("region", { name: "Planned", exact: true })).toContainText("1h 50m");
  await expect(app.getByRole("region", { name: "Actual (logged)" })).toContainText("35m");

  // Drill down into Me × #chores
  await row.getByRole("button", { name: "30m / 35m" }).click();
  const drill = app.getByRole("region", { name: "Tasks in this cell" });
  await expect(drill).toContainText("#chores · Me");
  await expect(drill.getByRole("row", { name: /Sweep/ })).toContainText("30m35m");
  await expect(drill).not.toContainText("Laundry");

  await expect(app.getByRole("complementary").getByText("#chores")).toBeVisible();

  // Group by person
  await app.getByRole("button", { name: "Person", exact: true }).click();
  await expect(table.getByRole("row", { name: /^Alex/ }).getByRole("cell")).toHaveText(["1h 20m / 0m"]);

  // Copy as Markdown
  await app.getByRole("button", { name: "Copy as Markdown" }).click();
  await expect(app.getByRole("status").filter({ hasText: "Copied" })).toHaveText("Copied the table as Markdown.");
  const md = await page.evaluate(() => navigator.clipboard.readText());
  expect(md).toContain("| Person | Total |");
  expect(md).toContain("| Me | 30m / 35m |");

  // Export CSV
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    app.getByRole("button", { name: "Export CSV" }).click(),
  ]);
  const raw = await readFile((await download.path()) ?? "", "utf8");
  // A UTF-8 byte-order mark first, so Excel reads Chinese names right.
  expect(raw.startsWith("\uFEFF")).toBe(true);
  const csv = raw.slice(1);
  expect(csv.split("\r\n").slice(0, 4)).toEqual([
    "Person,Total planned (min),Total actual (min)",
    "Me,30,35",
    "Alex,80,0",
    "Total,110,35",
  ]);
});
