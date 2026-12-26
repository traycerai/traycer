import { expect, test, type Page } from "@playwright/test";
import { readView, settle } from "./support/chat-scroll-oracle";
import {
  openAtRest,
  pointAtTranscript,
  restHydrated,
  wheel,
} from "./support/chat-scroll-windowed-line";
import { nextFrames } from "./support/fixtures";

/**
 * A reader parked part way down a long reply keeps the paragraph at the top of
 * the view where it was through each thing that lays the transcript out again.
 * The windowed line, with long turns drawn in parts; the second shape also
 * lowers the height cap, so the list holds a slice of the chat.
 */

const SHAPES = [
  { name: "long turns", query: "&shape=longTail" },
  {
    name: "long turns in a row slice",
    query: "&shape=longTail&heightCap=20000",
  },
];
const HELD_PX = 2;
const MAX_PARK_STEPS = 80;

interface Paragraph {
  readonly messageId: string;
  readonly text: string;
  /** Its top, down from the viewport's. */
  readonly top: number;
}

/** The first paragraph ending below the top of the view, in a row that starts
 *  at least 150px above it. */
function paragraphAtTop(page: Page, travel: number): Promise<Paragraph | null> {
  return page.evaluate((travelPx) => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (node === null) return null;
    const top = node.getBoundingClientRect().top;
    for (const paragraph of node.querySelectorAll<HTMLElement>("p, li")) {
      const rect = paragraph.getBoundingClientRect();
      if (rect.bottom <= top + 2 || rect.top > top + 100) continue;
      const row = paragraph.closest<HTMLElement>("[data-message-id]");
      const messageId = row?.dataset.messageId;
      if (row === null || messageId === undefined) continue;
      if (row.getBoundingClientRect().top > top - 150) continue;
      // The final paragraph can end just below the viewport edge. Keep
      // enough text in this same reply for the next reader movement.
      if (
        travelPx > 0 &&
        !Array.from(row.querySelectorAll("p, li")).some((part) => {
          const bounds = part.getBoundingClientRect();
          return (
            bounds.bottom > top + travelPx + 2 &&
            bounds.top <= top + travelPx + 100
          );
        })
      )
        continue;
      return { messageId, text: paragraph.textContent, top: rect.top - top };
    }
    return null;
  }, travel);
}

/** Where that paragraph stands now; null when it is not mounted. */
function topOf(page: Page, paragraph: Paragraph): Promise<number | null> {
  return page.evaluate(({ messageId, text }) => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (node === null) return null;
    const found = Array.from(
      node.querySelectorAll<HTMLElement>(
        `[data-message-id="${messageId}"] :is(p, li)`,
      ),
    ).find((candidate) => candidate.textContent === text);
    return found === undefined
      ? null
      : found.getBoundingClientRect().top - node.getBoundingClientRect().top;
  }, paragraph);
}

async function park(
  page: Page,
  query: string,
  travel: number,
): Promise<Paragraph> {
  await openAtRest(page, query);
  await pointAtTranscript(page);
  await wheel(page, [-2000, -2000], 2);
  for (let step = 0; step < MAX_PARK_STEPS; step += 1) {
    await restHydrated(page);
    // At least one small step: after a far wheel the chat can still hold the
    // place on the grey row that stood there before its message had loaded.
    if (step > 0 && (await paragraphAtTop(page, travel)) !== null) break;
    await wheel(page, [-170], 0);
    await nextFrames(page, 2);
  }
  await settle(page, 12);
  const paragraph = await paragraphAtTop(page, travel);
  if (paragraph === null) throw new Error("not parked inside a long reply");
  expect((await readView(page)).mode).toBe("free-scrolling");
  return paragraph;
}

async function expectHeld(page: Page, paragraph: Paragraph): Promise<void> {
  await restHydrated(page);
  await nextFrames(page, 20);
  const top = await topOf(page, paragraph);
  expect(
    top === null ? null : Math.round(top - paragraph.top),
    "how far the paragraph at the top moved (null: not mounted)",
  ).not.toBeNull();
  expect(Math.abs((top ?? 0) - paragraph.top)).toBeLessThanOrEqual(HELD_PX);
  expect((await readView(page)).mode).toBe("free-scrolling");
}

