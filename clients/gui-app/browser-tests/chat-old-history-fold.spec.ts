import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames.ts";

// An old chat's fold, in the real `ChatMessages` list under the bubble view's
// skin (fixture: `src/__tests__/browser/chat-old-history-fold.tsx`). A bot
// made before bots in tasks is drawn classic, whole, while nothing has been
// sent since. Once the person writes again its host records the cut, and the
// old conversation folds into one block: the fold eases in where the old rows
// were, the reader at the bottom stays at the bottom, and pressing the block
// opens and closes the old rows. Claims about geometry and input, so a real
// browser; the rows themselves are the product's own.

declare global {
  interface Window {
    __foldProbe?: {
      readonly ready: true;
      readonly setOldHistory: (state: "unfolded" | "folded") => void;
      readonly reopen: (state: "unfolded" | "folded") => void;
      readonly setPaneVisible: (visible: boolean) => void;
    };
  }
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';

/** `after`: how many exchanges the person has had since her first message. */
async function openFixture(page: Page, after: number): Promise<void> {
  await page.goto(`${fixture("chat-old-history-fold")}?after=${String(after)}`);
  await page.waitForFunction(() => window.__foldProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await nextFrames(page, 3);
}

async function setOldHistory(
  page: Page,
  state: "unfolded" | "folded",
): Promise<void> {
  await page.evaluate((value) => {
    window.__foldProbe?.setOldHistory(value);
  }, state);
}

async function scrollTopOf(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollTop;
  }, SCROLLER);
}

/** How far the list is from its true end, in CSS pixels. */
async function distanceFromEnd(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }, SCROLLER);
}

/**
 * What a person waits for before pressing the fold: it eases in clipped and
 * moving (its box grows from nothing while the end-aligned chat shifts it up),
 * so a point measured sooner can land on its wrapper rather than its button.
 * Settled, not resolved: the product ends the ease on a timer that can cancel
 * a transition in its last moment, which rejects `finished`.
 */
async function foldHasSettled(page: Page): Promise<void> {
  await fold(page).evaluate(async (element) => {
    await Promise.allSettled(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished),
    );
  });
}

function oldAnswer(page: Page) {
  return page.getByText(/^Old answer \d+, written before/u);
}

const fold = (page: Page) => page.getByTestId("old-history-fold");

test("an old chat with nothing sent since draws its old answers, with no fold", async ({
  page,
}) => {
  await openFixture(page, 0);

  await expect(oldAnswer(page).first()).toBeVisible();
  await expect(fold(page)).toHaveCount(0);
  expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);
});

test("once its host records the cut, the old conversation folds into one block and the reader stays at the bottom", async ({
  page,
}) => {
  await openFixture(page, 0);

  await setOldHistory(page, "folded");

  await expect(fold(page)).toHaveCount(1);
  await expect(fold(page)).toContainText("Earlier conversation");
  await expect(oldAnswer(page)).toHaveCount(0);
  await expect(page.getByText("The new bubble reply")).toBeVisible();
  await nextFrames(page, 4);
  expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);
});

test("the fold stands at its full height and opacity from its first frame, with no CSS transition", async ({
  page,
}) => {
  await watchTheDivider(page);
  await openFixture(page, 0);

  await setOldHistory(page, "folded");

  await expect(fold(page)).toHaveCount(1);
  const transition = await fold(page).evaluate(
    (node) => getComputedStyle(node).transitionDuration,
  );
  expect(transition).toBe("0s");
  await nextFrames(page, 30);
  const { frames } = await motionRecord(page);
  const shown = frames.filter((frame) => frame.divider !== null);
  const rest = shown.at(-1);
  if (rest === undefined || rest.dividerHeight === null) {
    throw new Error("the fold was never sampled");
  }
  expect(rest.dividerHeight).toBeGreaterThan(20);
  for (const frame of shown) {
    expect(
      Math.abs((frame.dividerHeight ?? 0) - rest.dividerHeight),
    ).toBeLessThanOrEqual(0.5);
  }
  // Its own box is fully opaque from its first frame; its label fades itself
  // in, which is the arrival's animation and not a transition of the box.
  for (const frame of shown) expect(frame.dividerOpacity).toBe(1);
});

test("with reduced motion the fold is simply there, with no transition", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFixture(page, 0);

  await setOldHistory(page, "folded");

  await expect(fold(page)).toHaveCount(1);
  const motion = await fold(page).evaluate((node) => ({
    duration: getComputedStyle(node).transitionDuration,
    running: node.getAnimations().length,
  }));
  expect(motion.duration).toBe("0s");
  expect(motion.running).toBe(0);
});

