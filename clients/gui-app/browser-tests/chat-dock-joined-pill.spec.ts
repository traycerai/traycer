import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { openQueue } from "./support/message-queue.ts";

const CHIP_ROW = '[data-testid="chat-dock-chip-row"]';
const PILL = '[data-testid="chat-dock-compact-strip"]';
const LINE_STATUS = '[data-testid="chat-dock-line-status"]';
const WORKING_STATUS = '[data-testid="courier-working-status"]';
const DOCK_FRAME = '[data-testid="chat-dock-frame"]';
const COMPOSER = "[data-composer-shell]";
const TRANSCRIPT = '[data-testid="lower-dock-transcript"]';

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

test.describe("joined chat dock pill at 1280px", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("one pill element contains every segment button on the line", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      failed: "1",
      chips: "many",
      view: "bots",
    });

    await expect(page.locator(PILL)).toHaveCount(1);
    await expect(page.locator(PILL)).toHaveAttribute(
      "data-dock-pill",
      "composer",
    );

    const reading = await page.evaluate(
      ([rowSelector, pillSelector]) => {
        const row = document.querySelector(rowSelector);
        const pill = document.querySelector(pillSelector);
        if (row === null || pill === null) {
          throw new Error("missing dock row or pill");
        }
        const buttons = [
          ...row.querySelectorAll<HTMLButtonElement>(
            "button[data-chat-dock-chip]",
          ),
        ];
        return {
          count: buttons.length,
          allInsidePill: buttons.every((button) => pill.contains(button)),
          allSegments: buttons.every((button) =>
            button.hasAttribute("data-chip-segment"),
          ),
        };
      },
      [CHIP_ROW, PILL] as const,
    );

    expect(reading.count).toBeGreaterThanOrEqual(4);
    expect(reading.allInsidePill).toBe(true);
    expect(reading.allSegments).toBe(true);
  });

  test("the pill joins the top-right corner of the message box with a 1px overlap and square corner", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
    });

    const pill = await boxOf(page.locator(PILL));
    const box = await boxOf(page.locator(COMPOSER));
    expect(Math.abs(right(pill) - right(box))).toBeLessThanOrEqual(1);
    expect(bottom(pill) - box.y).toBeGreaterThanOrEqual(0.5);
    expect(bottom(pill) - box.y).toBeLessThanOrEqual(1.5);

    const radii = await page.locator(COMPOSER).evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        topLeft: style.borderTopLeftRadius,
        topRight: style.borderTopRightRadius,
      };
    });
    expect(radii.topRight).toBe("0px");
    expect(radii.topLeft).not.toBe("0px");
  });

  test("the pill joins the top-right corner of the dock frame when the queue is open", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
      queue: "1",
    });
    await openQueue(page);

    await expect(page.locator(PILL)).toHaveAttribute("data-dock-pill", "frame");
    const pill = await boxOf(page.locator(PILL));
    const frame = await boxOf(page.locator(DOCK_FRAME));
    expect(Math.abs(right(pill) - right(frame))).toBeLessThanOrEqual(1);
    expect(bottom(pill) - frame.y).toBeGreaterThanOrEqual(0.5);
    expect(bottom(pill) - frame.y).toBeLessThanOrEqual(1.5);

    const topRightRadius = await page
      .locator(DOCK_FRAME)
      .evaluate((node) => getComputedStyle(node).borderTopRightRadius);
    expect(topRightRadius).toBe("0px");
  });

  test("the status text sits left of the pill on the same single line", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
    });

    await expect(page.locator(LINE_STATUS)).toBeVisible();
    const inSlot = await page.evaluate(
      ([slotSelector, statusSelector]) => {
        const slot = document.querySelector(slotSelector);
        const status = document.querySelector(statusSelector);
        return slot !== null && status !== null && slot.contains(status);
      },
      [LINE_STATUS, WORKING_STATUS] as const,
    );
    expect(inSlot).toBe(true);

    const status = await boxOf(page.locator(WORKING_STATUS));
    const pill = await boxOf(page.locator(PILL));
    const line = await boxOf(page.locator(CHIP_ROW));
    expect(right(status)).toBeLessThanOrEqual(pill.x + 0.5);
    expect(status.y).toBeLessThan(bottom(pill));
    expect(pill.y).toBeLessThan(bottom(status));
    expect(line.height).toBeLessThanOrEqual(pill.height + 1);
  });

  test("scrolled to the end, the last transcript row ends above the line, and scrolled up the band shields the transcript", async ({
    page,
  }) => {
    await openDock(page, {
      working: "none",
      chips: "many",
      view: "detailed",
    });

    await page.evaluate(() => {
      window.__lowerDock?.scrollTo("bottom");
    });
    await nextFrames(page, 3);

    const lastRow = await boxOf(page.locator("[data-transcript-line]").last());
    const line = await boxOf(page.locator(CHIP_ROW));
    const pill = await boxOf(page.locator(PILL));
    const box = await boxOf(page.locator(COMPOSER));
    expect(bottom(lastRow)).toBeLessThanOrEqual(line.y + 0.5);
    expect(Math.abs(right(pill) - right(box))).toBeLessThanOrEqual(1);

    await page.evaluate(() => {
      window.__lowerDock?.scrollTo("top");
    });
    await nextFrames(page, 3);

    const sampleY = Math.round(line.y + line.height / 2);
    const span = pill.x - line.x;
    expect(span).toBeGreaterThan(80);
    const sampleXs = [0.15, 0.35, 0.55, 0.75, 0.9].map((fraction) =>
      Math.round(line.x + span * fraction),
    );
    const hits = await page.evaluate(
      ([xs, y, transcriptSelector]) =>
        xs.map((x) => {
          const hit = document.elementFromPoint(x, y);
          return hit !== null && hit.closest(transcriptSelector) !== null;
        }),
      [sampleXs, sampleY, TRANSCRIPT] as const,
    );
    expect(hits).toEqual(sampleXs.map(() => false));
  });

  test("clicking a segment opens its list inside chat-dock-frame, and the worker list also opens inside the frame", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
    });

    const filesSegment = page.locator(
      '[data-testid="chat-dock-chip-filesChanged"]',
    );
    await filesSegment.click();
    await expect(filesSegment).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(PILL)).toHaveAttribute("data-dock-pill", "frame");

    const panel = page.locator('[data-testid="chat-dock-attached-panel-slot"]');
    await expect(panel).toBeVisible();
    await nextFrames(page, 4);

    const sectionInsideFrame = await page.evaluate(
      ([frameSelector, panelSelector]) => {
        const frame = document.querySelector(frameSelector);
        const node = document.querySelector(panelSelector);
        return frame !== null && node !== null && frame.contains(node);
      },
      [DOCK_FRAME, '[data-testid="chat-dock-attached-panel-slot"]'] as const,
    );
    expect(sectionInsideFrame).toBe(true);

    const line = await boxOf(page.locator(CHIP_ROW));
    const frame = await boxOf(page.locator(DOCK_FRAME));
    const box = await boxOf(page.locator(COMPOSER));
    expect(frame.y).toBeGreaterThanOrEqual(bottom(line) - 2);
    expect(bottom(frame)).toBeLessThanOrEqual(box.y + 2);

    await openDock(page, {
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
      list: "working",
    });
    const workersSegment = page.locator('[data-testid="courier-workers-chip"]');
    await expect(workersSegment).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(PILL)).toHaveAttribute("data-dock-pill", "frame");
    const workerList = page.locator('[data-worker-list="working"]');
    await expect(workerList).toBeVisible();

    const workerInsideFrame = await page.evaluate(
      ([frameSelector, listSelector]) => {
        const frame = document.querySelector(frameSelector);
        const node = document.querySelector(listSelector);
        return frame !== null && node !== null && frame.contains(node);
      },
      [DOCK_FRAME, '[data-worker-list="working"]'] as const,
    );
    expect(workerInsideFrame).toBe(true);
  });
});

