// Trackers on a .kedo file: none at first, a ready-made set added; a tracker's
// page; a tracker of your own; the Track box (a typed line, a new tracker,
// pins, a span's timer).
import { addTrackerSet } from "@kedo/client";
import { expect, test } from "@playwright/test";
import { answerAsk } from "./fake";
import { newFileWorkspace } from "./workspace";

test("a tracker's page, and a tracker of your own, in a file", async ({ page }) => {
  {
    const { app } = await newFileWorkspace(page);
    // One sidebar entry: the Trackers page.
    const side = app.getByRole("link", { name: /^Trackers/ });
    await side.click();
    await expect(app.getByRole("heading", { name: "Trackers" })).toBeVisible();

    // None yet: the ready-made sets. Baby adds its four; the others stay offered.
    const ready = app.getByRole("region", { name: "Ready-made trackers" });
    await expect(ready).toContainText("No trackers yet");
    await ready.getByRole("button", { name: "Add Baby" }).click();
    await expect(app.getByRole("region", { name: "Pinned" }).getByRole("region", { name: "Poop" })).toBeVisible();
    await expect(
      app.getByRole("region", { name: "All trackers" }).getByRole("region", { name: "Diaper" }),
    ).toBeVisible();
    await expect(ready.getByRole("button", { name: "Add Baby" })).toHaveCount(0);
    await expect(ready.getByRole("button", { name: "Add Health" })).toBeVisible();

    // Poop's page: log one now; today's count, and the "ago" on the Trackers page.
    await app.getByRole("link", { name: "Open Poop" }).click();
    await expect(app.getByRole("heading", { name: "Poop" })).toBeVisible();
    await app.getByRole("button", { name: "Log now" }).click();
    await expect(app.getByRole("region", { name: "Today", exact: true })).toContainText("1");
    await expect(app.getByRole("region", { name: "Entries" }).getByRole("listitem")).toHaveCount(1);
    await side.click();
    await expect(app.getByRole("region", { name: "Poop" })).toContainText("0m ago");

    // A new tracker: Nap, a span, with a choice.
    await app.getByRole("link", { name: "New tracker" }).click();
    const form = app.getByRole("form", { name: "New tracker" });
    await form.getByLabel("Icon").fill("😴");
    await form.getByLabel("Tracker name").fill("Nap");
    await form.getByLabel("Each one is").selectOption("span");
    await form.getByRole("button", { name: "+ Add a field" }).click();
    await form.getByLabel("Field 1 name").fill("Where");
    await form.getByLabel("Field 1 choices").fill("cot, pram");
    await form.getByRole("button", { name: "Make tracker" }).click();
    await expect(app.getByRole("heading", { name: "Nap" })).toBeVisible();

    // Log a nap with details (a span), and see it listed.
    await app.getByRole("button", { name: "Log with details…" }).click();
    const dialog = app.getByRole("dialog", { name: "Nap entry" });
    await dialog.getByLabel("Where").selectOption("pram");
    const start = await dialog.getByLabel("Start").inputValue();
    await dialog.getByLabel("Start").fill(start.replace(/T\d\d:\d\d$/, "T00:10"));
    await dialog.getByLabel("End").fill(start.replace(/T\d\d:\d\d$/, "T00:55"));
    await dialog.getByRole("button", { name: "Log it" }).click();
    await expect(app.getByRole("region", { name: "Entries" })).toContainText("00:10–00:55");
    await expect(app.getByRole("region", { name: "Entries" })).toContainText("pram");

    // Edit, then Cancel (or Esc): nothing changes.
    await app.getByRole("button", { name: "Edit tracker" }).click();
    await app.getByRole("form", { name: "Edit Nap" }).getByLabel("Tracker name").fill("Snooze");
    await app.getByRole("form", { name: "Edit Nap" }).getByRole("button", { name: "Cancel" }).click();
    await expect(app.getByRole("form", { name: "Edit Nap" })).toHaveCount(0);
    await expect(app.getByRole("heading", { name: "Nap" })).toBeVisible();
    await app.getByRole("button", { name: "Edit tracker" }).click();
    await app.getByRole("form", { name: "Edit Nap" }).getByLabel("Tracker name").press("Escape");
    await expect(app.getByRole("form", { name: "Edit Nap" })).toHaveCount(0);

    // Rename it; the entry keeps its value. Then delete the tracker.
    await app.getByRole("button", { name: "Edit tracker" }).click();
    const edit = app.getByRole("form", { name: "Edit Nap" });
    await edit.getByLabel("Field 1 name").fill("Place");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(app.getByRole("region", { name: "Entries" })).toContainText("pram");
    await app.getByRole("button", { name: "Edit tracker" }).click();
    await app.getByRole("form", { name: "Edit Nap" }).getByRole("button", { name: "Delete tracker" }).click();
    await answerAsk(app, "Delete");
    // Deleting goes back to the list.
    await expect(app.getByRole("heading", { name: "Trackers" })).toBeVisible();
    await expect(app.getByRole("region", { name: "Poop" })).toBeVisible();
    await expect(app.getByRole("region", { name: "Nap" })).toHaveCount(0);
  }
});

