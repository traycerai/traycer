import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const CHIP_ROW = '[data-testid="chat-dock-chip-row"]';
const PILL = '[data-testid="chat-dock-compact-strip"]';
const LINE_STATUS = '[data-testid="chat-dock-line-status"]';
const DOCK_FRAME = '[data-testid="chat-dock-frame"]';
const COMPOSER = "[data-composer-shell]";
const REQUESTS_CHIP = '[data-testid="chat-dock-requests-chip"]';
const REQUESTS_LIST = '[data-testid="open-requests-list"]';
const LEGACY_BAR = '[data-testid="open-requests-bar"]';
const PHONE_CHIP = "[data-dock-phone-chip]";
const SWITCHER = '[data-testid="chat-dock-switcher"]';

/**
 * Narrow desktop split-pane width where `root=18` with `failed=1`, `agents=3`,
 * `chips=many`, `requests=3` overflows with the words ("3 need you", pill ~428px)
 * and fits without scrolling once it falls back to dot + "3" (~363px <= ~387px).
 */
const NARROW_PANE_WIDTH = 540;
const NARROW_PANE_PARAMS = {
  working: "agents",
  agents: "3",
  failed: "1",
  chips: "many",
  view: "bots",
  root: "18",
} as const;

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
    requests: "3",
    ...params,
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator(COMPOSER)).toBeVisible();
  await expect(page.locator(PILL)).toBeVisible();
  await expect(page.locator(REQUESTS_CHIP)).toBeVisible();
  await nextFrames(page, 4);
}

