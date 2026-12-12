import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// In a task's bots pane, every kind of chat tab (a bot's mascot, a thread's
// mark, an idle agent's worker mark, a working agent's spinner) leaves the tab
// the same height in the real strip, and the three glyph kinds (a thread's
// mark, an idle agent's worker mark and a working agent's spinner, which
// replace one another live) start the title the same distance from the tab's
// left edge, so a working agent going idle never shifts its title. The bot's
// mascot is a larger figure and sets its title 2 px further in. Which mark
// each kind wears is pinned in jsdom (`tab-item-icon.test.tsx`).
//
// TASK_PANE_TAB_MARKS_SHOTS_DIR=<dir> also writes the strip to <dir>/strip.png.

const SHOTS_DIR = process.env.TASK_PANE_TAB_MARKS_SHOTS_DIR;
const LIMIT_PX = 1.001;

test.use({ viewport: { width: 760, height: 120 } });

interface TabGeometry {
  readonly height: number;
  readonly titleLeft: number;
}

async function geometry(tab: Locator, title: Locator): Promise<TabGeometry> {
  const tabBox = await tab.boundingBox();
  const titleBox = await title.boundingBox();
  if (tabBox === null || titleBox === null) throw new Error("no layout box");
  return { height: tabBox.height, titleLeft: titleBox.x - tabBox.x };
}

test("a chat tab's mark leaves its height and title offset the same", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("task-pane-tab-marks"));
  const strip = page.getByTestId("tab-strip");
  await expect(strip).toBeVisible();
  const tab = (title: string) => strip.getByRole("tab", { name: title });
  const geometryOf = (title: string): Promise<TabGeometry> =>
    geometry(tab(title), tab(title).getByText(title, { exact: true }).first());
  const bot = await geometryOf("Builder bot");
  const thread = await geometryOf("Review thread");
  const idle = await geometryOf("Idle agent");
  const working = await geometryOf("Working agent");

  for (const found of [thread, idle, working]) {
    expect(Math.abs(found.height - bot.height)).toBeLessThan(LIMIT_PX);
  }
  expect(Math.abs(idle.titleLeft - thread.titleLeft)).toBeLessThan(LIMIT_PX);
  expect(Math.abs(working.titleLeft - idle.titleLeft)).toBeLessThan(LIMIT_PX);

  await nextFrames(page, 2);
  const shot = await strip.screenshot();
  await testInfo.attach("strip", { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, "strip.png"), shot);
  }
});
