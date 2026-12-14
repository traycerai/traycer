import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const CHIP_ROW = '[data-testid="chat-dock-chip-row"]';
const PILL = '[data-testid="chat-dock-compact-strip"]';
const PHONE_CHIP = "[data-dock-phone-chip]";
const WORKING_STATUS = '[data-testid="courier-working-status"]';
const DOCK = '[data-testid="chat-lower-dock"]';
const DOCK_FRAME = '[data-testid="chat-dock-frame"]';
const SWITCHER = '[data-testid="chat-dock-switcher"]';
const COMPOSER = "[data-composer-shell]";
const RECONNECTING = '[data-testid="chat-composer-reconnecting"]';

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

const right = (box: Box): number => box.x + box.width;
const bottom = (box: Box): number => box.y + box.height;

async function openDock(
  page: Page,
  params: Record<string, string>,
): Promise<void> {
  const query = new URLSearchParams({
    theme: "dark",
    doing: "thinking",
    ...params,
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator(COMPOSER)).toBeVisible();
  await expect(page.locator(PILL)).toBeVisible();
  await nextFrames(page, 4);
}

for (const width of [390, 360] as const) {
  test.describe(`phone single chip and switcher at ${String(width)}px`, () => {
    test.use({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });

    test("shows one chip chosen by urgency order (failed, then working, then activeAgents)", async ({
      page,
    }) => {
      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "3",
        chips: "many",
        view: "bots",
      });

      const pillButtons = page.locator(`${PILL} button[data-chat-dock-chip]`);
      await expect(pillButtons).toHaveCount(1);
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "failed",
      );
      await expect(pillButtons.first()).toHaveAttribute(
        "data-testid",
        "courier-failed-workers-chip",
      );
      await expect(page.locator(`${PILL} [data-chip-more]`)).toHaveText("+4");

      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "0",
        chips: "many",
        view: "bots",
      });

      await expect(pillButtons).toHaveCount(1);
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "working",
      );
      await expect(pillButtons.first()).toHaveAttribute(
        "data-testid",
        "courier-workers-chip",
      );
      await expect(page.locator(`${PILL} [data-chip-more]`)).toHaveText("+3");

      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "0",
        chips: "many",
        view: "detailed",
      });

      await expect(pillButtons).toHaveCount(1);
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "activeAgents",
      );
      await expect(pillButtons.first()).toHaveAttribute(
        "data-testid",
        "chat-dock-chip-activeAgents",
      );
      await expect(page.locator(`${PILL} [data-chip-more]`)).toHaveText("+3");
    });

    test("keeps one line with the status text left of the single chip", async ({
      page,
    }) => {
      await openDock(page, {
        working: "waiting",
        agents: "13",
        failed: "2",
        chips: "many",
        view: "bots",
      });

      await expect(
        page.locator(`${PILL} button[data-chat-dock-chip]`),
      ).toHaveCount(1);

      const line = await boxOf(page.locator(CHIP_ROW));
      const pill = await boxOf(page.locator(PILL));
      const status = await boxOf(page.locator(WORKING_STATUS));
      expect(line.height).toBeLessThanOrEqual(pill.height + 1);
      expect(right(status)).toBeLessThanOrEqual(pill.x + 0.5);
      expect(status.y).toBeLessThan(bottom(pill));
      expect(pill.y).toBeLessThan(bottom(status));
      expect(pill.x).toBeGreaterThanOrEqual(0);
      expect(right(pill)).toBeLessThanOrEqual(width + 0.5);
    });

    test("tapping the chip opens the switcher in the frame above the list, tabs swap in place, and tapping the chip closes it", async ({
      page,
    }) => {
      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "2",
        chips: "many",
        view: "bots",
      });

      const chip = page.locator(`${PHONE_CHIP} button`);
      await expect(chip).toHaveCount(1);
      await chip.click();
      await nextFrames(page, 4);

      const switcher = page.locator(SWITCHER);
      const failedList = page.locator('[data-worker-list="failed"]');
      await expect(switcher).toBeVisible();
      await expect(failedList).toBeVisible();

      const switcherInFrame = await page.evaluate(
        ([frameSelector, switcherSelector]) => {
          const frame = document.querySelector(frameSelector);
          const node = document.querySelector(switcherSelector);
          return frame !== null && node !== null && frame.contains(node);
        },
        [DOCK_FRAME, SWITCHER] as const,
      );
      expect(switcherInFrame).toBe(true);

      const switcherBox = await boxOf(switcher);
      const listBox = await boxOf(failedList);
      expect(bottom(switcherBox)).toBeLessThanOrEqual(listBox.y + 1);

      const filesTab = page.locator(
        '[data-testid="chat-dock-switcher-filesChanged"]',
      );
      await filesTab.click();
      await nextFrames(page, 4);

      await expect(filesTab).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.locator('[data-testid="chat-dock-switcher-failed"]'),
      ).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("[data-worker-list]")).toHaveCount(0);
      await expect(
        page.locator('[data-testid="chat-dock-attached-panel"]'),
      ).toHaveAttribute("data-dock-section", "filesChanged");

      await chip.click();
      await nextFrames(page, 4);

      await expect(switcher).toHaveCount(0);
      await expect(page.locator("[data-worker-list]")).toHaveCount(0);
      await expect(
        page.locator('[data-testid="chat-dock-attached-panel"]'),
      ).toHaveCount(0);
    });

    test("keeps both top corners of the message box rounded when the reconnecting notice sits under the one chip", async ({
      page,
    }) => {
      await openDock(page, {
        working: "agents",
        agents: "3",
        failed: "2",
        chips: "many",
        view: "bots",
        reconnecting: "1",
      });

      await expect(page.locator(RECONNECTING)).toBeVisible();
      await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
        "data-dock-phone-chip",
        "failed",
      );

      const radii = await page.locator(COMPOSER).evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          topLeft: style.borderTopLeftRadius,
          topRight: style.borderTopRightRadius,
        };
      });
      expect(radii.topLeft).not.toBe("0px");
      expect(radii.topRight).not.toBe("0px");
    });
  });
}

test.describe("phone single chip and switcher in short landscape 667x375", () => {
  test.use({ viewport: { width: 667, height: 375 }, deviceScaleFactor: 1 });

  test("keeps one width with the box, flush right chip, one line, and switcher inside the frame", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "2",
      chips: "many",
      view: "bots",
    });

    await expect(
      page.locator(`${PILL} button[data-chat-dock-chip]`),
    ).toHaveCount(1);
    await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
      "data-dock-phone-chip",
      "failed",
    );

    const column = await boxOf(page.locator(`${DOCK} > div`));
    const composer = await boxOf(page.locator(COMPOSER));
    const pill = await boxOf(page.locator(PILL));
    const line = await boxOf(page.locator(CHIP_ROW));

    expect(Math.abs(column.x - composer.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right(column) - right(composer))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right(pill) - right(composer))).toBeLessThanOrEqual(0.5);
    expect(line.height).toBeLessThanOrEqual(pill.height + 1);

    await page.locator(`${PHONE_CHIP} button`).click();
    await nextFrames(page, 4);

    await expect(page.locator(SWITCHER)).toBeVisible();
    const switcherInFrame = await page.evaluate(
      ([frameSelector, switcherSelector]) => {
        const frame = document.querySelector(frameSelector);
        const node = document.querySelector(switcherSelector);
        return frame !== null && node !== null && frame.contains(node);
      },
      [DOCK_FRAME, SWITCHER] as const,
    );
    expect(switcherInFrame).toBe(true);
  });
});
