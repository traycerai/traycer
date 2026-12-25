import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The list builds its rows unseen (`opacity: 0`), measures and scrolls, and
// then shows them. What keeps a press off the unseen rows must not be handed
// down to the elements inside them: showing the rows would then style every
// one of them a second time. The library is patched for it
// (`patches/@legendapp%2Flist@3.3.4.patch`). The fixture is
// `src/__tests__/browser/legend-list-show-rows.tsx`.

/** What a press at the middle of the list would have landed on in one frame. */
type Landing = "row" | "list" | "scroller" | "outside";

interface Opening {
  /** One entry for each frame in which the rows were built and unseen. */
  readonly unseen: Landing[];
  shown: boolean;
}

declare global {
  interface Window {
    __setRows?: (count: number | null) => void;
    __opening?: Opening;
  }
}

const ROWS = 40;

/** The ways rows come to be built unseen. */
const WAYS = [
  { name: "a list that opens", before: null },
  { name: "a list that was emptied and is filled again", before: 0 },
] as const;

type Way = (typeof WAYS)[number];

async function openPage(page: Page, way: Way): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(fixture("legend-list-show-rows"));
  await page.waitForFunction(() => window.__setRows !== undefined);
  if (way.before === null) return;
  await page.evaluate((count) => window.__setRows?.(count), ROWS);
  await expect(page.locator("[data-row-key='row-39']")).toBeVisible();
  await nextFrames(page, 10);
  await page.evaluate(() => window.__setRows?.(0));
  await expect(page.locator("[data-row-key]")).toHaveCount(0);
  await nextFrames(page, 10);
}

/**
 * Follows the rows of the list `listId`, frame by frame, until they are shown.
 * With `press`, each frame also asks what a press in the middle of the list
 * would land on. Runs in the page.
 */
function followRows({
  listId,
  press,
}: {
  readonly listId: string;
  readonly press: boolean;
}): void {
  const opening: Opening = { unseen: [], shown: false };
  window.__opening = opening;
  const landing = (list: Element): Landing => {
    const { left, top, width, height } = list.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    if (hit === null || !list.contains(hit)) return "outside";
    if (hit === list) return "scroller";
    return hit.closest("[data-row-key]") === null ? "list" : "row";
  };
  const tick = (): void => {
    const list = document.querySelector(`[data-testid="${listId}"]`);
    const rows = list
      ?.querySelector("[data-row-key]")
      ?.closest<HTMLElement>("[style*='opacity']");
    if (list && rows) {
      opening.shown = rows.style.opacity === "1";
      performance.mark(opening.shown ? "rows-shown" : "rows-unseen");
      if (!opening.shown && press) opening.unseen.push(landing(list));
    }
    if (!opening.shown) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function rowsShown(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__opening?.shown === true);
  await nextFrames(page, 10);
}

async function showRows(page: Page, press: boolean): Promise<void> {
  await page.evaluate(followRows, { listId: "list", press });
  await page.evaluate((count) => window.__setRows?.(count), ROWS);
  await rowsShown(page);
}

/** Every press on unseen rows landed inside the list and on none of its rows.
 *  Not on the scroller itself either: the chat takes a press on it for one on
 *  the scrollbar. */
async function expectNoRowPressed(page: Page): Promise<void> {
  const unseen = await page.evaluate(() => window.__opening?.unseen ?? []);
  expect(unseen.length).toBeGreaterThan(0);
  expect(unseen.filter((landing) => landing !== "list")).toEqual([]);
}

const traceEventSchema = z.object({
  name: z.string(),
  ts: z.number(),
  pid: z.number(),
  tid: z.number(),
  args: z.object({ elementCount: z.number().optional() }).optional(),
});

/** How many elements the browser styled in the frame that shows the rows. */
async function styledByShowing(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  const events: z.infer<typeof traceEventSchema>[] = [];
  cdp.on("Tracing.dataCollected", (message) => {
    for (const raw of message.value) {
      const parsed = traceEventSchema.safeParse(raw);
      if (parsed.success) events.push(parsed.data);
    }
  });
  const done = new Promise<void>((resolve) => {
    cdp.once("Tracing.tracingComplete", () => resolve());
  });
  await cdp.send("Tracing.start", {
    traceConfig: {
      includedCategories: ["devtools.timeline", "blink.user_timing"],
    },
    transferMode: "ReportEvents",
  });
  await showRows(page, false);
  await cdp.send("Tracing.end");
  await done;
  const unseen = events.filter((event) => event.name === "rows-unseen");
  const from = unseen.toSorted((a, b) => a.ts - b.ts).at(-1);
  if (from === undefined) throw new Error("no frame had its rows unseen");
  return events
    .filter(
      (event) =>
        event.name === "UpdateLayoutTree" &&
        event.pid === from.pid &&
        event.tid === from.tid &&
        event.ts >= from.ts,
    )
    .reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0);
}

for (const way of WAYS) {
  test.describe(way.name, () => {
    test("showing the rows does not style what is inside them again", async ({
      page,
    }) => {
      await openPage(page, way);
      const styled = await styledByShowing(page);
      const elements = await page.getByTestId("list").locator("*").count();
      expect(elements).toBeGreaterThan(400);
      expect(styled).toBeLessThan(elements / 5);
    });

    test("a press reaches no row while the rows are unseen", async ({
      page,
    }) => {
      await openPage(page, way);
      await showRows(page, true);
      await expectNoRowPressed(page);
    });

    test("a pointer that rests on the list is over a row once the rows are shown", async ({
      page,
    }) => {
      await openPage(page, way);
      await page.mouse.move(300, 350);
      await showRows(page, false);
      await expect(page.locator("[data-row-key]:hover")).toHaveCount(1);
      await page.mouse.down();
      await expect(page.locator("[data-row-key]:active")).toHaveCount(1);
      await page.mouse.up();
    });
  });
}

// The chat puts its own classes and styles on the list. One that made the
// content box a stacking context would let presses through to unseen rows.
test("a press reaches no unseen row of a chat that opens", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.addInitScript(followRows, {
    listId: "chat-messages-scroll",
    press: true,
  });
  await page.goto(`${fixture("chat-scroll-model")}?tail=200`);
  await rowsShown(page);
  await expectNoRowPressed(page);
});