const EVENTS: ReadonlyArray<{
  readonly name: string;
  readonly run: (page: Page) => Promise<void>;
}> = [
  {
    name: "a narrower and then wider pane",
    run: async (page) => {
      await page.setViewportSize({ width: 600, height: 700 });
      await nextFrames(page, 30);
      await page.setViewportSize({ width: 900, height: 700 });
    },
  },
  {
    name: "a re-index into a narrower pane",
    run: async (page) => {
      await page.setViewportSize({ width: 600, height: 700 });
      await page.evaluate(() => window.__chatScrollProbe.reindex());
    },
  },
  {
    name: "a width change while the tile is hidden",
    run: async (page) => {
      await page.evaluate(() => window.__chatScrollProbe.hide("intact"));
      await page.setViewportSize({ width: 600, height: 700 });
      await nextFrames(page, 20);
      await page.evaluate(() => window.__chatScrollProbe.show());
    },
  },
  {
    name: "a remount",
    run: async (page) => {
      await page.evaluate(() => window.__chatScrollProbe.remountLater(true));
    },
  },
  // The pane is narrowed in the page, on <body>, so that its order against
  // the unmount is fixed.
  {
    name: "a remount into a pane narrowed in the task that unmounts it",
    run: async (page) => {
      await page.evaluate(() => {
        document.body.style.width = "600px";
        window.__chatScrollProbe.remountLater(true);
      });
    },
  },
  {
    name: "a remount into a pane narrowed while the tile is unmounted",
    run: async (page) => {
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const observer = new MutationObserver(() => {
              const mounted = document.querySelector(
                '[data-testid="chat-messages-scroll"]',
              );
              if (mounted !== null) return;
              observer.disconnect();
              document.body.style.width = "600px";
              resolve();
            });
            observer.observe(document.body, { childList: true, subtree: true });
            window.__chatScrollProbe.remountLater(true);
          }),
      );
    },
  },
];

/** Where the row holding that paragraph starts, down from the viewport's top;
 *  null when it is not mounted. */
function rowTopOf(page: Page, paragraph: Paragraph): Promise<number | null> {
  return page.evaluate((messageId) => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    const row = node?.querySelector(`[data-message-id="${messageId}"]`);
    return node === null || row === null || row === undefined
      ? null
      : row.getBoundingClientRect().top - node.getBoundingClientRect().top;
  }, paragraph.messageId);
}

for (const shape of SHAPES) {
  test.describe(shape.name, () => {
    test("a remount after the list held the paragraph through a narrowing keeps it where it was", async ({
      page,
    }) => {
      const paragraph = await park(page, shape.query, 0);
      const rowTop = await rowTopOf(page, paragraph);
      await page.setViewportSize({ width: 600, height: 700 });
      await nextFrames(page, 30);
      await expectHeld(page, paragraph);
      // The premise: the list held the paragraph by moving its row.
      const movedRowTop = await rowTopOf(page, paragraph);
      if (rowTop === null || movedRowTop === null) {
        throw new Error("the reading row is not mounted");
      }
      expect(Math.abs(movedRowTop - rowTop)).toBeGreaterThan(1);

      // It remounts into a third width.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const observer = new MutationObserver(() => {
              const mounted = document.querySelector(
                '[data-testid="chat-messages-scroll"]',
              );
              if (mounted !== null) return;
              observer.disconnect();
              document.body.style.width = "480px";
              resolve();
            });
            observer.observe(document.body, { childList: true, subtree: true });
            window.__chatScrollProbe.remountLater(true);
          }),
      );
      await nextFrames(page, 30);
      await expectHeld(page, paragraph);
    });

    for (const event of EVENTS) {
      test(`${event.name} leaves the paragraph at the top where it was`, async ({
        page,
      }) => {
        const paragraph = await park(page, shape.query, 0);
        await event.run(page);
        await nextFrames(page, 30);
        await expectHeld(page, paragraph);
      });
    }
  });
}

