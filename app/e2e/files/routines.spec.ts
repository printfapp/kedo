// Routines on a .kedo file: a link between two daily routines shows on each
// day of the Week view (and says when a day breaks it); a one-time task isn't
// offered routines to wait for.
import { expect, test } from "@playwright/test";
import { newFileWorkspace } from "./workspace";

test("a link between routines shows on each day; routine ↔ one-time links are refused, in a file", async ({ page }) => {
  {
    const { app, projectId, store } = await newFileWorkspace(page);
    const c = await store();
    const now = Math.floor(Date.now() / 60000);
    const day0 = now - (now % 1440);
    const lunch = await c.createTask(projectId, {
      name: "Lunch",
      sort: "a0",
      durationMin: 60,
      mode: "manual",
      pinnedStart: day0 + 12 * 60,
      repeat: "daily",
    } as never);
    const nap = await c.createTask(projectId, {
      name: "Nap",
      sort: "a1",
      durationMin: 90,
      mode: "manual",
      pinnedStart: day0 + 14 * 60,
      repeat: "daily",
    } as never);
    const once = await c.createTask(projectId, { name: "Once", sort: "a2", durationMin: 30 });
    // The later row waits for the earlier one too: order in the list doesn't matter.
    await c.createDep(projectId, { predId: nap.id, succId: lunch.id, type: "FS", lagMin: 0 });
    await page.reload();
    await app.getByRole("button", { name: "Week", exact: true }).click();
    const arrows = app.locator("svg path", { has: app.locator("title") });
    await expect.poll(() => arrows.count()).toBeGreaterThanOrEqual(7);
    // Nap ends 15:30, after Lunch starts 12:00: every day breaks the link.
    await expect(arrows.first().locator("title")).toHaveText("This day breaks the link");

    // A one-time task isn't offered routines to wait for.
    await app.getByRole("region", { name: "Tasks" }).getByText("Once", { exact: true }).click();
    const details = app.getByRole("complementary", { name: "Task details" });
    if (!(await details.isVisible())) await app.getByRole("button", { name: "Show details" }).click();
    const picker = details.getByLabel("Add a predecessor");
    await expect(picker.locator("option")).toHaveCount(1);
    expect((await c.loadProject(projectId)).deps.filter((d) => d.succId === once.id)).toHaveLength(0);
  }
});
