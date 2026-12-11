import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The task panel's rows on touch. An artifact row's "…" menu and a terminal
// row's actions are drawn only on hover with a mouse; on touch there is no
// hover, so they are shown (an unseen "…" over the row's time took the taps
// meant to open the artifact), the row's time stays clear of the "…", and a
// terminal row is finger-tall with Rename in its menu. The Artifacts footer
// and the empty Threads tab say "choose" and "tap" where a finger is, and
// "click" and "hover" with a mouse. Visibility, sizes and the media query are
// the claims, so a real browser with touch on (`pointer: coarse`).

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";

async function openPanel(
  page: Page,
  view: string,
  drawer: boolean,
): Promise<void> {
  await page.goto(
    `${fixture("task-panel-tabs")}?drawer=${drawer ? "1" : "0"}&view=${view}`,
  );
  await page.waitForFunction(
    () => document.querySelector("[data-testid^='task-panel-tab-']") !== null,
  );
  await nextFrames(page, 4);
}

function artifactMenu(page: Page): Locator {
  return page.getByRole("button", {
    name: "Artifact actions for Release plan",
  });
}

function opacityOf(target: Locator): Promise<number> {
  return target.evaluate((node) => Number(getComputedStyle(node).opacity));
}

function terminalRow(page: Page): Locator {
  return page.locator("[data-terminal-status='running']").first();
}

for (const width of [360, 390] as const) {
  test.describe(`touch phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 740 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("an artifact row's menu is shown, clear of the row's time", async ({
      page,
    }) => {
      await openPanel(page, "artifacts", true);
      await expect(artifactMenu(page)).toBeVisible();
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix7-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 300 },
        });
      }

      expect(await opacityOf(artifactMenu(page))).toBe(1);
      const row = page.locator(".group\\/artifact-row").first();
      const menu = await artifactMenu(page).boundingBox();
      const time = await row
        .getByText(/\d{1,2}:\d{2}\s?(AM|PM)/u)
        .first()
        .boundingBox();
      if (menu === null || time === null) throw new Error("no boxes");
      expect(time.x + time.width).toBeLessThanOrEqual(menu.x + 0.5);
    });

    test("a terminal row is 44px tall, its actions are shown and its menu offers Rename", async ({
      page,
    }) => {
      await openPanel(page, "open", true);
      await expect(terminalRow(page)).toBeVisible();
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix7-terminal-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 300 },
        });
      }

      const box = await terminalRow(page).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      const actions = terminalRow(page)
        .locator("xpath=..")
        .getByRole("button")
        .last();
      expect(await opacityOf(actions.locator("xpath=.."))).toBe(1);
      await actions.click();
      await expect(
        page.getByRole("menuitem", { name: /Rename/u }),
      ).toBeVisible();
    });
  });
}

test.describe("desktop column with a mouse", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("an artifact row's menu is hidden until the row is hovered", async ({
    page,
  }) => {
    await openPanel(page, "artifacts", false);
    const row = page.locator(".group\\/artifact-row").first();
    await expect(row).toBeVisible();

    expect(await opacityOf(artifactMenu(page))).toBe(0);
    await row.hover();
    await expect.poll(() => opacityOf(artifactMenu(page))).toBe(1);
  });

  test("a terminal row is 28px tall and its actions wait for hover", async ({
    page,
  }) => {
    await openPanel(page, "open", false);
    await expect(terminalRow(page)).toBeVisible();

    const box = await terminalRow(page).boundingBox();
    expect(Math.abs((box?.height ?? 0) - 28)).toBeLessThanOrEqual(1);
    const actions = terminalRow(page)
      .locator("xpath=..")
      .getByRole("button")
      .last();
    expect(await opacityOf(actions.locator("xpath=.."))).toBe(0);
    await terminalRow(page).hover();
    await expect
      .poll(async () => opacityOf(actions.locator("xpath=..")))
      .toBe(1);
  });
});