test("a following reader stays on the end through a narrower pane", async ({
  page,
}) => {
  await openAtRest(page, "&shape=longTail");
  await page.setViewportSize({ width: 600, height: 700 });
  await nextFrames(page, 30);
  const view = await settle(page, 12);
  expect(view.mode).toBe("following-end");
  expect(view.fromEnd).toBeLessThanOrEqual(1);
});

test("a re-index straight after the reader scrolls on keeps where they scrolled to", async ({
  page,
}) => {
  const travel = 60;
  const before = await park(page, "&shape=longTail", travel);
  const start = (await readView(page)).scrollTop;
  await wheel(page, [travel], 0);
  await page.waitForFunction((target) => {
    const node = document.querySelector('[data-testid="chat-messages-scroll"]');
    return node !== null && Math.abs(node.scrollTop - target) <= 1;
  }, start + travel);
  const paragraph = await paragraphAtTop(page, 0);
  if (paragraph === null) throw new Error("no paragraph after the scroll");
  expect(paragraph.messageId).toBe(before.messageId);
  await page.evaluate(() => window.__chatScrollProbe.reindex());
  await nextFrames(page, 30);
  await expectHeld(page, paragraph);
});

test("a delayed wheel leaves size changes to the list until the new reading point settles", async ({
  page,
}) => {
  const before = await park(page, "&shape=longTail", 0);
  const scroller = page.getByTestId("chat-messages-scroll");

  await scroller.evaluate((node) => {
    node.setAttribute("data-explicit-holds", "0");
    node.addEventListener("legend-list-reader-anchor-held", () => {
      const held = Number(node.getAttribute("data-explicit-holds"));
      node.setAttribute("data-explicit-holds", String(held + 1));
    });
    // Separate the input from its native movement, as a loaded browser can.
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    // A scrollend from before the new wheel's first movement cannot settle it.
    node.dispatchEvent(new Event("scrollend"));
  });
  await nextFrames(page, 4);

  const height = await scroller.evaluate((node) => node.scrollHeight);
  await scroller.evaluate((node, paragraph) => {
    const row = node.querySelector(
      `[data-message-id="${paragraph.messageId}"]`,
    );
    const body = row?.querySelector<HTMLElement>("p");
    if (!body) throw new Error("no paragraph above the reading point");
    body.style.paddingBottom = "80px";
  }, before);
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollHeight))
    .toBeGreaterThan(height);
  await expectHeld(page, before);
  await expect(scroller).toHaveAttribute("data-explicit-holds", "0");

  const moved = await scroller.evaluate((node) => {
    node.addEventListener(
      "legend-list-scroller-settled",
      () => node.setAttribute("data-wheel-settled", ""),
      { once: true },
    );
    node.scrollTop -= 40;
    return node.scrollTop;
  });
  await expect(scroller).toHaveAttribute("data-wheel-settled", "");
  expect((await readView(page)).scrollTop).toBe(moved);
  await nextFrames(page, 2);
  const after = await paragraphAtTop(page, 0);
  if (after === null) throw new Error("the wheel left no reading point");

  const settledHeight = await scroller.evaluate((node) => node.scrollHeight);
  await scroller.evaluate((node, paragraph) => {
    const row = node.querySelector(
      `[data-message-id="${paragraph.messageId}"]`,
    );
    const body = row?.querySelector<HTMLElement>("p");
    if (!body) throw new Error("no paragraph above the reading point");
    body.style.paddingBottom = "144px";
  }, after);
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollHeight))
    .toBeGreaterThan(settledHeight);
  await expectHeld(page, after);
  await expect
    .poll(async () =>
      Number(await scroller.getAttribute("data-explicit-holds")),
    )
    .toBeGreaterThan(0);
});