test("pressing the fold opens the old answers and pressing it again closes them", async ({
  page,
}) => {
  await openFixture(page, 0);
  await setOldHistory(page, "folded");
  await expect(fold(page)).toHaveCount(1);
  await foldHasSettled(page);

  const toggle = fold(page).getByRole("button");
  const point = await centreOf(toggle);
  await page.mouse.click(point.x, point.y);
  await expect(toggle).toHaveAttribute("data-state", "open");
  await expect(oldAnswer(page).first()).toBeVisible();
  await expect(fold(page)).toHaveCount(1);

  // The reader stays at the bottom through the opening, so the fold is far
  // above: bring the top of the list back before pressing it.
  await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (node instanceof HTMLElement) node.scrollTop = 0;
  }, SCROLLER);
  await expect(fold(page)).toBeInViewport();
  await nextFrames(page, 3);
  const again = await centreOf(fold(page).getByRole("button"));
  await page.mouse.click(again.x, again.y);
  await expect(oldAnswer(page)).toHaveCount(0);
  await expect(fold(page)).toHaveCount(1);
});

const OLD_MESSAGE_TO_PERSON = "Old message to you, sent before bots in tasks.";

/**
 * What a person sees of a message drawn as plain text is the message alone:
 * the words the chat reads aloud and finds in. Its screen-reader label, "Sent
 * message", is also there, in the element only a screen reader gets.
 */
async function expectReadsAsPlainText(message: Locator): Promise<void> {
  await expect(message.locator("[data-spoken-text]")).toHaveText(
    OLD_MESSAGE_TO_PERSON,
  );
  await expect(message.locator(".sr-only")).toHaveText("Sent message");
}

test("an old message to the person reads as plain text in the classic view, with no card", async ({
  page,
}) => {
  await openFixture(page, 0);

  // The new bubble reply is a message to her too; it is the old one asked for.
  const message = page
    .getByTestId("person-message-text")
    .filter({ hasText: OLD_MESSAGE_TO_PERSON });
  await expect(message).toHaveCount(1);
  await expectReadsAsPlainText(message);
  await expect(page.getByText("Message to you", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: /Sent message/ })).toHaveCount(
    0,
  );
  await expect(fold(page)).toHaveCount(0);
});

test("inside the opened Earlier conversation the old message to the person reads as plain text", async ({
  page,
}) => {
  await openFixture(page, 0);
  await setOldHistory(page, "folded");
  await expect(fold(page)).toHaveCount(1);
  await foldHasSettled(page);
  // Folded, the old rows, and the message in them, are not drawn.
  await expect(page.getByText(OLD_MESSAGE_TO_PERSON)).toHaveCount(0);

  const toggle = fold(page).getByRole("button");
  const point = await centreOf(toggle);
  await page.mouse.click(point.x, point.y);
  await expect(toggle).toHaveAttribute("data-state", "open");

  const message = page
    .getByTestId("person-message-text")
    .filter({ hasText: OLD_MESSAGE_TO_PERSON });
  await expect(message).toBeVisible();
  await expectReadsAsPlainText(message);
  await expect(page.getByText("Message to you", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: /Sent message/ })).toHaveCount(
    0,
  );
});

/** The number in the first visible old answer, or in the new replies. */
async function visibleNumbers(
  page: Page,
  pattern: RegExp,
): Promise<readonly number[]> {
  const texts = await page.getByText(pattern).evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const box = node.getBoundingClientRect();
      const scroller = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      if (scroller === null) return [];
      const frame = scroller.getBoundingClientRect();
      return box.bottom > frame.top && box.top < frame.bottom
        ? [node.textContent]
        : [];
    }),
  );
  return texts.map((text) => Number(/\d+/u.exec(text)?.[0]));
}

/** Wheel until `reached` says the reader is where wanted. */
async function wheelUntil(
  page: Page,
  { delta, frames }: { readonly delta: number; readonly frames: number },
  reached: () => Promise<boolean>,
): Promise<void> {
  const frame = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(frame.x, frame.y);
  for (let step = 0; step < 120; step += 1) {
    if (await reached()) return;
    await page.mouse.wheel(0, delta);
    await nextFrames(page, frames);
  }
  throw new Error("the wheel never brought the reader there");
}

/** Wheel up from the bottom. */
async function wheelUpUntil(
  page: Page,
  reached: () => Promise<boolean>,
): Promise<void> {
  await wheelUntil(page, { delta: -260, frames: 2 }, reached);
}

const OLD_ANSWER = /^Old answer \d+, written before/u;
const NEW_REPLY = /^New reply \d+$/u;

test("a reader among the old answers is set down on the fold when it arrives, not among the new replies", async ({
  page,
}) => {
  await openFixture(page, 14);
  await wheelUpUntil(page, async () =>
    (await visibleNumbers(page, OLD_ANSWER)).some((n) => n >= 10 && n <= 13),
  );
  await nextFrames(page, 6);

  await setOldHistory(page, "folded");

  await expect(fold(page)).toHaveCount(1);
  await expect(fold(page)).toBeInViewport();
  await nextFrames(page, 6);
  const top = await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollTop;
  }, SCROLLER);
  expect(top).toBeLessThanOrEqual(2);
  // Nothing of the new conversation is what they are looking at.
  expect(await visibleNumbers(page, NEW_REPLY)).not.toContain(14);
});

