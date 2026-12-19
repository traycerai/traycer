import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A task in the task list whose last turn failed, unread, shows the classic
// tab's Failed ping on its row, read as the classic tab reads it, and never a
// "Stopped" of its own. The fixture is the real strip with its seeded tasks;
// `Delta migration` holds an unread failure.
//
// Pictures: the failed row is attached; TASK_LIST_FAILED_CHIP_SHOTS_DIR=<dir>
// also writes it into <dir>.

test.use({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 });

const STRIP = `${fixture("side-tab-strip")}?edge=left`;
const SHOTS_DIR = process.env.TASK_LIST_FAILED_CHIP_SHOTS_DIR;

async function openStrip(page: Page): Promise<void> {
  await page.goto(STRIP);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
}

/** The whole task list row around a task's tab element. */
function taskListRow(page: Page, id: string): Locator {
  return page.locator("[data-task-list-row]").filter({
    has: page.getByTestId(`tab-epic-fixture-${id}`),
  });
}

test("a task whose failure is unread shows the Failed ping on its task list row, and a task without one does not", async ({
  page,
}, testInfo) => {
  await openStrip(page);
  const delta = taskListRow(page, "delta");
  const chip = delta.getByTestId("task-row-failed-ping");
  await expect(chip).toBeVisible();
  await expect(chip.locator("[aria-hidden]")).toHaveText("1");
  await expect(chip.locator(".sr-only")).toHaveText("Failed");
  await expect(delta).not.toContainText("Stopped");
  const chipBox = await chip.boundingBox();
  const rowBox = await delta.boundingBox();
  expect(chipBox).not.toBeNull();
  expect(rowBox).not.toBeNull();
  // On the row's one line, at its trailing edge.
  if (chipBox !== null && rowBox !== null) {
    expect(chipBox.y).toBeGreaterThanOrEqual(rowBox.y);
    expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(
      rowBox.y + rowBox.height,
    );
    expect(chipBox.x).toBeGreaterThan(rowBox.x + rowBox.width / 2);
  }

  await expect(
    taskListRow(page, "zeta").getByTestId("task-row-failed-ping"),
  ).toHaveCount(0);
  expect(
    await page
      .locator("[data-task-list-row]")
      .evaluateAll((rows) =>
        rows.some((row) => row.textContent.includes("Stopped")),
      ),
  ).toBe(false);

  const shot = await delta.screenshot();
  await testInfo.attach("task-list-row-failed", {
    body: shot,
    contentType: "image/png",
  });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, "task-list-row-failed.png"), shot);
  }
});
