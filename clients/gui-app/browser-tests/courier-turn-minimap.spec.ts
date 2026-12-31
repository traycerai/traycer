import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The turn minimap in a bot's bubble view (fixture
// `src/__tests__/browser/courier-turn-minimap.tsx`: the real list under the
// bubble skin over thirty exchanges). On a desktop width the rail is on
// screen, hovering it opens the list of the person's messages, a pick brings
// that bubble into view and leaves the reader there, and scrolling moves the
// current marker. On a phone width no rail is drawn. In a wide reading column
// (fixture `courier-group-chat`) the rail's hit strip stays clear of the
// actions on a person's bubble. Layout, hit testing and scroll position, so a
// real browser.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const RAIL = '[data-testid="chat-turn-minimap"]';
const TICK = '[data-testid="chat-turn-minimap-tick"]';
const HIT_STRIP = '[data-testid="chat-turn-minimap-hit-strip"]';
const CONTROLS = '[role="group"][aria-label="Message minimap controls"]';
const CARD = '[data-testid="chat-turn-minimap-card"]';
const ROW = "[data-minimap-list-row]";
const EXCHANGES = 30;
/** An early person message, far above the reader at the end of the chat. */
const PICKED = 3;
const PICKED_ID = `message-${String(PICKED * 2)}`;
const PICKED_SELECTOR = `${SCROLLER} [data-message-id="${PICKED_ID}"]`;
const PICKED_TEXT = `Question ${String(PICKED)}:`;
/** About a second of frames, the reader's wait before judging where they are. */
const HOLD_FRAMES = 60;

async function openFixture(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-turn-minimap")}${query}`);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(
    page.getByText(`Question ${String(EXCHANGES - 1)}:`),
  ).toBeVisible();
  await nextFrames(page, 4);
}

async function inView(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(
    ([scroller, row]) => {
      const frame = document.querySelector(scroller)?.getBoundingClientRect();
      const box = document.querySelector(row)?.getBoundingClientRect();
      if (frame === undefined || box === undefined) return false;
      return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
    },
    [SCROLLER, selector],
  );
}

async function distanceFromEnd(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }, SCROLLER);
}

function activeTick(page: Page) {
  return page.locator(`${TICK}[data-active="true"]`);
}

test.describe("desktop 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  test("shows the rail, and hovering it lists each of the person's messages", async ({
    page,
  }, testInfo) => {
    await openFixture(page, "");
    await expect(page.locator("html")).toHaveClass(/(^|\s)dark(\s|$)/u);
    await expect(page.locator(RAIL)).toBeVisible();

    await page.locator(CONTROLS).hover();

    await expect(page.locator(CARD)).toBeVisible();
    await expect(page.locator(`${CARD} ${ROW}`)).toHaveCount(EXCHANGES);
    await expect(page.locator(`${CARD} ${ROW}`).first()).toContainText(
      "Question 0:",
    );
    await testInfo.attach("desktop-1280-dark-rail-open", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("picking an early entry lands that message in view and leaves the reader there", async ({
    page,
  }) => {
    await openFixture(page, "");
    await expect.poll(() => inView(page, PICKED_SELECTOR)).toBe(false);

    await page.locator(CONTROLS).hover();
    await page
      .locator(`${CARD} ${ROW}`)
      .filter({ hasText: PICKED_TEXT })
      .click();

    await expect.poll(() => inView(page, PICKED_SELECTOR)).toBe(true);
    await expect(activeTick(page)).toHaveAttribute(
      "data-message-id",
      PICKED_ID,
    );
    // Free scrolling, not following the end: the landing holds.
    await nextFrames(page, HOLD_FRAMES);
    expect(await inView(page, PICKED_SELECTOR)).toBe(true);
    expect(await distanceFromEnd(page)).toBeGreaterThan(400);
  });

  test("scrolling the transcript moves the current marker to the first and last message", async ({
    page,
  }) => {
    await openFixture(page, "");
    await expect(activeTick(page)).toHaveAttribute(
      "data-message-id",
      `message-${String((EXCHANGES - 1) * 2)}`,
    );

    await page.locator(SCROLLER).evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(activeTick(page)).toHaveAttribute(
      "data-message-id",
      "message-0",
    );
  });
});

test.describe("phone 390", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("draws no rail and no tick", async ({ page }) => {
    await openFixture(page, "");

    await expect(page.locator(RAIL)).toHaveCount(0);
    await expect(page.locator(TICK)).toHaveCount(0);
  });

  test("keeps the 1rem row gutter when no rail draws", async ({ page }) => {
    await openFixture(page, "");

    const { paddingRight, rootFontSize } = await page
      .locator(`${SCROLLER} [data-row-key]`)
      .first()
      .evaluate((node) => ({
        paddingRight: Number.parseFloat(getComputedStyle(node).paddingRight),
        rootFontSize: Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ),
      }));
    expect(Math.abs(paddingRight - rootFontSize)).toBeLessThanOrEqual(0.5);
  });
});

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function intersect(a: Box, b: Box): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