test("a reader among the new replies stays on the same replies when the fold arrives", async ({
  page,
}) => {
  await openFixture(page, 14);
  await wheelUpUntil(page, async () =>
    (await visibleNumbers(page, NEW_REPLY)).some((n) => n <= 6),
  );
  await nextFrames(page, 6);
  const before = await visibleNumbers(page, NEW_REPLY);
  const marker = page.getByText(`New reply ${String(before[0])}`, {
    exact: true,
  });
  const markerBefore = await marker.boundingBox();
  if (markerBefore === null) throw new Error("the reply has no layout box");

  await setOldHistory(page, "folded");

  await expect(oldAnswer(page)).toHaveCount(0);
  await nextFrames(page, 20);
  const after = await visibleNumbers(page, NEW_REPLY);
  expect(after).toEqual(expect.arrayContaining([...before]));
  const markerAfter = await marker.boundingBox();
  if (markerAfter === null) throw new Error("the reply has no layout box");
  expect(Math.abs(markerAfter.y - markerBefore.y)).toBeLessThanOrEqual(40);
  await expect(fold(page)).toHaveCount(0);
});

/**
 * With the fold opened among new replies: up to the fold and open it.
 */
async function openFoldAmongNewReplies(page: Page): Promise<void> {
  await openFixture(page, 14);
  await setOldHistory(page, "folded");
  await wheelUpUntil(page, async () => {
    if ((await fold(page).count()) !== 1) return false;
    const box = await fold(page).boundingBox();
    return box !== null && box.y >= 0 && box.y + box.height <= 700;
  });
  await foldHasSettled(page);
  const toggle = await centreOf(fold(page).getByRole("button"));
  await page.mouse.click(toggle.x, toggle.y);
  await expect(oldAnswer(page).first()).toBeVisible();
}

/** Shorter than the viewport so consecutive wheels leave rows in common. */
const WHEEL_STEP = 480;

async function scrollToEnd(page: Page): Promise<void> {
  await wheelUntil(
    page,
    { delta: WHEEL_STEP, frames: 1 },
    async () => (await distanceFromEnd(page)) <= 1,
  );
}

/** Cross the cut into the new replies, then fling back through every old row. */
async function scrollAcrossTheCut(page: Page): Promise<void> {
  await scrollToEnd(page);
  await wheelUntil(
    page,
    { delta: -WHEEL_STEP, frames: 1 },
    async () => (await scrollTopOf(page)) <= 1,
  );
  await nextFrames(page, 6);
}

/**
 * Reads every painted frame from now until `finish`: how many had at least
 * three rows on screen, so a run that saw too few is not taken for clean, and
 * the first two rows of any frame whose boxes overlap.
 */
async function watchRowOverlaps(page: Page) {
  await installFrameReader(page);
  return page.evaluateHandle((selector) => {
    // A frame may be read more than once; the last reading is what it paints.
    const painted = new Map<
      number,
      { readonly rows: number; readonly overlap: string | null }
    >();
    const stop = window.__inEveryFrame((number) => {
      const scroller = document.querySelector(selector);
      if (scroller === null) throw new Error("no scroller");
      const frame = scroller.getBoundingClientRect();
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-row-key]")]
        .map((node) => ({
          key: node.dataset.rowKey ?? "",
          box: node.getBoundingClientRect(),
        }))
        .filter(
          ({ box }) =>
            box.height > 0 && box.bottom > frame.top && box.top < frame.bottom,
        )
        .sort((a, b) => a.box.top - b.box.top);
      let overlap: string | null = null;
      for (let index = 1; index < rows.length; index += 1) {
        const above = rows[index - 1];
        const below = rows[index];
        if (above.box.bottom - below.box.top > 1) {
          overlap = `${above.key} (to ${String(Math.round(above.box.bottom))}) over ${below.key} (from ${String(Math.round(below.box.top))})`;
          break;
        }
      }
      painted.set(number, { rows: rows.length, overlap });
    });
    const samples = () =>
      [...painted.values()].filter((each) => each.rows >= 3).length;
    return {
      samples,
      finish: () => {
        stop();
        const frames = [...painted.values()];
        return {
          samples: samples(),
          overlaps: frames.flatMap((each) =>
            each.overlap === null ? [] : [each.overlap],
          ),
        };
      },
    };
  }, SCROLLER);
}

interface FrameReading {
  readonly top: number;
  readonly fromEnd: number;
}

/**
 * The chat is opened again with its old conversation folded: the list mounts
 * anew under the same tab and reads the reading position saved before. Each
 * painted frame after the reopening is read, for the first frames' sake.
 */