test.describe("open requests chip in the dock pill at 1280px", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  for (const view of ["bots", "detailed"] as const) {
    for (const preset of ["compact", "default"] as const) {
      test(`shows words in the first pill segment, opens its 3-row list in the frame, and closes on Escape (${view}, ${preset})`, async ({
        page,
      }) => {
        await openDock(page, {
          working: "agents",
          agents: "3",
          chips: "many",
          view,
          preset,
        });

        await expect(page.locator(LEGACY_BAR)).toHaveCount(0);
        await expect(page.locator(PILL)).toHaveCount(1);
        await expect(page.locator(PILL)).toHaveAttribute(
          "data-words-shown",
          "",
        );

        const pillButtons = page.locator(`${PILL} button[data-chat-dock-chip]`);
        const chip = page.locator(REQUESTS_CHIP);
        await expect(pillButtons.first()).toHaveAttribute(
          "data-testid",
          "chat-dock-requests-chip",
        );
        await expect(chip).toHaveAttribute(
          "aria-label",
          "3 need you: 3 Questions",
        );
        await expect(chip.locator("[data-segment-words]")).toBeVisible();
        await expect(chip.locator("[data-segment-words]")).toHaveText(
          "3 need you",
        );
        await expect(chip.locator("[data-chip-count]")).toHaveCount(0);

        const pill = await boxOf(page.locator(PILL));
        const box = await boxOf(page.locator(COMPOSER));
        if (preset === "compact") {
          await expect(page.locator(PILL)).toHaveAttribute(
            "data-dock-pill",
            "composer",
          );
          expect(Math.abs(right(pill) - right(box))).toBeLessThanOrEqual(1);
          expect(bottom(pill) - box.y).toBeGreaterThanOrEqual(0.5);
          expect(bottom(pill) - box.y).toBeLessThanOrEqual(1.5);
        } else {
          await expect(page.locator(PILL)).toHaveAttribute(
            "data-dock-pill",
            "frame",
          );
          const frame = await boxOf(page.locator(DOCK_FRAME));
          expect(Math.abs(right(pill) - right(frame))).toBeLessThanOrEqual(1);
          expect(bottom(pill) - frame.y).toBeGreaterThanOrEqual(0.5);
          expect(bottom(pill) - frame.y).toBeLessThanOrEqual(1.5);
          expect(bottom(frame) - box.y).toBeGreaterThanOrEqual(0.5);
          expect(bottom(frame) - box.y).toBeLessThanOrEqual(1.5);
        }

        await chip.click();
        await expect(chip).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator(PILL)).toHaveAttribute(
          "data-dock-pill",
          "frame",
        );

        const list = page.locator(REQUESTS_LIST);
        await expect(list).toBeVisible();
        await nextFrames(page, 4);

        const listInFrame = await page.evaluate(
          ([frameSelector, listSelector]) => {
            const frame = document.querySelector(frameSelector);
            const node = document.querySelector(listSelector);
            return frame !== null && node !== null && frame.contains(node);
          },
          [DOCK_FRAME, REQUESTS_LIST] as const,
        );
        expect(listInFrame).toBe(true);

        const rows = list.locator("button").filter({ hasText: /^Question/ });
        await expect(rows).toHaveCount(3);

        await rows.first().focus();
        await page.keyboard.press("Escape");

        await expect(list).toHaveCount(0);
        await expect(chip).toHaveAttribute("aria-pressed", "false");
        await expect(chip).toBeFocused();
      });
    }
  }

  test("falls back from words to dot and count in a narrow desktop pane without scrolling or squeezing status", async ({
    page,
  }) => {
    await openDock(page, {
      ...NARROW_PANE_PARAMS,
      pane: String(NARROW_PANE_WIDTH),
    });

    const pill = page.locator(PILL);
    const chip = page.locator(REQUESTS_CHIP);
    await expect(pill).not.toHaveAttribute("data-words-shown");
    await expect(chip.locator("[data-segment-words]")).toHaveCount(0);
    await expect(chip.locator("[data-chip-count]")).toBeVisible();
    await expect(chip).toHaveAttribute("aria-label", "3 need you: 3 Questions");

    const geometry = await page.evaluate(
      ([pillSelector, statusSelector]) => {
        const pillNode = document.querySelector<HTMLElement>(pillSelector);
        const statusNode = document.querySelector<HTMLElement>(statusSelector);
        if (pillNode === null || statusNode === null) {
          throw new Error("missing pill or status node");
        }
        return {
          scrollWidth: pillNode.scrollWidth,
          clientWidth: pillNode.clientWidth,
          statusWidth: statusNode.getBoundingClientRect().width,
          statusMinWidth: Number.parseFloat(
            getComputedStyle(statusNode).minWidth,
          ),
        };
      },
      [PILL, LINE_STATUS] as const,
    );

    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.statusWidth).toBeGreaterThanOrEqual(
      geometry.statusMinWidth - 1,
    );
  });

  test("switches cleanly between words and count as the pane narrows and widens, without flapping", async ({
    page,
  }) => {
    await openDock(page, { ...NARROW_PANE_PARAMS });

    const pill = page.locator(PILL);
    const chip = page.locator(REQUESTS_CHIP);
    await expect(pill).toHaveAttribute("data-words-shown", "");
    await expect(chip.locator("[data-segment-words]")).toHaveText("3 need you");

    await page.evaluate((width) => {
      window.__lowerDock?.set({ pane: width });
    }, NARROW_PANE_WIDTH);
    await nextFrames(page, 4);
    await expect(pill).not.toHaveAttribute("data-words-shown");
    await expect(chip.locator("[data-segment-words]")).toHaveCount(0);
    await expect(chip.locator("[data-chip-count]")).toBeVisible();
    await expect(chip).toHaveAttribute("aria-label", "3 need you: 3 Questions");
    await nextFrames(page, 4);
    await expect(pill).not.toHaveAttribute("data-words-shown");

    await page.evaluate(() => {
      window.__lowerDock?.set({ pane: null });
    });
    await nextFrames(page, 4);
    await expect(pill).toHaveAttribute("data-words-shown", "");
    await expect(chip.locator("[data-segment-words]")).toHaveText("3 need you");
    await nextFrames(page, 4);
    await expect(pill).toHaveAttribute("data-words-shown", "");
  });

  test("in an agent chat with no other chips or workers, draws the chip alone with words right-aligned on the line", async ({
    page,
  }) => {
    await openDock(page, {
      chat: "agent",
      view: "detailed",
      chips: "none",
      working: "none",
    });

    await expect(page.locator(LEGACY_BAR)).toHaveCount(0);
    await expect(page.locator(PILL)).toHaveCount(1);
    await expect(page.locator(PILL)).toHaveAttribute(
      "data-dock-pill",
      "composer",
    );
    await expect(page.locator(PILL)).toHaveAttribute("data-words-shown", "");

    const pillButtons = page.locator(`${PILL} button[data-chat-dock-chip]`);
    await expect(pillButtons).toHaveCount(1);
    await expect(pillButtons.first()).toHaveAttribute(
      "data-testid",
      "chat-dock-requests-chip",
    );
    await expect(
      pillButtons.first().locator("[data-segment-words]"),
    ).toHaveText("3 need you");
    await expect(pillButtons.first().locator("[data-chip-count]")).toHaveCount(
      0,
    );

    const line = await boxOf(page.locator(CHIP_ROW));
    const pill = await boxOf(page.locator(PILL));
    const box = await boxOf(page.locator(COMPOSER));
    expect(Math.abs(right(pill) - right(line))).toBeLessThanOrEqual(1);
    expect(Math.abs(right(pill) - right(box))).toBeLessThanOrEqual(1);
    expect(bottom(pill) - box.y).toBeGreaterThanOrEqual(0.5);
    expect(bottom(pill) - box.y).toBeLessThanOrEqual(1.5);
  });
});