const READING_WIDTHS = [
  { name: "wide 1600", query: "?wrap=1&wide=1600" },
  { name: "comfortable", query: "?wrap=1" },
] as const;

const PERSON_BUBBLE = "[data-user-message-display] > [tabindex]";
const ACTION_BUTTONS = '[data-testid="courier-bubble-actions"] button';
const ACTION_LINE = '[data-testid="courier-bubble-line"]';

/** Aligns a person's message beside the minimap's hit strip. */
async function scrollBubbleToRail(page: Page): Promise<string> {
  const scroller = page.locator(SCROLLER);
  await scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight / 2;
  });
  await nextFrames(page, 4);
  const id = await page.evaluate(
    ([scrollerSelector, stripSelector, bubbleSelector]) => {
      const strip = document.querySelector(stripSelector);
      const node = document.querySelector(scrollerSelector);
      if (strip === null || !(node instanceof HTMLElement))
        throw new Error("no strip or scroller");
      const stripRect = strip.getBoundingClientRect();
      const targetBubbleTop = (stripRect.top + stripRect.bottom) / 2 + 3;
      let best: { id: string; top: number } | null = null;
      for (const row of node.querySelectorAll("[data-message-id]")) {
        const bubble = row.querySelector(bubbleSelector);
        const id = row.getAttribute("data-message-id");
        if (bubble === null || id === null) continue;
        const top = bubble.getBoundingClientRect().top;
        if (
          best === null ||
          Math.abs(top - targetBubbleTop) < Math.abs(best.top - targetBubbleTop)
        ) {
          best = { id, top };
        }
      }
      if (best === null) throw new Error("no person's bubble mounted");
      node.scrollTop += best.top - targetBubbleTop;
      return best.id;
    },
    [SCROLLER, HIT_STRIP, PERSON_BUBBLE],
  );
  await nextFrames(page, 8);
  return id;
}

test.describe("person bubble actions and the minimap rail, 1280", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const position of ["above", "beside"] as const) {
    for (const width of READING_WIDTHS) {
      test(`${width.name}: the rail's hit strip does not cover a message action ${position}`, async ({
        page,
      }) => {
        const placement = position === "beside" ? "&messageButtons=beside" : "";
        await page.goto(
          `${fixture("courier-group-chat")}${width.query}${placement}`,
        );
        await expect(page.locator(HIT_STRIP)).toBeAttached();
        await nextFrames(page, 4);
        const id = await scrollBubbleToRail(page);
        const row = page.locator(`${SCROLLER} [data-message-id="${id}"]`);

        await row.locator(PERSON_BUBBLE).hover();
        await expect(row.locator(ACTION_BUTTONS).first()).toBeVisible();
        await expect(row.locator(ACTION_LINE)).toHaveCSS("opacity", "1");

        const reading = await page.evaluate(
          ([
            stripSelector,
            rowSelector,
            bubbleSelector,
            buttonsSelector,
            lineSelector,
          ]) => {
            const box = (node: Element): Box => {
              const rect = node.getBoundingClientRect();
              return {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
              };
            };
            const strip = document.querySelector(stripSelector);
            const rowNode = document.querySelector(rowSelector);
            const bubble = rowNode?.querySelector(bubbleSelector) ?? null;
            const line = rowNode?.querySelector(lineSelector) ?? null;
            const buttons = [
              ...(rowNode?.querySelectorAll(buttonsSelector) ?? []),
            ];
            if (
              strip === null ||
              bubble === null ||
              line === null ||
              buttons.length === 0
            )
              throw new Error("no strip, bubble or actions");
            const rightmost = buttons.reduce((best, node) =>
              node.getBoundingClientRect().right >
              best.getBoundingClientRect().right
                ? node
                : best,
            );
            const rightmostBox = box(rightmost);
            const lineBox = box(line);
            const bubbleBox = box(bubble);
            const centreY = (rightmostBox.top + rightmostBox.bottom) / 2;
            const hit = (x: number): boolean => {
              const found = document.elementFromPoint(x, centreY);
              return found !== null && rightmost.contains(found);
            };
            return {
              strip: box(strip),
              line: lineBox,
              bubble: bubbleBox,
              buttons: buttons.map(box),
              hitAtCentre: hit((rightmostBox.left + rightmostBox.right) / 2),
              hitNearRightEdge: hit(rightmostBox.right - 2),
            };
          },
          [
            HIT_STRIP,
            `${SCROLLER} [data-message-id="${id}"]`,
            PERSON_BUBBLE,
            ACTION_BUTTONS,
            ACTION_LINE,
          ],
        );

        // The rail may overlap the actions' vertical span, but must not cover a key.
        expect(
          Math.min(reading.strip.bottom, reading.line.bottom) -
            Math.max(reading.strip.top, reading.line.top),
          "the actions overlap the rail vertically",
        ).toBeGreaterThan(0);
        if (position === "above") {
          expect(
            Math.abs(reading.line.bottom - reading.bubble.top - 13),
            "the pill straddles the bubble's top edge",
          ).toBeLessThanOrEqual(1);
        } else {
          expect(
            Math.abs(reading.line.left - reading.bubble.right - 6),
            "the bubble owns its side actions",
          ).toBeLessThanOrEqual(1);
        }
        for (const button of reading.buttons) {
          expect(intersect(reading.strip, button), "action button").toBe(false);
        }
        expect(reading.hitAtCentre, "centre of the rightmost button").toBe(
          true,
        );
        expect(reading.hitNearRightEdge, "2px inside its right edge").toBe(
          true,
        );
      });
    }
  }
});

