import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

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
      element.getAnimations().map((animation) => animation.finished),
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

/** Records the fold's height every frame from before it arrives. */
async function sampleFoldHeights(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const heights: number[] = [];
    Reflect.set(window, "__foldHeights", heights);
    const tick = (): void => {
      const node = document.querySelector('[data-testid="old-history-fold"]');
      if (node !== null) heights.push(node.getBoundingClientRect().height);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function foldHeights(page: Page): Promise<readonly number[]> {
  return page.evaluate(() => {
    const heights: unknown = Reflect.get(window, "__foldHeights");
    return Array.isArray(heights)
      ? heights.filter((height): height is number => typeof height === "number")
      : [];
  });
}

test("the fold fades in, and stands at its full height from its first frame", async ({
  page,
}) => {
  await sampleFoldHeights(page);
  await openFixture(page, 0);

  await setOldHistory(page, "folded");

  await expect(fold(page)).toHaveCount(1);
  const transition = await fold(page).evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      properties: style.transitionProperty,
      duration: style.transitionDuration,
    };
  });
  expect(transition.properties).toContain("opacity");
  expect(transition.properties).not.toContain("grid-template-rows");
  expect(transition.duration).not.toBe("0s");
  await foldHasSettled(page);
  await nextFrames(page, 3);
  const heights = await foldHeights(page);
  const first = heights.at(0);
  const rest = heights.at(-1);
  if (first === undefined || rest === undefined) {
    throw new Error("the fold was never sampled");
  }
  expect(rest).toBeGreaterThan(20);
  expect(Math.abs(first - rest)).toBeLessThanOrEqual(0.5);
  for (const height of heights) {
    expect(Math.abs(height - rest)).toBeLessThanOrEqual(0.5);
  }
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

/** Wheel up from the bottom until `reached` says the reader is where wanted. */
async function wheelUpUntil(
  page: Page,
  reached: () => Promise<boolean>,
): Promise<void> {
  const frame = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(frame.x, frame.y);
  for (let step = 0; step < 120; step += 1) {
    if (await reached()) return;
    await page.mouse.wheel(0, -260);
    await nextFrames(page, 2);
  }
  throw new Error("the wheel never brought the reader there");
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
 * The first two rows on screen whose boxes overlap, or null; `rows` is how many
 * rows were on screen, so a sample that saw too few is not taken for clean.
 */
async function overlappingRows(
  page: Page,
): Promise<{ readonly rows: number; readonly overlap: string | null }> {
  return page.evaluate((selector) => {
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
    for (let index = 1; index < rows.length; index += 1) {
      const above = rows[index - 1];
      const below = rows[index];
      if (above.box.bottom - below.box.top > 1) {
        return {
          rows: rows.length,
          overlap: `${above.key} (to ${String(Math.round(above.box.bottom))}) over ${below.key} (from ${String(Math.round(below.box.top))})`,
        };
      }
    }
    return { rows: rows.length, overlap: null };
  }, SCROLLER);
}

/**
 * With the fold opened among new replies: up to the fold, open it, then up
 * through the old rows to the top of the chat, down past the cut into the new
 * replies, and back up across it again.
 */
async function openFoldAndScrollAcrossTheCut(
  page: Page,
): Promise<{ readonly samples: number; readonly overlaps: readonly string[] }> {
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

  const frame = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(frame.x, frame.y);
  let samples = 0;
  const overlaps: string[] = [];
  for (const [steps, delta] of [
    [90, 320],
    [110, -320],
    [40, 320],
  ] as const) {
    for (let step = 0; step < steps; step += 1) {
      await page.mouse.wheel(0, delta);
      await nextFrames(page, 1);
      const seen = await overlappingRows(page);
      if (seen.rows >= 3) samples += 1;
      if (seen.overlap !== null) overlaps.push(seen.overlap);
    }
  }
  await nextFrames(page, 6);
  return { samples, overlaps };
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
  const { samples, overlaps } = await openFoldAndScrollAcrossTheCut(page);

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
    // The list's own context value carries its `values` map and its `state`,
    // whose `averageSizes` hold, per item type, how many rows were measured.
    interface FiberLike {
      return: FiberLike | null;
      memoizedProps?: {
        value?: {
          values?: unknown;
          state?: {
            averageSizes?: Record<string, { num?: unknown } | null | undefined>;
          };
        };
      };
    }
    const isFiber = (value: unknown): value is FiberLike =>
      typeof value === "object" && value !== null && "return" in value;
    const raw: unknown = Reflect.get(row, key);
    let fiber: FiberLike | null = isFiber(raw) ? raw : null;
    while (fiber !== null) {
      const context = fiber.memoizedProps?.value;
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
  await openFoldAndScrollAcrossTheCut(page);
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
