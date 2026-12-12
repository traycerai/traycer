import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// In a task's bots pane, each chat's tab wears the mark of its kind: a bot its
// own mascot, a thread the thread mark, an agent the worker mark (its status
// spinner instead while it works), and only the bot wears a mascot. Opening an
// agent in this pane used to give it a bot's mascot.
//
// TASK_PANE_TAB_MARKS_SHOTS_DIR=<dir> also writes the strip to <dir>/strip.png.

const SHOTS_DIR = process.env.TASK_PANE_TAB_MARKS_SHOTS_DIR;

test.use({ viewport: { width: 760, height: 120 } });

test("the bots pane's tabs wear a mascot, the thread mark and the worker mark by kind", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("task-pane-tab-marks"));
  const strip = page.getByTestId("tab-strip");
  await expect(strip).toBeVisible();
  const tab = (title: string) => strip.getByRole("tab", { name: title });

  const bot = tab("Builder bot");
  await expect(bot.getByTestId("bot-mascot-bot-1")).toHaveCount(1);
  await expect(bot.getByTestId("worker-mark")).toHaveCount(0);

  const thread = tab("Review thread");
  await expect(thread.getByTestId("thread-tab-mark")).toHaveCount(1);
  await expect(thread.locator('[data-testid^="bot-mascot-"]')).toHaveCount(0);

  const idle = tab("Idle agent");
  await expect(idle.getByTestId("worker-mark")).toHaveCount(1);
  await expect(idle.locator('[data-testid^="bot-mascot-"]')).toHaveCount(0);

  const working = tab("Working agent");
  await expect(
    working.getByTestId("chat-tab-spinner-activity-agent-working"),
  ).toHaveCount(1);
  await expect(working.getByTestId("worker-mark")).toHaveCount(0);
  await expect(working.locator('[data-testid^="bot-mascot-"]')).toHaveCount(0);

  await expect(strip.locator('[data-testid^="bot-mascot-"]')).toHaveCount(1);

  await nextFrames(page, 2);
  const shot = await strip.screenshot();
  await testInfo.attach("strip", { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, "strip.png"), shot);
  }
});
