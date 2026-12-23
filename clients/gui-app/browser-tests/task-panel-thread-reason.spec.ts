import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// While a task's chats are updated, a thread under a bot can be read-only or
// set aside. In the phone's drawer there is no tooltip or hover to say why, so
// the row shows the reason as a second line under its title; in the desktop
// column it is a lock and a screen-reader-only reason, as before. The fixture
// is the real `TaskPanelBotsTab` over a bot that was set aside and its older
// thread (`?drawer=1` for the drawer).

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const SET_ASIDE_THREAD = "Older question";
const SET_ASIDE_REASON = "Couldn't be updated";

async function openRows(page: Page, drawer: boolean): Promise<void> {
  await page.goto(
    `${fixture("task-panel-bot-row")}?drawer=${drawer ? "1" : "0"}`,
  );
  await page.waitForFunction(() =>
    document.body.textContent.includes("Old question"),
  );
  await nextFrames(page, 4);
}

/** The first match: the Bots tab lists each thread under its bot before the Threads tab does. */
function title(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).first();
}

/** The thread's row under its bot: the box that carries its test id. */
function threadRow(page: Page, text: string): Locator {
  return title(page, text).locator(
    "xpath=ancestor::*[@data-testid='task-panel-thread-row'][1]",
  );
}

for (const width of [360, 390] as const) {
  test.describe(`phone drawer, ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 900 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("a set-aside thread says why under its title", async ({ page }) => {
      await openRows(page, true);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix8-${SIDE}-${String(width)}.png`,
        });
      }

      const reasonLine = threadRow(page, SET_ASIDE_THREAD).getByText(
        SET_ASIDE_REASON,
        { exact: true },
      );
      await expect(reasonLine).toBeVisible();
      const reasonBox = await reasonLine.boundingBox();
      const titleBox = await title(page, SET_ASIDE_THREAD).boundingBox();
      if (reasonBox === null || titleBox === null) throw new Error("no boxes");
      // Under the title, not beside it, and inside the screen.
      expect(reasonBox.y).toBeGreaterThanOrEqual(
        titleBox.y + titleBox.height - 1,
      );
      expect(reasonBox.x + reasonBox.width).toBeLessThanOrEqual(width);
      expect(reasonBox.width).toBeGreaterThan(40);
    });
  });
}

test.describe("desktop column", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("the reason stays a screen-reader line beside the lock, and the row keeps its height", async ({
    page,
  }) => {
    await openRows(page, false);

    const reasonLine = threadRow(page, SET_ASIDE_THREAD).getByText(
      SET_ASIDE_REASON,
      { exact: true },
    );
    const reasonBox = await reasonLine.boundingBox();
    expect(reasonBox?.width ?? 99).toBeLessThanOrEqual(1);
    const rowBox = await threadRow(page, SET_ASIDE_THREAD).boundingBox();
    // Measured before the drawer's second line: one 28px line.
    expect(Math.abs((rowBox?.height ?? 0) - 28)).toBeLessThanOrEqual(1);
  });
});