async function reopenFolded(page: Page): Promise<readonly FrameReading[]> {
  return page.evaluate(async (selector) => {
    const readings: FrameReading[] = [];
    window.__foldProbe?.reopen("folded");
    for (let frame = 0; frame < 40; frame += 1) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
      const node = document.querySelector(selector);
      if (node instanceof HTMLElement) {
        readings.push({
          top: node.scrollTop,
          fromEnd: node.scrollHeight - node.scrollTop - node.clientHeight,
        });
      }
    }
    return readings;
  }, SCROLLER);
}

test("a reader among the old answers is set down on the fold when the chat reopens folded, not at the end", async ({
  page,
}) => {
  await openFixture(page, 14);
  await wheelUpUntil(page, async () =>
    (await visibleNumbers(page, OLD_ANSWER)).some((n) => n >= 10 && n <= 13),
  );
  // Let the reading position be saved.
  await nextFrames(page, 30);

  const readings = await reopenFolded(page);

  await expect(fold(page)).toBeInViewport();
  await nextFrames(page, 10);
  expect(await scrollTopOf(page)).toBeLessThanOrEqual(2);
  expect(await distanceFromEnd(page)).toBeGreaterThan(200);
  // The chat opens on the fold: no frame after the reopening paints the end
  // first, and the first frame painted is already the fold.
  expect(readings.length).toBeGreaterThan(0);
  expect(readings[0].top).toBeLessThanOrEqual(2);
  expect(readings.filter((reading) => reading.fromEnd <= 200)).toEqual([]);
});

test("a reader among the new replies keeps the same replies when the chat reopens folded", async ({
  page,
}) => {
  await openFixture(page, 14);
  await wheelUpUntil(page, async () =>
    (await visibleNumbers(page, NEW_REPLY)).some((n) => n <= 6),
  );
  await nextFrames(page, 30);
  const before = await visibleNumbers(page, NEW_REPLY);

  await reopenFolded(page);

  await expect(oldAnswer(page)).toHaveCount(0);
  await nextFrames(page, 10);
  expect(await visibleNumbers(page, NEW_REPLY)).toEqual(
    expect.arrayContaining([...before]),
  );
  expect(await scrollTopOf(page)).toBeGreaterThan(200);
});

test("scrolling across the opened old rows and the cut draws every row clear of the others", async ({
  page,
}) => {
  await openFoldAmongNewReplies(page);
  const watched = await watchRowOverlaps(page);
  await scrollAcrossTheCut(page);
  await scrollToEnd(page);
  // Always watch the full fling in both directions. If the browser painted
  // fewer frames between wheels, take only the extra readings we need on
  // the slower climb, stopping at the top even if the reader missed frames.
  await wheelUntil(
    page,
    { delta: -320, frames: 5 },
    async () =>
      (await watched.evaluate((watch) => watch.samples())) > 200 ||
      (await scrollTopOf(page)) <= 1,
  );
  await nextFrames(page, 6);
  const { samples, overlaps } = await watched.evaluate((watch) =>
    watch.finish(),
  );

  expect(samples).toBeGreaterThan(200);
  expect(overlaps).toEqual([]);
});

/** How many rows of each item type the list has measured, from its own state. */
async function measuredRowsByType(
  page: Page,
): Promise<Readonly<Record<string, number>>> {
  return page.evaluate(() => {
    const row = document.querySelector(
      '[data-testid="chat-messages-scroll"] [data-row-key]',
    );
    if (row === null) throw new Error("no row is mounted");
    const key = Object.keys(row).find((name) =>
      name.startsWith("__reactFiber$"),
    );
    if (key === undefined) throw new Error("the row has no fiber");
    // The committed list context carries its `values` map and its `state`,
    // whose `averageSizes` hold, per item type, how many rows were measured.
    interface LiveContext {
      values?: unknown;
      state?: {
        averageSizes?: Record<string, { num?: unknown } | null | undefined>;
      };
    }
    interface FiberLike {
      return: FiberLike | null;
      memoizedProps?: { value?: { live?: LiveContext } };
    }
    const isFiber = (value: unknown): value is FiberLike =>
      typeof value === "object" && value !== null && "return" in value;
    const raw: unknown = Reflect.get(row, key);
    let fiber: FiberLike | null = isFiber(raw) ? raw : null;
    while (fiber !== null) {
      const context = fiber.memoizedProps?.value?.live;
      const averageSizes = context?.state?.averageSizes;
      if (context?.values instanceof Map && averageSizes !== undefined) {
        const counts: Record<string, number> = {};
        for (const [type, entry] of Object.entries(averageSizes)) {
          const measured = entry?.num;
          if (typeof measured === "number") counts[type] = measured;
        }
        return counts;
      }
      fiber = fiber.return;
    }
    throw new Error("the list's state was not found");
  });
}