test("the Track box: a typed line, a new tracker, pins and a timer, in a file", async ({ page }) => {
  {
    const { app, store } = await newFileWorkspace(page);
    await addTrackerSet(await store(), "baby");
    await page.reload();
    const box = app.getByRole("dialog", { name: "Track" });
    const input = box.getByLabel("What to track");

    // L opens it; the start of a name, an amount and a choice, in any order.
    await app.locator("body").press("l");
    await input.fill("fe 90 formula");
    await expect(box.getByRole("status")).toHaveText(/🍼 Feed · bottle \(formula\) · 90 ml/);
    await input.press("Enter");
    await expect(box).toBeHidden();
    await expect(app.getByRole("status").filter({ hasText: "Feed logged" })).toBeVisible();

    // An unknown name: make that tracker, its name filled in.
    await app.getByRole("button", { name: "Track", exact: true }).click();
    await input.fill("Nap");
    await expect(box.getByRole("status")).toContainText("No tracker called “Nap”");
    await input.press("Enter");
    const form = app.getByRole("form", { name: "New tracker" });
    await expect(form.getByLabel("Tracker name")).toHaveValue("Nap");
    await form.getByLabel("Icon").fill("😴");
    await form.getByLabel("Each one is").selectOption("span");
    await form.getByRole("button", { name: "Make tracker" }).click();
    await expect(app.getByRole("heading", { name: "Nap" })).toBeVisible();

    // Pins: none chosen yet, the first three (Poop, Feed, Sleep). Unpin Poop.
    const pinned = app.getByRole("group", { name: "Pinned trackers" });
    await expect(pinned.getByRole("button", { name: "Sleep", exact: true })).toBeVisible();
    await expect(pinned.getByRole("button", { name: "Nap", exact: true })).toHaveCount(0);
    await app.getByRole("link", { name: /^Trackers/ }).click();
    await app.getByRole("region", { name: "Poop" }).getByRole("button", { name: "Unpin Poop" }).click();
    await expect(pinned.getByRole("button", { name: "Poop", exact: true })).toHaveCount(0);
    await expect(app.getByRole("region", { name: "All trackers" })).toContainText("Poop");

    // A span tracker: one tap starts its timer, Stop logs it.
    await pinned.getByRole("button", { name: "Sleep", exact: true }).click();
    const timers = app.getByRole("region", { name: "Timers" });
    await expect(timers).toContainText("Sleep since");
    await timers.getByRole("button", { name: "Stop" }).click();
    await expect(timers).toHaveCount(0);
    await expect(app.getByRole("status").filter({ hasText: "Sleep logged" })).toBeVisible();
  }
});
