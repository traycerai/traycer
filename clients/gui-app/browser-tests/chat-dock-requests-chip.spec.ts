import { expect, test, type Locator, type Page } from "@playwright/test";

import { installFrameReader } from "./support/painted-frames.ts";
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
 * `chips=many`, `requests=3` overflows with the words ("3 need you") beside the
 * arrows and fits without scrolling once it falls back to dot + "3".
 */
const NARROW_PANE_WIDTH = 595;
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
  if (params.requests !== "0") {
    await expect(page.locator(REQUESTS_CHIP)).toBeVisible();
  }
  await nextFrames(page, 4);
}

test.describe("open requests chip in the dock pill at 1280px", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  for (const view of ["bots", "detailed"] as const) {
    for (const preset of ["compact", "detailed"] as const) {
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

    const geometry = await readLineGeometry(page);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.runScrollWidth).toBeLessThanOrEqual(
      geometry.runClientWidth + 1,
    );
    expect(geometry.statusWidth).toBeGreaterThanOrEqual(
      geometry.statusMinWidth - 1,
    );
  });

  test("paints the right words or count on the first frame at each new width", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
    });
    await openDock(page, { ...NARROW_PANE_PARAMS, pane: "700" });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await installFrameReader(page);
    for (const width of [NARROW_PANE_WIDTH, 700]) {
      const frames = await page.evaluate(
        async ({ width, pill }) => {
          const words = new Map<number, boolean>();
          const stop = window.__inEveryFrame((frame) => {
            const tile = document.querySelector(
              '[data-testid="lower-dock-tile"]',
            );
            if (tile?.getBoundingClientRect().width !== width) return;
            const strip = document.querySelector(pill);
            if (!strip) throw new Error("dock missing");
            words.set(frame, strip.hasAttribute("data-words-shown"));
          });
          window.__lowerDock?.set({ pane: width });
          for (let i = 0; i < 8; i += 1)
            await new Promise<void>((resolve) => {
              requestAnimationFrame(() => resolve());
            });
          stop();
          return [...words.values()];
        },
        { width, pill: PILL },
      );
      expect(frames.length).toBeGreaterThan(1);
      expect(new Set(frames)).toEqual(new Set([width === 700]));
    }
    expect(errors).toEqual([]);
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

  test.describe("reveal the stepped-to row when the list opens", () => {
    test.use({ viewport: { width: 1280, height: 600 }, deviceScaleFactor: 1 });

    test("stepping to a worker and then opening the words reveals its row without scrolling the page", async ({
      page,
    }) => {
      await openDock(page, {
        working: "agents",
        agents: "3",
        chips: "many",
        view: "bots",
        preset: "compact",
        pane: "700",
        root: "18",
        requests: "3",
        childRequests: "3",
      });

      const chip = page.locator(REQUESTS_CHIP);
      const nextButton = page.getByRole("button", { name: "Next request" });
      for (let step = 0; step < 6; step += 1) await nextButton.click();
      await expect(
        page.getByText(/6 of 6\. Permission for Builder/),
      ).toHaveCount(1);

      const scrollYBefore = await page.evaluate(() => window.scrollY);
      expect(scrollYBefore).toBe(0);
      await chip.click();

      const list = page.locator(REQUESTS_LIST);
      await expect(list).toBeVisible();
      const currentRow = list.locator(
        '[data-request-row][aria-current="true"]',
      );
      await expect(currentRow).toHaveCount(1);
      await expect(currentRow).toContainText("Builder");
      await nextFrames(page, 4);

      const overflows = await list.evaluate(
        (node) => node.scrollHeight > node.clientHeight,
      );
      expect(overflows).toBe(true);

      const [listBox, rowBox] = await Promise.all([
        boxOf(list),
        boxOf(currentRow),
      ]);
      expect(rowBox.y).toBeGreaterThanOrEqual(listBox.y - 1);
      expect(rowBox.y).toBeLessThan(bottom(listBox));
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });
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
 * At the largest text size (`root=20`) the phone chip's words, "+4" and two
 * 44px arrows fit beside the status text on the wide phone and not on the
 * narrow one, where the chip falls back to dot + count + "+4".
 */
const PHONE_WORDS_WIDTH = 430;
const PHONE_FALLBACK_WIDTH = 280;

async function readLineGeometry(page: Page) {
  return page.evaluate(
    ([pillSelector, statusSelector]) => {
      const pillNode = document.querySelector<HTMLElement>(pillSelector);
      const statusNode = document.querySelector<HTMLElement>(statusSelector);
      if (pillNode === null || statusNode === null) {
        throw new Error("missing pill or status node");
      }
      const runNode = pillNode.querySelector<HTMLElement>("[data-pill-run]");
      return {
        scrollWidth: pillNode.scrollWidth,
        clientWidth: pillNode.clientWidth,
        runScrollWidth: runNode?.scrollWidth ?? 0,
        runClientWidth: runNode?.clientWidth ?? 0,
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

    const chipButton = page.locator(`${PHONE_CHIP} ${REQUESTS_CHIP}`);
    await expect(
      page.locator(`${PHONE_CHIP} button[data-chat-dock-chip]`),
    ).toHaveCount(1);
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

  test("switches cleanly between words on a wide phone and count at the narrow phone fallback width, without flapping", async ({
    page,
  }) => {
    await page.setViewportSize({ width: PHONE_WORDS_WIDTH, height: 844 });
    await openDock(page, { ...PHONE_BASE_PARAMS, root: "20" });

    const pill = page.locator(PILL);
    const chipButton = page.locator(`${PHONE_CHIP} ${REQUESTS_CHIP}`);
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

    await page.setViewportSize({ width: PHONE_WORDS_WIDTH, height: 844 });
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

    const chipButton = page.locator(`${PHONE_CHIP} ${REQUESTS_CHIP}`);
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

    const chipButton = page.locator(`${PHONE_CHIP} ${REQUESTS_CHIP}`);
    await expect(page.locator(PILL)).not.toHaveAttribute("data-words-shown");
    await expect(chipButton.locator("[data-segment-words]")).toHaveCount(0);
    await expect(chipButton.locator("[data-chip-count]")).toBeVisible();
    await expect(chipButton.locator("[data-chip-more]")).toHaveText("+4");
    await expect(chipButton).toHaveAttribute(
      "aria-label",
      /^3 need you: 3 Questions; also /,
    );

    const [viewport, arrow] = await Promise.all([
      page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      })),
      boxOf(page.getByRole("button", { name: "Next request" })),
    ]);
    expect(viewport.scrollWidth).toBe(viewport.clientWidth);
    expect(right(arrow)).toBeLessThanOrEqual(viewport.clientWidth);

    const geometry = await readLineGeometry(page);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.statusWidth).toBeGreaterThanOrEqual(
      geometry.statusMinWidth - 1,
    );
  });
});