const BUBBLES =
  "[data-courier-bubble], [data-user-message-display] > [data-courier-bubble-box]";
const NARROW_PANE_WIDTHS = [520, 640, 760] as const;
const LEFT_RAIL_CLASSIC_WIDTHS = [790, 800, 820, 830] as const;
const SWEEP_START = 900;
const SWEEP_END = 480;
const SWEEP_STEP = 6;
const SCROLLBAR_MODES = [
  { name: "overlay scrollbar", overlay: true },
  { name: "classic scrollbar", overlay: false },
] as const;

interface NarrowPaneGeometry {
  readonly paneWidth: number;
  readonly scrollbarWidth: number;
  readonly strip: Box | null;
  readonly ticks: readonly Box[];
  readonly bubbles: readonly Box[];
}

async function setRootWidth(page: Page, width: number): Promise<void> {
  await page.evaluate((nextWidth) => {
    const root = document.getElementById("root");
    if (!(root instanceof HTMLElement)) throw new Error("no #root");
    root.style.setProperty("width", `${String(nextWidth)}px`, "important");
  }, width);
}

interface RowGutters {
  readonly rootFontSize: number;
  readonly left: number;
  readonly right: number;
}

async function readRowGutters(page: Page): Promise<RowGutters> {
  return page.evaluate((scrollerSelector) => {
    const scroller = document.querySelector(scrollerSelector);
    const row = scroller?.querySelector("[data-row-key]") ?? null;
    if (!(scroller instanceof HTMLElement) || !(row instanceof HTMLElement)) {
      throw new Error("no scroller or row");
    }
    const scrollerRect = scroller.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const rowStyle = getComputedStyle(row);
    const rootFontSize = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    return {
      rootFontSize,
      left:
        rowRect.left -
        scrollerRect.left +
        Number.parseFloat(rowStyle.paddingLeft),
      right:
        scrollerRect.right -
        rowRect.right +
        Number.parseFloat(rowStyle.paddingRight),
    };
  }, SCROLLER);
}

async function openNarrowPane(
  page: Page,
  paneWidth: number,
  overlay: boolean,
  query: string,
): Promise<void> {
  await openFixture(page, query);
  await page.addStyleTag({
    content: [
      `#root{width:${String(paneWidth)}px !important}`,
      overlay ? `${SCROLLER}{scrollbar-width:none !important}` : "",
    ].join(""),
  });
  await nextFrames(page, 12);
}

async function readNarrowPaneGeometry(page: Page): Promise<NarrowPaneGeometry> {
  return page.evaluate(
    ([scrollerSelector, stripSelector, tickSelector, bubbleSelector]) => {
      const toBox = (node: Element): Box => {
        const rect = node.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        };
      };
      const scroller = document.querySelector(scrollerSelector);
      if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
      const stripNode = document.querySelector(stripSelector);
      const ticks = [...document.querySelectorAll(tickSelector)].map(toBox);
      const bubbles = [...scroller.querySelectorAll(bubbleSelector)].map(toBox);
      return {
        paneWidth: scroller.offsetWidth,
        scrollbarWidth: scroller.offsetWidth - scroller.clientWidth,
        strip: stripNode === null ? null : toBox(stripNode),
        ticks,
        bubbles,
      };
    },
    [SCROLLER, HIT_STRIP, TICK, BUBBLES],
  );
}