const PHONE_BASE_PARAMS = {
  phoneLayout: "1",
  working: "agents",
  agents: "3",
  chips: "many",
  view: "bots",
} as const;

/**
 * Narrow phone width at max text size (`root=20`) where the phone chip's
 * words ("3 need you" + "+4", ~152px) exceed `pillRoom` (~110px) and fall
 * back to dot + count + "+4" (~72px) without scrolling.
 */
const PHONE_FALLBACK_WIDTH = 280;

async function readLineGeometry(page: Page) {
  return page.evaluate(
    ([pillSelector, statusSelector]) => {
      const pillNode = document.querySelector<HTMLElement>(pillSelector);
      const statusNode = document.querySelector<HTMLElement>(statusSelector);
      if (pillNode === null || statusNode === null) {
        throw new Error("missing pill or status node");
      }
      return {
        scrollWidth: pillNode.scrollWidth,
        clientWidth: pillNode.clientWidth,
        statusWidth: statusNode.getBoundingClientRect().width,
        statusMinWidth: Number.parseFloat(
          getComputedStyle(statusNode).minWidth,
        ),
      };
    },
    [PILL, LINE_STATUS] as const,
  );
}

test.describe("open requests phone chip and switcher at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

  test("shows words and +N on the phone chip without scrolling, and opens the switcher with Needs you first", async ({
    page,
  }) => {
    await openDock(page, { ...PHONE_BASE_PARAMS });

    await expect(page.locator(LEGACY_BAR)).toHaveCount(0);
    await expect(page.locator(PILL)).toHaveAttribute("data-words-shown", "");
    await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
      "data-dock-phone-chip",
      "requests",
    );

    const chipButton = page.locator(`${PHONE_CHIP} button`);
    await expect(chipButton).toHaveCount(1);
    await expect(chipButton).toHaveAttribute(
      "data-testid",
      "chat-dock-requests-chip",
    );
    await expect(chipButton.locator("[data-segment-words]")).toBeVisible();
    await expect(chipButton.locator("[data-segment-words]")).toHaveText(
      "3 need you",
    );
    await expect(chipButton.locator("[data-chip-more]")).toHaveText("+4");
    await expect(chipButton.locator("[data-chip-count]")).toHaveCount(0);
    await expect(chipButton).toHaveAttribute(
      "aria-label",
      /^3 need you: 3 Questions; also /,
    );

    const geometry = await readLineGeometry(page);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.statusWidth).toBeGreaterThanOrEqual(
      geometry.statusMinWidth - 1,
    );

    await chipButton.click();
    await nextFrames(page, 4);

    const switcher = page.locator(SWITCHER);
    await expect(switcher).toBeVisible();
    await expect(page.locator(REQUESTS_LIST)).toBeVisible();

    const firstTab = switcher.getByRole("tab").first();
    await expect(firstTab).toContainText("Needs you");
    await expect(firstTab).toHaveAttribute("aria-selected", "true");
  });

  test("switches cleanly between words at 390px and count at the narrow phone fallback width, without flapping", async ({
    page,
  }) => {
    await openDock(page, { ...PHONE_BASE_PARAMS, root: "20" });

    const pill = page.locator(PILL);
    const chipButton = page.locator(`${PHONE_CHIP} button`);
    await expect(pill).toHaveAttribute("data-words-shown", "");
    await expect(chipButton.locator("[data-segment-words]")).toHaveText(
      "3 need you",
    );

    await page.setViewportSize({ width: PHONE_FALLBACK_WIDTH, height: 844 });
    await nextFrames(page, 4);
    await expect(pill).not.toHaveAttribute("data-words-shown");
    await expect(chipButton.locator("[data-segment-words]")).toHaveCount(0);
    await expect(chipButton.locator("[data-chip-count]")).toBeVisible();
    await expect(chipButton.locator("[data-chip-more]")).toHaveText("+4");
    await nextFrames(page, 4);
    await expect(pill).not.toHaveAttribute("data-words-shown");

    await page.setViewportSize({ width: 390, height: 844 });
    await nextFrames(page, 4);
    await expect(pill).toHaveAttribute("data-words-shown", "");
    await expect(chipButton.locator("[data-segment-words]")).toHaveText(
      "3 need you",
    );
    await nextFrames(page, 4);
    await expect(pill).toHaveAttribute("data-words-shown", "");
  });
});