for (const width of [390, 360] as const) {
  test.describe(`joined chat dock pill at phone width ${String(width)}px`, () => {
    test.use({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });

    test("the line never wraps to two lines", async ({ page }) => {
      await openDock(page, {
        working: "waiting",
        agents: "13",
        failed: "2",
        chips: "many",
        view: "bots",
      });

      const line = await boxOf(page.locator(CHIP_ROW));
      const pill = await boxOf(page.locator(PILL));
      const status = await boxOf(page.locator(WORKING_STATUS));
      expect(line.height).toBeLessThanOrEqual(pill.height + 1);
      expect(right(status)).toBeLessThanOrEqual(pill.x + 0.5);
      expect(pill.x).toBeGreaterThanOrEqual(0);
      expect(right(pill)).toBeLessThanOrEqual(width + 0.5);
    });
  });
}

test.describe("joined chat dock pill in short landscape at 667x375", () => {
  test.use({ viewport: { width: 667, height: 375 }, deviceScaleFactor: 1 });

  test("the line and the message box keep one width and the pill aligns to the box's right edge on one line", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
    });

    const line = await boxOf(page.locator(CHIP_ROW));
    const pill = await boxOf(page.locator(PILL));
    const box = await boxOf(page.locator(COMPOSER));
    expect(Math.abs(line.x - box.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right(line) - right(box))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right(pill) - right(box))).toBeLessThanOrEqual(0.5);
    expect(line.height).toBeLessThanOrEqual(pill.height + 1);
  });
});