test("an old row and a bubble never share a measured height in the list", async ({
  page,
}) => {
  await openFoldAmongNewReplies(page);
  await scrollAcrossTheCut(page);
  const counts = await measuredRowsByType(page);

  // The new conversation is fifteen questions and fifteen replies. The old
  // rows, drawn classic, are measured under their own types: were they
  // pooled with the bubbles, a bubble type would have counted more than the
  // bubbles there are, and estimates for rows not yet measured would blend
  // two drawings.
  const bubbleTypes = Object.entries(counts).filter(
    ([type]) => !type.startsWith("old:") && type !== "old-history-fold",
  );
  for (const [type, measured] of bubbleTypes) {
    expect(measured, type).toBeLessThanOrEqual(15);
  }
  const oldTypes = Object.entries(counts).filter(([type]) =>
    type.startsWith("old:"),
  );
  expect(oldTypes.length).toBeGreaterThan(0);
  expect(
    oldTypes.reduce((sum, [, measured]) => sum + measured, 0),
  ).toBeGreaterThan(20);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 } });

  test("the fold fits the screen and the reader stays at the bottom", async ({
    page,
  }) => {
    await openFixture(page, 0);

    await setOldHistory(page, "folded");

    await expect(fold(page)).toHaveCount(1);
    await foldHasSettled(page);
    const box = await fold(page).boundingBox();
    if (box === null) throw new Error("the fold has no layout box");
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);

    const point = await centreOf(fold(page).getByRole("button"));
    await page.mouse.click(point.x, point.y);
    await expect(oldAnswer(page).first()).toBeVisible();
  });
});

const REPLY_ROW = '[data-message-id="assistant:turn-81"]';

/**
 * The list re-seats its rows when it comes to rest, and its scroll node carries
 * this attribute while a re-seat waits for that.
 */
const REST_WAIT_ATTRIBUTE = "data-row-slice-rest-wait";

async function waitForListAtRest(page: Page): Promise<void> {
  await nextFrames(page, 2);
  await page.waitForFunction(
    ({ selector, attribute }) =>
      document.querySelector(selector)?.hasAttribute(attribute) === false,
    { selector: SCROLLER, attribute: REST_WAIT_ATTRIBUTE },
  );
  await nextFrames(page, 2);
}

for (const [label, viewport] of [
  ["desktop", { width: 1100, height: 760 }],
  ["phone 390", { width: 390, height: 780 }],
] as const) {
  test.describe(`the divider, ${label}`, () => {
    test.use({ viewport });

    test("sits in the centre of the reading column, its rules out to the column's edges", async ({
      page,
    }) => {
      await openFixture(page, 3);
      await setOldHistory(page, "folded");
      await expect(fold(page)).toHaveCount(1);
      await foldHasSettled(page);
      await waitForListAtRest(page);

      const geometry = await page.evaluate(
        ({ row, selector }) => {
          const reply = document.querySelector(row);
          const divider = document.querySelector(selector);
          const button = divider?.querySelector("button");
          if (reply === null || !divider || !button) {
            throw new Error("the reply row or the divider is missing");
          }
          const column = reply.getBoundingClientRect();
          // The column's content box: the row has 1rem of padding a side.
          const left = column.left + 16;
          const right = column.right - 16;
          const rules = [...divider.querySelectorAll("[aria-hidden='true']")]
            .filter((node) => node.classList.contains("h-px"))
            .map((node) => node.getBoundingClientRect());
          const box = button.getBoundingClientRect();
          return {
            columnCentre: (left + right) / 2,
            buttonCentre: box.left + box.width / 2,
            ruleStart: Math.min(...rules.map((rule) => rule.left)),
            ruleEnd: Math.max(...rules.map((rule) => rule.right)),
            left,
            right,
            rules: rules.length,
          };
        },
        { row: REPLY_ROW, selector: '[data-testid="old-history-fold"]' },
      );

      expect(geometry.rules).toBe(2);
      expect(
        Math.abs(geometry.buttonCentre - geometry.columnCentre),
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(geometry.ruleStart - geometry.left)).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(geometry.ruleEnd - geometry.right)).toBeLessThanOrEqual(
        1,
      );
    });

    test("is a button named for the earlier conversation and its 80 messages", async ({
      page,
    }) => {
      await openFixture(page, 3);
      await setOldHistory(page, "folded");

      await expect(
        page.getByRole("button", {
          name: "Earlier conversation, 80 messages",
          exact: true,
        }),
      ).toBeVisible();
    });
  });
}

// The fold's arrival, seen on the divider: its rules draw out from the label
// and the label settles in, all on its own parts and inside its own box. Only
// when the divider is drawn as the fold arrives; opened, closed, reopened or
// scrolled to, it is simply there.

interface PartAnimation {
  readonly at: number;
  readonly part: "rule" | "label";
  readonly keyframes: string;
}

interface ArrivalFrame {
  readonly at: number;
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly divider: number | null;
  readonly her: number | null;
  readonly reply: number | null;
  readonly dividerHeight: number | null;
  /** The divider's and its label's computed opacity. */
  readonly dividerOpacity: number | null;
  readonly labelOpacity: number | null;
  /** Animations and transitions running on the divider or anything in it. */
  readonly dividerAnimations: number;
}