test.describe("open requests phone chip at 360px", () => {
  test.use({ viewport: { width: 360, height: 844 }, deviceScaleFactor: 1 });

  test("keeps words and +N at the default text size without scrolling", async ({
    page,
  }) => {
    await openDock(page, { ...PHONE_BASE_PARAMS });

    const chipButton = page.locator(`${PHONE_CHIP} button`);
    await expect(page.locator(PILL)).toHaveAttribute("data-words-shown", "");
    await expect(chipButton.locator("[data-segment-words]")).toHaveText(
      "3 need you",
    );
    await expect(chipButton.locator("[data-chip-more]")).toHaveText("+4");
    await expect(chipButton.locator("[data-chip-count]")).toHaveCount(0);

    const geometry = await readLineGeometry(page);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.statusWidth).toBeGreaterThanOrEqual(
      geometry.statusMinWidth - 1,
    );
  });
});

test.describe("open requests phone chip fallback at narrow width and max text size", () => {
  test.use({
    viewport: { width: PHONE_FALLBACK_WIDTH, height: 844 },
    deviceScaleFactor: 1,
  });

  test("falls back to dot, count and +N without scrolling when root=20 overflows the line", async ({
    page,
  }) => {
    await openDock(page, { ...PHONE_BASE_PARAMS, root: "20" });

    const chipButton = page.locator(`${PHONE_CHIP} button`);
    await expect(page.locator(PILL)).not.toHaveAttribute("data-words-shown");
    await expect(chipButton.locator("[data-segment-words]")).toHaveCount(0);
    await expect(chipButton.locator("[data-chip-count]")).toBeVisible();
    await expect(chipButton.locator("[data-chip-more]")).toHaveText("+4");
    await expect(chipButton).toHaveAttribute(
      "aria-label",
      /^3 need you: 3 Questions; also /,
    );

    const geometry = await readLineGeometry(page);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.statusWidth).toBeGreaterThanOrEqual(
      geometry.statusMinWidth - 1,
    );
  });
});
