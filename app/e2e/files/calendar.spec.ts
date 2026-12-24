// The Calendar on a .kedo file: Inbox → drag onto the Day view, double-click
// to add, timer + Now banner, Mark done, logged time, Week and Month views;
// pins and logs saved in the file.
import { expect, test } from "@playwright/test";
import { newFileWorkspace } from "./workspace";

const HOUR = 56; // Day view px per hour (CalendarView)
const GUTTER = 52;

test("schedule from the Inbox, run a timer, mark done, in a file", async ({ page }) => {
  const { app, store } = await newFileWorkspace(page);
  await app.getByRole("link", { name: "Calendar" }).click();
  await app.getByRole("button", { name: "Day", exact: true }).click();

  // Inbox
  const inbox = app.getByRole("complementary", { name: "Inbox" });
  await app.getByLabel("Add to inbox").fill("Call plumber 15m");
  await app.getByLabel("Add to inbox").press("Enter");
  const item = inbox.getByRole("button", { name: /Call plumber/ });
  await expect(item).toBeVisible();
  await expect(app.getByRole("link", { name: /Unscheduled\s*1/ })).toBeVisible();

  // Drag it to 10:00
  const grid = app.getByTestId("calendar-grid");
  await grid.evaluate((el, h) => {
    if (el.parentElement) el.parentElement.scrollTop = 9 * h;
  }, HOUR);
  let box = await grid.boundingBox();
  if (!box) throw new Error("no grid");
  await item.hover();
  await page.mouse.down();
  await page.mouse.move(box.x + GUTTER + 60, box.y + (10 * 60 + 10) * (HOUR / 60), { steps: 8 });
  await page.mouse.up();
  await expect(inbox.getByText("Nothing waiting.")).toBeVisible();
  const plumber = app.locator('[data-task="Call plumber"]');
  await expect(plumber).toHaveAttribute("title", /10:00–10:15/);

  // Double-click an empty slot at 14:00 to add a task there
  await grid.evaluate((el, h) => {
    if (el.parentElement) el.parentElement.scrollTop = 13 * h;
  }, HOUR);
  box = await grid.boundingBox();
  if (!box) throw new Error("no grid");
  await page.mouse.dblclick(box.x + GUTTER + 60, box.y + 14 * HOUR + 5);
  await expect(app.getByLabel("Fixed start")).toHaveValue(/14:00$/);
  await app.getByLabel("Name", { exact: true }).fill("Dentist");
  await app.getByRole("button", { name: "Add task" }).click();
  await expect(app.locator('[data-task="Dentist"]')).toHaveAttribute("title", /14:00/);

  // Timer from the inspector; the Now banner follows it
  await plumber.click();
  await app.getByRole("complementary", { name: "Task details" }).getByRole("button", { name: "▶ Start timer" }).click();
  const now = app.getByRole("region", { name: "Now" });
  await expect(now).toContainText("Call plumber");
  await expect(now.getByRole("button", { name: "Stop timer" })).toBeVisible();
  await now.getByRole("button", { name: "Mark done" }).click();
  await expect(now.getByRole("button", { name: "Stop timer" })).toHaveCount(0);
  await expect(plumber).toContainText("done");

  // + Log time: "the last 15m" with one click, or From / To.
  const details = app.getByRole("complementary", { name: "Task details" });
  await details.getByRole("button", { name: "+ Log time" }).click();
  const form = details.getByRole("group", { name: "Log time" });
  await form.getByRole("button", { name: "15m" }).first().click();
  await expect(form).toHaveCount(0);
  await expect(details.getByText(/^15m$/)).toBeVisible();
  await details.getByRole("button", { name: "+ Log time" }).click();
  await form.getByLabel("From").fill("08:00");
  await form.getByLabel("To").fill("08:40");
  await form.getByRole("button", { name: "Add 40m" }).click();
  await expect(details.getByText(/^40m$/)).toBeVisible();

  // Day / Week / Month come right after + Task, before the date navigation.
  const xOf = async (name: string) => (await app.getByRole("button", { name, exact: true }).boundingBox())?.x ?? 0;
  expect(await xOf("+ Task")).toBeLessThan(await xOf("Week"));
  expect(await xOf("Week")).toBeLessThan(await xOf("Previous"));
  await page.keyboard.press("d");
  const splitX = (await app.getByText("Split by person").boundingBox())?.x ?? 0;
  expect(await xOf("Today")).toBeLessThan(splitX);
  await page.keyboard.press("w");

  // Month view lists it today
  // Week view: each day's header sits exactly over its column.
  await page.keyboard.press("w");
  const cols = app.locator("[data-col]");
  await expect(cols).toHaveCount(7);
  for (let i = 0; i < 7; i++) {
    const col = await cols.nth(i).boundingBox();
    const label = (await cols.nth(i).getAttribute("data-col")) ?? "";
    const head = await app.getByText(label, { exact: true }).first().boundingBox();
    if (!col || !head) throw new Error("not visible");
    expect(Math.abs(col.x + col.width / 2 - (head.x + head.width / 2))).toBeLessThan(1.5);
  }
  await page.keyboard.press("m");
  await expect(grid.getByRole("button", { name: /Call plumber/ })).toBeVisible();

  // Saved: pinned start, one finished log, done
  const c = await store();
  const [project] = await c.listProjects();
  const data = await c.loadProject(project?.id ?? "");
  const t = data.tasks.find((x) => x.name === "Call plumber");
  expect(t).toMatchObject({ mode: "manual", durationMin: 15 });
  expect(t?.pinnedStart).not.toBeNull();
  expect(t?.doneAt).not.toBeNull();
  // The timer's log, plus the 15m and 08:00–08:40 logged by hand.
  expect(data.logs.map((l) => (l.endedAt ?? 0) - l.startedAt).sort((a, b) => a - b)).toEqual([
    expect.any(Number),
    15,
    40,
  ]);
  expect(data.logs.every((l) => l.endedAt != null)).toBe(true);
});