declare global {
  interface Window {
    __motion?: {
      readonly animations: PartAnimation[];
      readonly frames: ArrivalFrame[];
      readonly listeners: () => number;
    };
  }
}

const CONTAINER = '[data-testid="chat-transcript-container"]';
const DIVIDER = '[data-testid="old-history-fold"]';

/**
 * Before the page's own scripts: records every `animate` call on the
 * divider's rules and label, counts the listeners on the transcript container,
 * and samples the list's geometry every frame.
 */
async function watchTheDivider(page: Page): Promise<void> {
  await page.addInitScript(
    ({ container, divider, scroller }) => {
      const animations: PartAnimation[] = [];
      const frames: ArrivalFrame[] = [];
      const live = new Set<string>();
      const ids = new WeakMap<object, number>();
      let nextId = 0;
      const idOf = (listener: unknown): number => {
        if (typeof listener !== "object" && typeof listener !== "function") {
          return 0;
        }
        if (listener === null) return 0;
        const known = ids.get(listener);
        if (known !== undefined) return known;
        nextId += 1;
        ids.set(listener, nextId);
        return nextId;
      };
      const keyOf = (
        type: string,
        listener: unknown,
        options: unknown,
      ): string => {
        const capture =
          options === true ||
          (typeof options === "object" &&
            options !== null &&
            Reflect.get(options, "capture") === true);
        return `${type}:${String(idOf(listener))}:${String(capture)}`;
      };
      const wrap = (method: "addEventListener" | "removeEventListener") => {
        const original: unknown = Reflect.get(EventTarget.prototype, method);
        if (typeof original !== "function") return;
        Reflect.set(
          EventTarget.prototype,
          method,
          function (
            this: EventTarget,
            type: string,
            listener: unknown,
            options: unknown,
          ): unknown {
            if (this instanceof Element && this.matches(container)) {
              const key = keyOf(type, listener, options);
              if (method === "addEventListener") live.add(key);
              else live.delete(key);
            }
            const result: unknown = Reflect.apply(original, this, [
              type,
              listener,
              options,
            ]);
            return result;
          },
        );
      };
      wrap("addEventListener");
      wrap("removeEventListener");
      const animate: unknown = Reflect.get(Element.prototype, "animate");
      if (typeof animate === "function") {
        Reflect.set(
          Element.prototype,
          "animate",
          function (this: Element, keyframes: unknown, options: unknown) {
            const partOf = (): "rule" | "label" | null => {
              if (this.closest(divider) === null) return null;
              if (this.matches("span.h-px")) return "rule";
              if (this.matches("button")) return "label";
              return null;
            };
            const part = partOf();
            if (part !== null) {
              animations.push({
                at: performance.now(),
                part,
                keyframes: JSON.stringify(keyframes),
              });
            }
            const started: unknown = Reflect.apply(animate, this, [
              keyframes,
              options,
            ]);
            return started;
          },
        );
      }
      const top = (selector: string): number | null =>
        document.querySelector(selector)?.getBoundingClientRect().top ?? null;
      const opacityOf = (selector: string): number | null => {
        const node = document.querySelector(selector);
        return node === null ? null : Number(getComputedStyle(node).opacity);
      };
      const tick = (): void => {
        const node = document.querySelector(scroller);
        frames.push({
          at: performance.now(),
          scrollHeight: node instanceof HTMLElement ? node.scrollHeight : 0,
          scrollTop: node instanceof HTMLElement ? node.scrollTop : 0,
          divider: top(divider),
          her: top('[data-message-id="message-80"]'),
          reply: top('[data-message-id="assistant:turn-81"]'),
          dividerHeight:
            document.querySelector(divider)?.getBoundingClientRect().height ??
            null,
          dividerOpacity: opacityOf(divider),
          labelOpacity: opacityOf(`${divider} button`),
          dividerAnimations: document.getAnimations().filter((animation) => {
            const effect = animation.effect;
            if (!(effect instanceof KeyframeEffect)) return false;
            const target = effect.target;
            return target !== null && target.closest(divider) !== null;
          }).length,
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      Reflect.set(window, "__motion", {
        animations,
        frames,
        listeners: () => live.size,
      });
    },
    { container: CONTAINER, divider: DIVIDER, scroller: SCROLLER },
  );
}

async function motionRecord(page: Page) {
  return page.evaluate(() => {
    const motion = window.__motion;
    if (motion === undefined) throw new Error("the divider is not watched");
    return {
      animations: motion.animations.map((each) => ({ ...each })),
      frames: motion.frames.map((each) => ({ ...each })),
      listeners: motion.listeners(),
    };
  });
}

/** The divider's own animations that are running now (not its transitions). */
async function runningOnTheDivider(page: Page): Promise<number> {
  return page.evaluate((divider) => {
    return document
      .getAnimations()
      .filter(
        (animation) =>
          !(animation instanceof CSSTransition) &&
          animation.effect instanceof KeyframeEffect &&
          animation.effect.target?.closest(divider) !== null &&
          animation.effect.target?.closest(divider) !== undefined,
      ).length;
  }, DIVIDER);
}

async function forgetAnimations(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__motion?.animations.splice(0);
  });
}

/**
 * From the first frame the divider is drawn in: it is visible, fully opaque,
 * its label too, and nothing is running on it.
 */
function expectStandsAtOnce(frames: readonly ArrivalFrame[]): void {
  const shown = frames.filter((frame) => (frame.dividerHeight ?? 0) > 0);
  expect(shown.length).toBeGreaterThan(10);
  for (const frame of shown) {
    expect(frame.dividerOpacity).toBe(1);
    expect(frame.labelOpacity).toBe(1);
    expect(frame.dividerAnimations).toBe(0);
    expect(frame.dividerHeight ?? 0).toBeGreaterThan(20);
  }
}

const MOTION_FRAMES = 40;

/** Frames sampled after the point the divider is first drawn. */
async function framesAfterTheDivider(page: Page, count: number) {
  await expect
    .poll(async () => {
      const { frames } = await motionRecord(page);
      const first = frames.findIndex((frame) => frame.divider !== null);
      return first === -1 ? 0 : frames.length - first;
    })
    .toBeGreaterThanOrEqual(count);
  const { frames } = await motionRecord(page);
  const first = frames.findIndex((frame) => frame.divider !== null);
  return frames.slice(first, first + count);
}

const MOTION_VIEWPORTS = [
  ["desktop", { width: 1100, height: 760 }],
  ["phone 390", { width: 390, height: 780 }],
] as const;

test.describe("the divider draws itself in when the fold arrives", () => {
  for (const [label, viewport] of MOTION_VIEWPORTS) {
    test.describe(label, () => {
      test.use({ viewport });

      test("each rule and the label are animated once, in the arrival's frame", async ({
        page,
      }) => {
        await watchTheDivider(page);
        await openFixture(page, 0);
        await waitForListAtRest(page);

        await setOldHistory(page, "folded");

        await expect(fold(page)).toHaveCount(1);
        const { animations } = await motionRecord(page);
        expect(animations.filter((each) => each.part === "rule")).toHaveLength(
          2,
        );
        const labels = animations.filter((each) => each.part === "label");
        expect(labels).toHaveLength(1);
        // Opacity from nothing to full, as the label settles in.
        const settle = labels.at(0)?.keyframes ?? "";
        expect(settle).toContain('"opacity":0');
        expect(settle).toContain('"opacity":1');
        // All three in the one frame: the divider's mount.
        const times = animations.map((each) => each.at);
        expect(Math.max(...times) - Math.min(...times)).toBeLessThan(20);
      });

      test("leaves the list exactly as it is with reduced motion, frame for frame", async ({
        browser,
      }) => {
        const moving = await browser.newContext({ viewport });
        const still = await browser.newContext({
          viewport,
          reducedMotion: "reduce",
        });
        try {
          const series = [];
          for (const context of [moving, still]) {
            const page = await context.newPage();
            await watchTheDivider(page);
            await openFixture(page, 0);
            await waitForListAtRest(page);
            await setOldHistory(page, "folded");
            series.push(await framesAfterTheDivider(page, MOTION_FRAMES));
          }
          const [a, b] = series;
          for (let index = 0; index < MOTION_FRAMES; index += 1) {
            const left = a[index];
            const right = b[index];
            for (const field of [
              "scrollHeight",
              "scrollTop",
              "divider",
              "her",
              "reply",
            ] as const) {
              const x = left[field];
              const y = right[field];
              if (x === null || y === null) {
                expect(x, `${field} at frame ${String(index)}`).toBe(y);
              } else {
                expect(
                  Math.abs(x - y),
                  `${field} at frame ${String(index)}`,
                ).toBeLessThanOrEqual(0.5);
              }
            }
          }
        } finally {
          await moving.close();
          await still.close();
        }
      });
    });
  }

  test("leaves no listener, no animation and no movement behind", async ({
    page,
  }) => {
    await watchTheDivider(page);
    await openFixture(page, 0);
    await waitForListAtRest(page);
    const before = (await motionRecord(page)).listeners;

    await setOldHistory(page, "folded");
    await expect(fold(page)).toHaveCount(1);
    await expect
      .poll(() => motionRecord(page).then((r) => r.animations.length))
      .toBe(3);
    // Past its length: nothing of it is running, and the list is still.
    await expect.poll(() => runningOnTheDivider(page)).toBe(0);
    await nextFrames(page, 45);

    const after = await motionRecord(page);
    expect(after.listeners).toBe(before);
    const tail = after.frames.slice(-40);
    const rest = tail.at(-1);
    if (rest === undefined) throw new Error("no frame was sampled");
    for (const frame of tail) {
      expect(Math.abs(frame.scrollHeight - rest.scrollHeight)).toBeLessThan(
        0.5,
      );
      expect(Math.abs(frame.scrollTop - rest.scrollTop)).toBeLessThan(0.5);
      expect(Math.abs((frame.divider ?? 0) - (rest.divider ?? 0))).toBeLessThan(
        0.5,
      );
    }
  });
});

test.describe("a divider that is simply there", () => {
  test("drawn late, for a reader who scrolls up to it, draws nothing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await watchTheDivider(page);
    await openFixture(page, 14);
    await waitForListAtRest(page);

    await setOldHistory(page, "folded");
    const point = await centreOf(page.locator(SCROLLER));
    await page.mouse.move(point.x, point.y);
    for (let step = 0; step < 60; step += 1) {
      if ((await scrollTopOf(page)) <= 0) break;
      await page.mouse.wheel(0, -600);
      await nextFrames(page, 2);
    }
    await expect(fold(page)).toBeInViewport();
    await nextFrames(page, 30);

    const record = await motionRecord(page);
    expect(record.animations).toEqual([]);
    expectStandsAtOnce(record.frames);
  });

  test("opened and closed again, after it has settled, draws nothing", async ({
    page,
  }) => {
    await watchTheDivider(page);
    await openFixture(page, 0);
    await waitForListAtRest(page);
    await setOldHistory(page, "folded");
    await expect(fold(page)).toHaveCount(1);
    await expect.poll(() => runningOnTheDivider(page)).toBe(0);
    await forgetAnimations(page);

    const toggle = fold(page).getByRole("button");
    await toggle.click();
    await expect(oldAnswer(page).first()).toBeVisible();
    await nextFrames(page, 10);
    await page.evaluate((selector) => {
      document.querySelector<HTMLElement>(`${selector} button`)?.click();
    }, DIVIDER);
    await nextFrames(page, 10);

    expect((await motionRecord(page)).animations).toEqual([]);
  });

  test("in a chat opened already folded, draws nothing", async ({ page }) => {
    await watchTheDivider(page);
    await openFixture(page, 0);
    await waitForListAtRest(page);

    await page.evaluate(() => {
      window.__foldProbe?.reopen("folded");
    });
    await expect(fold(page)).toHaveCount(1);
    await nextFrames(page, 30);

    const record = await motionRecord(page);
    expect(record.animations).toEqual([]);
    expectStandsAtOnce(record.frames);
  });
});