test.describe("joined chat dock pill with composer reconnecting notice", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("the message box keeps both top corners rounded while the reconnecting notice stands between it and the pill", async ({
    page,
  }) => {
    await openDock(page, {
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
      reconnecting: "1",
    });

    await expect(
      page.locator('[data-testid="chat-composer-reconnecting"]'),
    ).toBeVisible();
    await expect(page.locator(PILL)).toBeVisible();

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

test.describe("joined pill status width at narrow sizes", () => {
  for (const width of [300, 360] as const) {
    test(`keeps 40px of status at ${String(width)}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openDock(page, {
        working: "agents",
        agents: "10",
        failed: "3",
        doing: "messagingThread",
        chips: "many",
        view: "bots",
      });
      const status = await boxOf(page.locator(WORKING_STATUS));
      const pill = await boxOf(page.locator(PILL));
      expect(status.width).toBeGreaterThanOrEqual(40);
      expect(right(status)).toBeLessThanOrEqual(pill.x + 0.5);
    });
  }
});

test.describe("the Goal pill in a narrow desktop pane", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  const NARROW_PANE = {
    working: "agents",
    agents: "3",
    failed: "1",
    chips: "many",
    view: "bots",
    pane: "560",
  } as const;

  /** Every pill on the line but the Goal's, by test id, at its drawn width. */
  async function otherPillWidths(page: Page): Promise<Record<string, number>> {
    return page.evaluate((pillSelector) => {
      const widths: Record<string, number> = {};
      for (const chip of document.querySelectorAll(
        `${pillSelector} [data-chat-dock-chip]`,
      )) {
        const id = chip.getAttribute("data-testid") ?? "";
        if (id === "chat-dock-chip-goal") continue;
        widths[id] = chip.getBoundingClientRect().width;
      }
      return widths;
    }, PILL);
  }

  async function assertGoalNarrowPane(page: Page, pane: string): Promise<void> {
    const base = { ...NARROW_PANE, pane };
    await openDock(page, base);
    const without = await otherPillWidths(page);

    await openDock(page, { ...base, goal: "1" });
    const beside = await otherPillWidths(page);

    expect(Object.keys(beside).sort()).toEqual(Object.keys(without).sort());
    for (const [id, width] of Object.entries(without)) {
      expect(Math.abs((beside[id] ?? 0) - width), id).toBeLessThanOrEqual(0.5);
    }

    const goal = page.getByTestId("chat-dock-chip-goal");
    await expect(goal.locator("[data-chip-count]")).toHaveText("Active");
    const fit = await goal.evaluate((chip) => {
      const icon = chip.querySelector("svg");
      const status = chip.querySelector("[data-chip-count]");
      const caption = chip.querySelector("[data-chip-caption]");
      if (icon === null || status === null || caption === null) {
        throw new Error("the Goal pill drew no icon, no status or no caption");
      }
      const style = getComputedStyle(chip);
      const padLeft = Number.parseFloat(style.paddingLeft) || 0;
      const padRight = Number.parseFloat(style.paddingRight) || 0;
      const gap = Number.parseFloat(style.columnGap) || 0;
      const chipRect = chip.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      const statusRect = status.getBoundingClientRect();
      return {
        statusClipped: status.scrollWidth > status.clientWidth + 1,
        captionClipped: caption.scrollWidth > caption.clientWidth + 1,
        iconLeftInset: iconRect.left - chipRect.left,
        iconStatusGap: statusRect.left - iconRect.right,
        statusRightInset: chipRect.right - statusRect.right,
        padLeft,
        padRight,
        gap,
      };
    });
    expect(fit.statusClipped).toBe(false);
    expect(fit.captionClipped).toBe(true);
    expect(fit.iconLeftInset).toBeGreaterThanOrEqual(fit.padLeft - 0.5);
    expect(fit.iconStatusGap).toBeGreaterThanOrEqual(fit.gap - 0.5);
    expect(fit.statusRightInset).toBeGreaterThanOrEqual(fit.padRight - 0.5);

    const line = await boxOf(page.locator(CHIP_ROW));
    const pill = await boxOf(page.locator(PILL));
    expect(line.height).toBeLessThanOrEqual(pill.height + 1);
  }

  test("truncates a long objective while every other pill keeps its width", async ({
    page,
  }) => {
    await assertGoalNarrowPane(page, NARROW_PANE.pane);
  });

  test("keeps status inside the Goal button and preserves pill-run scrolling at 320px", async ({
    page,
  }) => {
    await assertGoalNarrowPane(page, "320");

    const runScroll = await page
      .locator(`${PILL} [data-pill-run]`)
      .evaluate((node) => {
        const before = node.scrollLeft;
        node.scrollLeft = node.scrollWidth;
        const scrolled = node.scrollLeft > 0;
        node.scrollLeft = before;
        return {
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
          scrolled,
        };
      });
    expect(runScroll.scrollWidth).toBeGreaterThan(runScroll.clientWidth + 1);
    expect(runScroll.scrolled).toBe(true);
  });
});

test("the focused pill border takes the message box's focus tone", async ({
  page,
}) => {
  await openDock(page, {
    chips: "one",
    view: "detailed",
    working: "none",
    agents: "0",
    failed: "0",
  });
  await page.locator("[data-composer-editor]").click();
  const colors = await page.evaluate(
    ([pillSelector, boxSelector]) => {
      const pill = document.querySelector(pillSelector);
      const box = document.querySelector(boxSelector);
      if (pill === null || box === null) throw new Error("missing pill or box");
      if (!box.matches(":focus-within"))
        throw new Error("message box did not focus");
      const reference = document.createElement("div");
      reference.className = "border border-ring/30";
      box.append(reference);
      const referenceColor = getComputedStyle(reference).borderTopColor;
      reference.remove();
      return getComputedStyle(pill).borderTopColor === referenceColor;
    },
    [PILL, COMPOSER] as const,
  );
  expect(colors).toBe(true);
});

test("the joined pill follows the writing direction", async ({ page }) => {
  await openDock(page, { chips: "one", view: "detailed", working: "none" });
  await page.evaluate(() => {
    document.documentElement.dir = "rtl";
  });
  await nextFrames(page, 3);
  const pill = await boxOf(page.locator(PILL));
  const box = await boxOf(page.locator(COMPOSER));
  expect(Math.abs(pill.x - box.x)).toBeLessThanOrEqual(1);
  const radii = await page.locator(COMPOSER).evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      left: style.borderTopLeftRadius,
      right: style.borderTopRightRadius,
    };
  });
  expect(radii.left).toBe("0px");
  expect(radii.right).not.toBe("0px");

  await openDock(page, {
    chips: "many",
    view: "detailed",
    working: "none",
    queue: "1",
  });
  await openQueue(page);
  await page.evaluate(() => {
    document.documentElement.dir = "rtl";
  });
  await expect(page.locator(DOCK_FRAME)).toBeVisible();
  await expect(page.locator(PILL)).toBeVisible();
  const frameRadii = await page.locator(DOCK_FRAME).evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      left: style.borderTopLeftRadius,
      right: style.borderTopRightRadius,
    };
  });
  expect(frameRadii.left).toBe("0px");
  expect(frameRadii.right).not.toBe("0px");
});

test("the pill covers the focused box edge in short landscape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 667, height: 375 });
  await openDock(page, {
    chips: "one",
    view: "detailed",
    working: "none",
    agents: "0",
    failed: "0",
  });
  await page.locator("[data-composer-editor]").click();
  const visibleOverlap = await page.evaluate(
    ([pillSelector, boxSelector]) => {
      const pill = document.querySelector(pillSelector);
      const box = document.querySelector(boxSelector);
      if (pill === null || box === null) throw new Error("missing pill or box");
      const pillRect = pill.getBoundingClientRect();
      const boxTop = box.getBoundingClientRect().top;
      let visibleBottom = pillRect.bottom;
      let ancestor = pill.parentElement;
      while (ancestor !== null) {
        const style = getComputedStyle(ancestor);
        if (
          [style.overflowY, style.overflow].some((value) =>
            ["auto", "scroll", "hidden", "clip"].includes(value),
          )
        ) {
          visibleBottom = Math.min(
            visibleBottom,
            ancestor.getBoundingClientRect().bottom,
          );
        }
        ancestor = ancestor.parentElement;
      }
      return visibleBottom - boxTop;
    },
    [PILL, COMPOSER] as const,
  );
  expect(visibleOverlap).toBeGreaterThanOrEqual(0.5);
  expect(visibleOverlap).toBeLessThanOrEqual(1.5);
});
