import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A tile's icon is chosen by its label wherever the phone names it, so the
// tile bar's own row (the form a narrow window with a menu bar and the second
// of two panes draw) shows what the phone's header does: a thread wears the
// thread mark, a bot its mascot, any other tile its tab's icon. Before, only
// the header chose; the row drew the generic chat icon. The fixture is
// `thread-tab-mark-mobile`, with `?form=row` for the real `MobileCurrentTileBar`
// and the header form otherwise.

declare global {
  interface Window {
    __threadMarkProbe?: {
      readonly ready: true;
      readonly showFront: (tileId: string) => void;
    };
  }
}

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const THREADS = [
  "thread-live",
  "thread-archived",
  "thread-orphan",
  "thread-legacy",
  "thread-published-copy",
  "thread-foreign",
] as const;

async function openFront(
  page: Page,
  form: "row" | "header",
  tileId: string,
): Promise<void> {
  await page.goto(`${fixture("thread-tab-mark-mobile")}?form=${form}`);
  await page.waitForFunction(() => window.__threadMarkProbe?.ready === true);
  await page.evaluate((id) => {
    window.__threadMarkProbe?.showFront(id);
  }, tileId);
  await nextFrames(page, 4);
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 700 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the row form shows the thread mark for every kind of thread tab", async ({
      page,
    }) => {
      for (const id of THREADS) {
        await openFront(page, "row", id);
        if (SHOTS_DIR !== undefined && id === "thread-live") {
          await page.screenshot({
            path: `${SHOTS_DIR}/fix14-${SIDE}-${String(width)}.png`,
            clip: { x: 0, y: 0, width, height: 140 },
          });
        }

        await expect(page.getByTestId("thread-tab-mark"), id).toHaveCount(1);
        await expect(
          page.locator('[data-testid^="bot-mascot-"]'),
          id,
        ).toHaveCount(0);
      }
    });

    test("the row form shows the bot's mascot for the bot's own tile", async ({
      page,
    }) => {
      await openFront(page, "row", "bot");

      await expect(page.getByTestId("bot-mascot-bot")).toHaveCount(1);
      await expect(page.getByTestId("thread-tab-mark")).toHaveCount(0);
    });
  });
}

test.describe("phone, the agent's tile", () => {
  test.use({
    viewport: { width: 390, height: 700 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("the row form shows the worker mark and no mascot", async ({ page }) => {
    await openFront(page, "row", "agent");

    await expect(page.getByTestId("worker-mark")).toHaveCount(1);
    await expect(page.locator('[data-testid^="bot-mascot-"]')).toHaveCount(0);
    await expect(page.getByTestId("thread-tab-mark")).toHaveCount(0);
  });
});

test.describe("desktop width", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the header form shows the thread mark and the bot's mascot, as before", async ({
    page,
  }) => {
    await openFront(page, "header", "thread-live");
    await expect(page.getByTestId("thread-tab-mark")).toHaveCount(1);
    await expect(page.locator('[data-testid^="bot-mascot-"]')).toHaveCount(0);

    await openFront(page, "header", "bot");
    await expect(page.getByTestId("bot-mascot-bot")).toHaveCount(1);
    await expect(page.getByTestId("thread-tab-mark")).toHaveCount(0);
  });
});