test.describe("an arrival that plays nothing", () => {
  test("with reduced motion", async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await watchTheDivider(page);
      await openFixture(page, 0);
      await waitForListAtRest(page);

      await setOldHistory(page, "folded");
      await expect(fold(page)).toHaveCount(1);
      await nextFrames(page, 30);

      const record = await motionRecord(page);
      expect(record.animations).toEqual([]);
      expectStandsAtOnce(record.frames);
    } finally {
      await context.close();
    }
  });

  test("in a hidden pane, even when it is shown again at once", async ({
    page,
  }) => {
    await watchTheDivider(page);
    await openFixture(page, 0);
    await waitForListAtRest(page);
    await page.evaluate(() => {
      window.__foldProbe?.setPaneVisible(false);
    });
    await nextFrames(page, 2);

    await setOldHistory(page, "folded");
    await nextFrames(page, 2);
    await page.evaluate(() => {
      window.__foldProbe?.setPaneVisible(true);
    });
    await expect(fold(page)).toHaveCount(1);
    await nextFrames(page, 30);

    const record = await motionRecord(page);
    expect(record.animations).toEqual([]);
    expectStandsAtOnce(record.frames);
  });
});

test.describe("the divider has no fade of its own to be caught in", () => {
  test.use({ viewport: { width: 390, height: 780 } });

  test("scrolled to at once after the fold, it is drawn fully opaque", async ({
    page,
  }) => {
    await watchTheDivider(page);
    await openFixture(page, 14);
    await waitForListAtRest(page);

    await setOldHistory(page, "folded");
    await nextFrames(page, 4);
    const point = await centreOf(page.locator(SCROLLER));
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -3500);
    await expect(fold(page)).toBeInViewport();
    await nextFrames(page, 40);

    const record = await motionRecord(page);
    expect(record.animations).toEqual([]);
    expectStandsAtOnce(record.frames);
  });

  test("shown a few frames after the fold in a pane that was hidden, it is drawn fully opaque", async ({
    page,
  }) => {
    await watchTheDivider(page);
    await openFixture(page, 0);
    await waitForListAtRest(page);
    await page.evaluate(() => {
      window.__foldProbe?.setPaneVisible(false);
    });
    await nextFrames(page, 2);

    await setOldHistory(page, "folded");
    await nextFrames(page, 3);
    await page.evaluate(() => {
      window.__foldProbe?.setPaneVisible(true);
    });
    await expect(fold(page)).toHaveCount(1);
    await nextFrames(page, 40);

    const record = await motionRecord(page);
    expect(record.animations).toEqual([]);
    expectStandsAtOnce(record.frames);
  });
});