test.describe("review regressions: B1, B2, B3, B9, LATER", () => {
  test.describe("B1: 1px pane sweep across the words/count threshold never crashes or flaps", () => {
    test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

    test("B1: 638->637, and 700->400->700 stepping one pixel across the threshold, produce zero errors and at most one flip each way", async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on("pageerror", (error) => {
        pageErrors.push(error.message);
      });
      page.on("console", (msg) => {
        // A static asset the fixture page does not serve (its favicon) is
        // not what this sweep is about: React's own errors are.
        if (
          msg.type() === "error" &&
          !msg.text().startsWith("Failed to load resource")
        ) {
          consoleErrors.push(msg.text());
        }
      });

      await openDock(page, {
        ...NARROW_PANE_PARAMS,
        pane: "700",
      });
      await expect(page.locator(PILL)).toHaveAttribute("data-words-shown", "");

      // Exact repro from the review: wide -> the threshold -> one under.
      await page.evaluate(() => {
        window.__lowerDock?.set({ pane: 638 });
      });
      await nextFrames(page, 4);
      await page.evaluate(() => {
        window.__lowerDock?.set({ pane: 637 });
      });
      await nextFrames(page, 4);
      await expect(page.locator(PILL)).toBeVisible();

      // 700 -> 400 -> 700: one pixel at a time across the threshold (about
      // 637 here), in both directions, where a flap would show; coarse steps
      // for the rest of the way.
      await installFrameReader(page);
      const sweep = await page.evaluate(async (pillSelector) => {
        const coarseDown = [700, 690, 680, 670];
        const coarseLow = [560, 520, 480, 440, 400];
        const fineDown: number[] = [];
        for (let width = 669; width >= 604; width -= 1) fineDown.push(width);
        const downWidths = [...coarseDown, ...fineDown, ...coarseLow];
        const upWidths = [...downWidths].reverse();
        const raf = (): Promise<void> =>
          new Promise((resolve) => {
            requestAnimationFrame(() => resolve());
          });
        // The fixture schedules a React commit. Two animation callbacks can
        // both precede the first paint of the requested width. Sample that
        // first paint, even if the label is still wrong on it.
        const tile = document.querySelector('[data-testid="lower-dock-tile"]');
        let painted = { width: -1, present: false, words: false };
        const stop = window.__inEveryFrame(() => {
          const pill = document.querySelector(pillSelector);
          painted = {
            width: tile?.getBoundingClientRect().width ?? -1,
            present: pill !== null,
            words: pill?.hasAttribute("data-words-shown") === true,
          };
        });
        const sample = async (width: number) => {
          window.__lowerDock?.set({ pane: width });
          do {
            await raf();
          } while (painted.width !== width);
          return painted;
        };
        const down: Array<{
          width: number;
          present: boolean;
          words: boolean;
        }> = [];
        for (const width of downWidths) {
          down.push(await sample(width));
        }
        const up: Array<{
          width: number;
          present: boolean;
          words: boolean;
        }> = [];
        for (const width of upWidths) {
          up.push(await sample(width));
        }
        stop();
        return { down, up };
      }, PILL);

      const countFlips = (
        samples: ReadonlyArray<{ readonly words: boolean }>,
      ): number => {
        let flips = 0;
        for (let i = 1; i < samples.length; i += 1) {
          if (samples[i].words !== samples[i - 1].words) flips += 1;
        }
        return flips;
      };

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      expect(sweep.down.every((entry) => entry.present)).toBe(true);
      expect(sweep.up.every((entry) => entry.present)).toBe(true);
      expect(sweep.down[0].words).toBe(true);
      expect(sweep.down.at(-1)?.words).toBe(false);
      expect(sweep.up[0].words).toBe(false);
      expect(sweep.up.at(-1)?.words).toBe(true);
      expect(countFlips(sweep.down)).toBeLessThanOrEqual(1);
      expect(countFlips(sweep.up)).toBeLessThanOrEqual(1);
      // The switch happens inside the one-pixel window, so the window is
      // where a flap would have been seen.
      const flipWidth = (
        samples: ReadonlyArray<{
          readonly width: number;
          readonly words: boolean;
        }>,
      ): number | null => {
        for (let i = 1; i < samples.length; i += 1) {
          if (samples[i].words !== samples[i - 1].words)
            return samples[i].width;
        }
        return null;
      };
      for (const width of [flipWidth(sweep.down), flipWidth(sweep.up)]) {
        expect(width).not.toBeNull();
        expect(width).toBeGreaterThanOrEqual(604);
        expect(width).toBeLessThanOrEqual(669);
      }
    });
  });

  test.describe("B2: requests segment stays pinned in view when the other segments are scrolled", () => {
    test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

    for (const paneWidth of [400, 340] as const) {
      test(`B2: at ${String(paneWidth)}px pane with chips scrolled to the end, arriving requests stay inside the pill box`, async ({
        page,
      }) => {
        await openDock(page, {
          working: "agents",
          agents: "3",
          failed: "1",
          chips: "many",
          view: "bots",
          root: "18",
          requests: "0",
          pane: String(paneWidth),
        });

        await page.evaluate((pillSelector) => {
          const pill = document.querySelector<HTMLElement>(pillSelector);
          if (pill === null) throw new Error("missing pill");
          const scroller =
            pill.querySelector<HTMLElement>("[data-pill-run]") ?? pill;
          const buttons = [
            ...scroller.querySelectorAll<HTMLButtonElement>(
              "button[data-chat-dock-chip]",
            ),
          ];
          buttons.at(-1)?.focus();
          scroller.scrollLeft = scroller.scrollWidth;
        }, PILL);
        await nextFrames(page, 4);

        await page.evaluate(() => {
          window.__lowerDock?.set({ requests: 3 });
        });
        await expect(page.locator(REQUESTS_CHIP)).toBeVisible();
        await nextFrames(page, 4);

        const pillBox = await boxOf(page.locator(PILL));
        const chipBox = await boxOf(page.locator(REQUESTS_CHIP));
        expect(chipBox.x).toBeGreaterThanOrEqual(pillBox.x - 1);
        expect(right(chipBox)).toBeLessThanOrEqual(right(pillBox) + 1);
      });
    }
  });

  test.describe("B3: opening the list and picking a child's request keep chip, list, card and composer in the viewport", () => {
    for (const scenario of [
      { name: "Compact at 600px high", height: 600, preset: "compact" },
      { name: "Detailed at 650px high", height: 650, preset: "detailed" },
    ] as const) {
      test(`B3: ${scenario.name}`, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: scenario.height });
        await openDock(page, {
          working: "agents",
          agents: "3",
          chips: "many",
          view: "bots",
          preset: scenario.preset,
          pane: "700",
          root: "18",
          question: "1",
          requests: "3",
          childRequests: "2",
        });

        const chip = page.locator(REQUESTS_CHIP);
        await chip.click();
        const list = page.locator(REQUESTS_LIST);
        await expect(list).toBeVisible();
        await nextFrames(page, 4);

        const assertInViewport = async (shown: Locator) => {
          for (const locator of [chip, page.locator(COMPOSER), shown]) {
            const box = await boxOf(locator);
            expect(box.y).toBeGreaterThanOrEqual(0);
            expect(bottom(box)).toBeLessThanOrEqual(scenario.height);
          }
        };

        await assertInViewport(list);

        await list
          .getByRole("button", { name: /Builder/ })
          .first()
          .click();
        await expect(list).toHaveCount(0);
        const allow = page.getByRole("button", { name: "Allow once" });
        await expect(allow).toBeVisible();
        await nextFrames(page, 4);

        await assertInViewport(allow);
      });

      test(`B3b: a question arriving while the list is open (${scenario.name})`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1280, height: scenario.height });
        await openDock(page, {
          working: "agents",
          agents: "3",
          chips: "many",
          view: "bots",
          preset: scenario.preset,
          pane: "700",
          root: "18",
          requests: "3",
          childRequests: "2",
        });

        const chip = page.locator(REQUESTS_CHIP);
        await chip.click();
        const list = page.locator(REQUESTS_LIST);
        await expect(list).toBeVisible();
        await nextFrames(page, 4);

        await page.evaluate(() => {
          window.__lowerDock?.set({ question: true });
        });
        await expect(
          page.getByText("Which of these should the bot work on first?"),
        ).toBeVisible();
        await nextFrames(page, 4);

        const listHeader = list.getByText("Open requests", { exact: true });
        await expect
          .poll(
            async () => {
              const [chipBox, headerBox, composerBox] = await Promise.all([
                boxOf(chip),
                boxOf(listHeader),
                boxOf(page.locator(COMPOSER)),
              ]);
              return {
                chipInView: chipBox.y >= 0,
                headerInView: headerBox.y >= 0,
                composerInView: composerBox.y >= 0,
              };
            },
            { timeout: 2_000 },
          )
          .toEqual({
            chipInView: true,
            headerInView: true,
            composerInView: true,
          });
      });
    }
  });

  test.describe("B9 and LATER: phone landscape keyboard sheet handoff and scroll cap", () => {
    test.use({ viewport: { width: 852, height: 402 }, deviceScaleFactor: 1 });

    test("B9: closing the phone keyboard hands an open sheet over to the dock's open-requests-list", async ({
      page,
    }) => {
      await openDock(page, {
        ...PHONE_BASE_PARAMS,
        requests: "3",
      });

      const editor = page.locator("[data-composer-editor]").first();
      await editor.click();
      await page.evaluate(() => {
        window.__lowerDock?.setNativeKeyboard(true, 208);
      });

      const sheetChip = page.locator('[data-testid="open-requests-chip"]');
      await expect(sheetChip).toBeVisible();
      await nextFrames(page, 4);

      await sheetChip.click();
      await expect(
        page.locator('[data-testid="open-requests-sheet"]'),
      ).toBeVisible();
      await nextFrames(page, 4);

      await page.evaluate(() => {
        window.__lowerDock?.setNativeKeyboard(false, 0);
      });
      await nextFrames(page, 4);

      await expect(page.locator(REQUESTS_LIST)).toBeVisible();
    });

    test("LATER: with 9 own and 1 child request in landscape, the sheet's first row stays in the viewport", async ({
      page,
    }) => {
      await openDock(page, {
        ...PHONE_BASE_PARAMS,
        requests: "9",
        childRequests: "1",
      });

      const editor = page.locator("[data-composer-editor]").first();
      await editor.click();
      await page.evaluate(() => {
        window.__lowerDock?.setNativeKeyboard(true, 208);
      });

      const sheetChip = page.locator('[data-testid="open-requests-chip"]');
      await expect(sheetChip).toBeVisible();
      await nextFrames(page, 4);

      await sheetChip.click();
      const sheet = page.locator('[data-testid="open-requests-sheet"]');
      await expect(sheet).toBeVisible();
      await nextFrames(page, 4);

      const firstRowBox = await boxOf(sheet.locator("button").first());
      expect(firstRowBox.y).toBeGreaterThanOrEqual(0);
    });
  });
});
