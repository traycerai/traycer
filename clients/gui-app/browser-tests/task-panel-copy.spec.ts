import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The task panel's copy says what the phone layout does. In it a message's
// actions open on a tap, a thread takes the whole screen and a row is chosen,
// not clicked: the empty Threads tab says "tap a message" and the Artifacts
// footer says "Choose one to ...". From md up it says "hover a message", and
// the footer "Click one to open it beside the chat". Both follow the layout,
// so a narrow window with a mouse reads as the phone. `?view=` opens the panel
// on a tab.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const EMPTY_THREADS_TOUCH =
  "No threads yet. Start one with + Thread on a bot, or tap a message and choose Create thread.";
const EMPTY_THREADS_MOUSE =
  "No threads yet. Start one with + Thread on a bot, or hover a message and choose Create thread.";
const FOOTER_PHONE = "What the bots made in this task. Choose one to open it.";
const FOOTER_DESKTOP =
  "What the bots made in this task. Click one to open it beside the chat.";

async function openView(
  page: Page,
  view: string,
  drawer: boolean,
): Promise<void> {
  await page.goto(
    `${fixture("task-panel-tabs")}?drawer=${drawer ? "1" : "0"}&view=${view}`,
  );
  await expect(page.getByTestId("task-panel-tab-bots")).toBeVisible();
  await nextFrames(page, 4);
}

for (const width of [360, 390] as const) {
  test.describe(`touch phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 740 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the empty Threads tab says tap", async ({ page }) => {
      await openView(page, "threads", true);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix9-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 420 },
        });
      }
      await expect(page.getByText(EMPTY_THREADS_TOUCH)).toBeVisible();

      await expect(page.getByText(EMPTY_THREADS_MOUSE)).toHaveCount(0);
    });

    test("the Artifacts footer says choose, not beside the chat", async ({
      page,
    }) => {
      await openView(page, "artifacts", true);

      await expect(page.getByText(FOOTER_PHONE)).toBeVisible();
      await expect(page.getByText(FOOTER_DESKTOP)).toHaveCount(0);
    });
  });
}

test.describe("a narrow window with a mouse", () => {
  test.use({ viewport: { width: 390, height: 740 } });

  test("the Threads line and the Artifacts footer follow the layout, not the pointer", async ({
    page,
  }) => {
    await openView(page, "threads", true);
    await expect(page.getByText(EMPTY_THREADS_TOUCH)).toBeVisible();
    await openView(page, "artifacts", true);
    await expect(page.getByText(FOOTER_PHONE)).toBeVisible();
  });
});