function assertRailClearOfBubbles(
  geometry: NarrowPaneGeometry,
  context: string,
): void {
  expect(
    geometry.bubbles.length,
    `${context}: bubbles mounted`,
  ).toBeGreaterThan(0);
  expect(geometry.ticks.length, `${context}: ticks drawn`).toBeGreaterThan(0);
  expect(geometry.strip, `${context}: hit strip present`).not.toBeNull();
  const strip = geometry.strip;
  if (strip === null) return;
  expect(
    strip.right - strip.left,
    `${context}: hit strip width`,
  ).toBeGreaterThan(0);
  // Playwright records each assertion as a step. Report the first collision
  // per pane instead of recording a passing step for every tick/bubble pair.
  expect(
    geometry.bubbles.find((bubble) => intersect(strip, bubble)),
    `${context}: hit strip overlaps bubble`,
  ).toBeUndefined();
  expect(
    geometry.ticks.find((tick) =>
      geometry.bubbles.some((bubble) => intersect(tick, bubble)),
    ),
    `${context}: tick overlaps bubble`,
  ).toBeUndefined();
}

test.describe("narrowed desktop pane, 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  for (const mode of SCROLLBAR_MODES) {
    for (const paneWidth of NARROW_PANE_WIDTHS) {
      test(`${mode.name}, pane ${String(paneWidth)}px: rail stays drawn and clear of bubbles`, async ({
        page,
      }) => {
        await openNarrowPane(page, paneWidth, mode.overlay, "?long=1");
        await expect(page.locator(RAIL)).toBeVisible();
        await expect(page.locator(TICK).first()).toBeVisible();

        const geometry = await readNarrowPaneGeometry(page);
        expect(geometry.paneWidth).toBe(paneWidth);
        if (mode.overlay) {
          expect(geometry.scrollbarWidth).toBe(0);
        }
        assertRailClearOfBubbles(
          geometry,
          `${mode.name} at ${String(paneWidth)}px`,
        );
      });
    }

    test(`${mode.name}: resize sweep from ${String(SWEEP_START)}px to ${String(SWEEP_END)}px stays clear of bubbles`, async ({
      page,
    }) => {
      await openNarrowPane(page, SWEEP_START, mode.overlay, "?long=1");
      await expect(page.locator(RAIL)).toBeVisible();

      for (
        let paneWidth = SWEEP_START;
        paneWidth >= SWEEP_END;
        paneWidth -= SWEEP_STEP
      ) {
        await setRootWidth(page, paneWidth);
        await nextFrames(page, 2);
        const geometry = await readNarrowPaneGeometry(page);
        expect(geometry.paneWidth).toBe(paneWidth);
        if (mode.overlay) {
          expect(geometry.scrollbarWidth).toBe(0);
        }
        assertRailClearOfBubbles(
          geometry,
          `${mode.name} sweep at ${String(paneWidth)}px`,
        );
      }
    });
  }

  test("overlay scrollbar: reserves the rail's room on the rail's side only, and centres wide panes", async ({
    page,
  }) => {
    await openNarrowPane(page, 640, true, "?long=1");
    await expect(page.locator(RAIL)).toBeVisible();

    const narrow = await readRowGutters(page);
    expect(Math.abs(narrow.left - narrow.rootFontSize)).toBeLessThanOrEqual(
      0.5,
    );
    expect(
      Math.abs(narrow.right - 2.25 * narrow.rootFontSize),
    ).toBeLessThanOrEqual(0.5);

    await setRootWidth(page, 1280);
    await nextFrames(page, 6);

    const wide = await readRowGutters(page);
    expect(Math.abs(wide.left - wide.right)).toBeLessThanOrEqual(1);
  });

  test("classic scrollbar, rail on the left: panes 790..830 keep strip and ticks clear of bubbles", async ({
    page,
  }) => {
    await openNarrowPane(
      page,
      LEFT_RAIL_CLASSIC_WIDTHS[0],
      false,
      "?long=1&side=left",
    );
    await expect(page.locator(RAIL)).toBeVisible();
    await expect(page.locator(TICK).first()).toBeVisible();

    const heightOverlap = (a: Box, b: Box): boolean =>
      a.top < b.bottom && b.top < a.bottom;

    for (const paneWidth of LEFT_RAIL_CLASSIC_WIDTHS) {
      await setRootWidth(page, paneWidth);
      await nextFrames(page, 4);

      const geometry = await readNarrowPaneGeometry(page);
      expect(geometry.paneWidth).toBe(paneWidth);
      expect(geometry.scrollbarWidth).toBeGreaterThan(0);
      const strip = geometry.strip;
      expect(strip).not.toBeNull();
      if (strip !== null) {
        expect(strip.left).toBeLessThan(paneWidth / 2);
        expect(
          geometry.bubbles.some((bubble) => heightOverlap(strip, bubble)),
        ).toBe(true);
      }
      assertRailClearOfBubbles(
        geometry,
        `left rail classic at ${String(paneWidth)}px`,
      );
    }
  });
});
