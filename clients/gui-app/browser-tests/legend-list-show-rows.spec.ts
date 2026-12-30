import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The list builds its rows unseen (`opacity: 0`), measures and scrolls, and
// then shows them. What keeps a press off the unseen rows must not be handed
// down to the elements inside them: showing the rows would then style every
// one of them a second time. The library is patched for it
// (`patches/@legendapp%2Flist@3.10.0.patch`). The fixture is
// `src/__tests__/browser/legend-list-show-rows.tsx`.
//
// A list whose scroller goes where it is sent shows its rows before the next
// paint. The rows stay unseen while it stands elsewhere, so here it comes to
// rest a little short until a few frames have painted.

/** What a press at the middle of the list would have landed on in one frame. */
type Landing = "row" | "list" | "scroller" | "outside" | "chat-cover";

interface Opening {
  /** One entry for each frame in which the rows were built and unseen. */
  readonly unseen: Landing[];
  shown: boolean;
  /** The frames so far in which the rows were built and unseen. */
  frames: number;
}

declare global {
  interface Window {
    __setEndInset?: (pixels: number) => void;
    __setRows?: (count: number | null) => void;
    __opening?: Opening;
  }
}

const ROWS = 40;
/** How far short of its target a held scroller stands. */
const SHORT_PX = 20;
/** The unseen frames a held scroller gives. */
const UNSEEN_FRAMES = 3;

/** Every scroller stops short until the rows were unseen for some frames. Runs in the page. */
function stopShort({
  short,
  frames,
}: {
  readonly short: number;
  readonly frames: number;
}): void {
  const goTo: unknown = Reflect.get(Element.prototype, "scrollTo");
  if (typeof goTo !== "function") throw new Error("no scrollTo to hold");
  Element.prototype.scrollTo = function (
    this: Element,
    ...args: unknown[]
  ): void {
    const to = args.at(0);
    const held = (window.__opening?.frames ?? 0) < frames;
    if (!held || typeof to !== "object" || to === null) {
      Reflect.apply(goTo, this, args);
      return;
    }
    const top = Number(Reflect.get(to, "top") ?? this.scrollTop) - short;
    Reflect.apply(goTo, this, [{ ...to, top }]);
  };
}

/** The ways rows come to be built unseen. */
const WAYS = [
  { name: "a list that opens", before: null },
  { name: "a list that was emptied and is filled again", before: 0 },
] as const;

type Way = (typeof WAYS)[number];

async function openPage(page: Page, way: Way): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.addInitScript(stopShort, {
    short: SHORT_PX,
    frames: UNSEEN_FRAMES,
  });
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
  const opening: Opening = { unseen: [], shown: false, frames: 0 };
  window.__opening = opening;
  const landing = (list: Element): Landing => {
    const { left, top, width, height } = list.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    if (
      hit?.closest('[data-testid="chat-tile-preparing"]') &&
      list.closest('[data-testid="chat-tile"][inert]')
    ) {
      return "chat-cover";
    }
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
      if (!opening.shown) opening.frames += 1;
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

/** The list catches presses unless the chat is still behind its loading
 *  cover. The scroller itself would count as a scrollbar press. */
async function expectNoRowPressed(
  page: Page,
  target: "list" | "chat-cover",
): Promise<void> {
  const unseen = await page.evaluate(() => window.__opening?.unseen ?? []);
  expect(unseen.length).toBeGreaterThan(0);
  expect(unseen.filter((landing) => landing !== target)).toEqual([]);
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
      await expectNoRowPressed(page, "list");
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
// content box a stacking context would let presses through to unseen rows. The
// chat opens where the person had left it: one that follows its end sends the
// list there with a command of its own, and that shows the rows.
test("a press reaches no unseen row of a chat that opens", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.addInitScript(stopShort, {
    short: SHORT_PX,
    frames: UNSEEN_FRAMES,
  });
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=unfolded&uneven=60&held&leftAt=assistant:message-uneven-assistant-50-turn`,
  );
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await page.evaluate(() => window.__eyeProbe?.chooseView(true));
  // Leave the pointer still as the loading cover gives way to the rows.
  await page.getByTestId("chat-tile").hover();
  await page.evaluate(followRows, {
    listId: "chat-messages-scroll",
    press: true,
  });
  await page.evaluate(() => window.__eyeProbe?.answer());
  await rowsShown(page);
  await expectNoRowPressed(page, "chat-cover");
  await expect(page.getByTestId("chat-tile-preparing")).toHaveCount(0);
  const list = page.getByTestId("chat-messages-scroll");
  await expect(list.locator("[data-row-key]:hover")).toHaveCount(1);
});

test("a returning end inset adds its height once after a native clamp", async ({
  page,
}) => {
  await page.goto(fixture("legend-list-show-rows") + "?inset");
  await page.waitForFunction(() => !!window.__setRows);
  await page.evaluate((count) => window.__setRows?.(count), ROWS);
  const list = page.getByTestId("list");
  await list.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(page.locator('[data-row-key="row-39"]')).toBeVisible();
  await nextFrames(page, 3);
  await page.evaluate(() => window.__setEndInset?.(26));
  await list.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await nextFrames(page, 3);
  const positions = await list.evaluate((node) => {
    const inset = window.__setEndInset;
    if (!inset) throw new Error("Expected a mounted list");
    const start = node.scrollTop;
    // Force the browser to clamp without delivering the scroll event yet.
    inset(0);
    const clamped = node.scrollTop;
    inset(26);
    return [start - clamped, node.scrollTop - clamped];
  });
  expect(positions).toEqual([26, 26]);
});
