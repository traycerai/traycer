import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The room a person's bubble keeps for its time is the same before and after
// the app's typeface arrives, and the same when the minute changes. Both are
// claims about boxes under a real font load and a real layout, so a real
// browser decides them. Text in general still reflows with the face, on main
// too, so only the corner's room, the bubble that ends on a block and a
// message that wraps are asserted across the swap, never an arbitrary text's
// whole box.

/** The corner's room on the last line of a one-line message, and its text. */
interface InlineRoom {
  /** The last text's own width: it moves with the face. */
  readonly text: number;
  /** What the line keeps to the right of the text: the hidden copy of the time. */
  readonly room: number;
  readonly lines: number;
}

interface RoomFrame extends InlineRoom {
  readonly fonts: string;
}

/** The time on a line of its own under a block, and the bubble around it. */
interface OwnLine {
  readonly bubbleWidth: number;
  readonly bubbleHeight: number;
  readonly stampWidth: number;
  /** How far the time's right edge is from its line's right edge. */
  readonly timeRightGap: number;
  readonly timeVisible: boolean;
  readonly belowTheBlock: boolean;
  readonly insideBubble: boolean;
  readonly inline: boolean;
  readonly label: string;
}

declare global {
  interface Window {
    __roomFrames?: RoomFrame[];
  }
}

interface Size {
  readonly width: number;
  readonly height: number;
}

const FONT_FILE = /figtree[^/]*\.woff2/iu;
const WRAPPED_TEXT = "Please check the new layout before I send it.";

const VIEWPORTS = [
  {
    name: "desktop 1280",
    use: { viewport: { width: 1280, height: 900 }, locale: "en-US" },
  },
  {
    name: "phone 390",
    use: {
      viewport: { width: 390, height: 844 },
      locale: "en-US",
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    },
  },
] as const;

/**
 * Frames drawn, without waiting for the fonts as `nextFrames` does: the font
 * is held, and `document.fonts.ready` would wait for it.
 */
function drawFrames(page: Page, count: number): Promise<void> {
  return page.evaluate(async (wanted) => {
    for (let drawn = 0; drawn < wanted; drawn += 1) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    }
  }, count);
}

/** Measured in the page: it is passed to `evaluate` and to the frame recorder. */
function measureInlineRoom(node: Element): InlineRoom {
  const body = node.querySelector<HTMLElement>("[data-courier-stamp-body]");
  if (body === null) throw new Error("the bubble has no stamped body");
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let last: Node | null = null;
  while (walker.nextNode() !== null) last = walker.currentNode;
  if (last === null) throw new Error("the bubble has no text");
  const range = document.createRange();
  range.selectNodeContents(last);
  const text = range.getBoundingClientRect();
  return {
    text: text.width,
    room: body.getBoundingClientRect().right - text.right,
    lines: range.getClientRects().length,
  };
}

/** Records the corner's room on every frame from the first one the bubble is drawn. */
function installRoomRecorder(measure: (node: Element) => InlineRoom): void {
  const frames: RoomFrame[] = [];
  window.__roomFrames = frames;
  const look = (): void => {
    const bubbles = document.querySelectorAll(
      "[data-user-message-display] .rounded-4xl",
    );
    if (bubbles.length > 0 && frames.length < 3000) {
      const last = bubbles[bubbles.length - 1];
      frames.push({ ...measure(last), fonts: document.fonts.status });
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

async function recordRoom(page: Page): Promise<void> {
  await page.addInitScript({
    content: `(${installRoomRecorder.toString()})(${measureInlineRoom.toString()})`,
  });
}

/** Holds the app's web font on the wire until `release` is called. */
async function holdFont(page: Page): Promise<{
  readonly release: () => void;
  readonly requests: () => number;
}> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route(FONT_FILE, async (route) => {
    // Vite's .woff2?import&inline script must load before the fixture can mount.
    if (route.request().resourceType() !== "font") return route.continue();
    requests += 1;
    await released;
    await route.continue();
  });
  return {
    release: () => {
      release();
    },
    requests: () => requests,
  };
}

/** Opens the fixture without waiting for the font, which is held. */
async function openHeld(page: Page, query: string): Promise<void> {
  // Not waiting for `load`: the held font keeps the page from finishing it.
  await page.goto(`${fixture("courier-bubble-time")}${query}`, {
    waitUntil: "commit",
  });
  await page.waitForFunction(() => window.__bubbleTime?.ready === true);
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
  });
}

async function openLoaded(page: Page, query: string): Promise<void> {
  await openHeld(page, query);
  await page.evaluate(() => document.fonts.ready);
  await drawFrames(page, 4);
}

/** The person's last bubble: the one the host has not accepted. */
function personBubble(page: Page): Locator {
  return page
    .locator("[data-row-key]")
    .last()
    .locator("[data-user-message-display] .rounded-4xl")
    .first();
}

async function arrive(
  page: Page,
  font: { readonly release: () => void },
): Promise<void> {
  font.release();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => page.evaluate(() => document.fonts.status))
    .toBe("loaded");
  await drawFrames(page, 10);
}

async function sizeOf(target: Locator): Promise<Size> {
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
}

/** Measured in the page. */
function measureOwnLine(node: Element): OwnLine {
  const stamp = node.querySelector<HTMLElement>("[data-courier-bubble-stamp]");
  const time = stamp?.querySelector("time") ?? null;
  const block = node.querySelector("pre");
  if (stamp === null || time === null || block === null) {
    throw new Error("the bubble has no block and no time");
  }
  const bubble = node.getBoundingClientRect();
  const line = stamp.getBoundingClientRect();
  const label = time.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(node).borderRightWidth);
  return {
    bubbleWidth: bubble.width,
    bubbleHeight: bubble.height,
    stampWidth: line.width,
    timeRightGap: line.right - label.right,
    timeVisible: label.width > 0 && label.height > 0,
    belowTheBlock: label.top >= block.getBoundingClientRect().bottom - 0.5,
    insideBubble:
      label.left >= bubble.left && label.right <= bubble.right - border + 0.5,
    inline:
      node.querySelector(
        "[data-courier-stamp-frame][data-courier-stamp-inline]",
      ) !== null,
    label: time.textContent,
  };
}

function measureInlineStamp(node: Element) {
  const bubble = node.getBoundingClientRect();
  const body = node.querySelector<HTMLElement>("[data-courier-stamp-text]");
  const stamp = node.querySelector<HTMLElement>("[data-courier-bubble-stamp]");
  const time = stamp?.querySelector("time") ?? null;
  if (body === null || stamp === null || time === null) {
    throw new Error("the bubble has no text and time");
  }
  const timeBox = time.getBoundingClientRect();
  const whiteSpace = time.style.whiteSpace;
  time.style.whiteSpace = "nowrap";
  const timeSingleLineWidth = time.getBoundingClientRect().width;
  time.style.whiteSpace = whiteSpace;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const textRects: DOMRect[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.parentElement?.closest("time, button") !== null) continue;
    const text = document.createRange();
    text.selectNodeContents(node);
    textRects.push(...text.getClientRects());
  }
  const bodyBox = body.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(node).borderRightWidth);
  return {
    bubbleWidth: bubble.width,
    timeSingleLineWidth,
    timeVisible: timeBox.width > 0 && timeBox.height > 0,
    timeInsideBubble:
      timeBox.left >= bubble.left &&
      timeBox.right <= bubble.right - border + 0.5,
    overlapsText: textRects.some((box) => {
      const left = Math.max(box.left, bodyBox.left);
      const right = Math.min(box.right, bodyBox.right);
      const top = Math.max(box.top, bodyBox.top);
      const bottom = Math.min(box.bottom, bodyBox.bottom);
      return (
        left < timeBox.right &&
        right > timeBox.left &&
        top < timeBox.bottom &&
        bottom > timeBox.top
      );
    }),
    stampInline:
      stamp.querySelector(
        "[data-courier-stamp-frame][data-courier-stamp-inline]",
      ) !== null,
  };
}

test("a message that fits exactly after the font loads loses Show more", async ({
  page,
}) => {
  const font = await holdFont(page);
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=widths&width=670`,
    { waitUntil: "commit" },
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await page.addStyleTag({
    content:
      '[data-courier-stamp-text] { font-family: "Figtree Variable", monospace; }',
  });
  const bubble = page
    .locator("[data-user-message-display]")
    .filter({ hasText: "btw its better" });
  const toggle = bubble.getByRole("button", { name: "Show more" });
  await expect(toggle).toBeVisible();
  const body = bubble.locator("[data-courier-stamp-text]");
  const height = await body.evaluate((node) => node.clientHeight);
  await arrive(page, font);
  expect(await body.evaluate((node) => node.scrollHeight)).toBe(height);
  await expect(toggle).toHaveCount(0);
});

test("a narrow bubble keeps Yesterday at 10:02 AM inside its edge beside short and clamped text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 185, height: 844 });
  await openLoaded(page, "?text=OK");
  const bubble = personBubble(page);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(10, 2, 0, 0);
  await page.evaluate(
    (at) => window.__bubbleTime?.setLastAt(at),
    yesterday.getTime(),
  );
  await expect(bubble.locator("time")).toHaveText("Yesterday at 10:02 AM");

  const shortText = await bubble.evaluate(measureInlineStamp);
  expect(shortText.timeSingleLineWidth).toBeGreaterThan(shortText.bubbleWidth);
  expect(shortText.timeVisible).toBe(true);
  expect(shortText.timeInsideBubble).toBe(true);
  expect(shortText.overlapsText).toBe(false);

  await page.evaluate(() =>
    window.__bubbleTime?.setLastText(
      "A narrow message that has enough words to wrap across many lines and show more before the timestamp.",
    ),
  );
  await expect(bubble.getByRole("button", { name: "Show more" })).toBeVisible();
  await expect(bubble.locator("time")).toHaveText("Yesterday at 10:02 AM");
  const clampedText = await bubble.evaluate(measureInlineStamp);
  expect(clampedText.timeSingleLineWidth).toBeGreaterThan(
    clampedText.bubbleWidth,
  );
  expect(clampedText.timeVisible).toBe(true);
  expect(clampedText.timeInsideBubble).toBe(true);
  expect(clampedText.overlapsText).toBe(false);
});

test("a short own message's date lies inside its bubble in a very narrow split at text size 20", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const width of [240, 250]) {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=side&width=${String(width)}`,
      { waitUntil: "commit" },
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await page.addStyleTag({ content: "html{font-size:20px!important}" });
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).fontSize,
      ),
    ).toBe("20px");
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setOwnText("Hello"),
    );
    await nextFrames(page, 2);
    const bubble = page
      .locator("[data-courier-bubble-box]")
      .filter({ hasText: "Hello" });
    await expect(bubble).toHaveCount(1);
    const time = bubble.locator("time");
    await expect(time).toHaveText(/\d+ at \d/u);
    const geometry = await time.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rects = [...range.getClientRects()];
      const bubble = element.closest<HTMLElement>("[data-courier-bubble-box]");
      const list = element.closest<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      if (bubble === null || list === null || rects.length === 0) {
        throw new Error("message timestamp geometry is missing");
      }
      const bubbleBox = bubble.getBoundingClientRect();
      const listBox = list.getBoundingClientRect();
      return rects.map((rect) => ({
        left: rect.left,
        right: rect.right,
        bubbleLeft: bubbleBox.left,
        bubbleRight: bubbleBox.right,
        listLeft: listBox.left,
        listRight: listBox.right,
      }));
    });
    for (const rect of geometry) {
      expect(rect.left).toBeGreaterThanOrEqual(rect.listLeft);
      expect(rect.right).toBeLessThanOrEqual(rect.listRight);
      expect(rect.left).toBeGreaterThanOrEqual(rect.bubbleLeft - 0.5);
      expect(rect.right).toBeLessThanOrEqual(rect.bubbleRight + 0.5);
    }
  }
});

for (const { name, use } of VIEWPORTS) {
  test.describe(name, () => {
    test.use(use);

    test("a one-line message keeps the same room for its time on every frame, before and after the font arrives", async ({
      page,
    }, testInfo) => {
      await recordRoom(page);
      const font = await holdFont(page);
      await openHeld(page, "?text=Please%20check");
      await expect.poll(() => font.requests()).toBeGreaterThan(0);
      await drawFrames(page, 10);
      const held = await personBubble(page).evaluate(measureInlineRoom);
      expect(await page.evaluate(() => document.fonts.status)).toBe("loading");

      await arrive(page, font);
      const drawn = await personBubble(page).evaluate(measureInlineRoom);
      const recorded = await page.evaluate(() => window.__roomFrames ?? []);

      // The face really changed the text, so the room staying put says something.
      expect(Math.abs(drawn.text - held.text)).toBeGreaterThan(0.5);
      expect(held.lines).toBe(1);
      expect(drawn.lines).toBe(1);
      expect(held.room).toBeGreaterThan(0);
      expect(drawn.room).toBeCloseTo(held.room, 1);
      // And on every frame between, from the first the bubble was drawn.
      expect(recorded.length).toBeGreaterThan(10);
      testInfo.annotations.push({
        type: "frames",
        description: JSON.stringify({
          count: recorded.length,
          first: recorded[0],
          held,
          drawn,
        }),
      });
      const rooms = new Set(recorded.map((frame) => frame.room.toFixed(1)));
      expect([...rooms]).toHaveLength(1);
      expect(recorded.some((frame) => frame.fonts === "loading")).toBe(true);
      expect(recorded.some((frame) => frame.fonts === "loaded")).toBe(true);
    });

    test("a bubble that ends on a block keeps the room for its time on a line of its own across the font swap", async ({
      page,
    }) => {
      const font = await holdFont(page);
      await openHeld(page, "?block");
      await expect.poll(() => font.requests()).toBeGreaterThan(0);
      await drawFrames(page, 10);
      const held = await personBubble(page).evaluate(measureOwnLine);

      await arrive(page, font);
      const drawn = await personBubble(page).evaluate(measureOwnLine);

      expect(held.inline).toBe(false);
      expect(drawn.inline).toBe(false);
      expect(held.timeVisible).toBe(true);
      expect(drawn.timeVisible).toBe(true);
      expect(drawn.bubbleWidth).toBeCloseTo(held.bubbleWidth, 1);
      expect(drawn.bubbleHeight).toBeCloseTo(held.bubbleHeight, 1);
      expect(drawn.stampWidth).toBeCloseTo(held.stampWidth, 1);
      for (const reading of [held, drawn]) {
        expect(reading.belowTheBlock).toBe(true);
        expect(reading.insideBubble).toBe(true);
        expect(Math.abs(reading.timeRightGap)).toBeLessThanOrEqual(0.5);
      }
    });

    test("a bubble that ends on a block keeps its box when the minute changes from 9:59 AM to 10:00 AM, with its time visible and right-aligned on its own line", async ({
      page,
    }) => {
      await openLoaded(page, "?block");
      const at = (hours: number, minutes: number): Promise<void> =>
        page.evaluate(
          ([h, m]) => {
            const yesterday = new Date();
            yesterday.setDate(yesterday.getDate() - 1);
            yesterday.setHours(h, m, 0, 0);
            window.__bubbleTime?.setLastAt(yesterday.getTime());
          },
          [hours, minutes],
        );

      await at(9, 59);
      await expect(personBubble(page).locator("time")).toHaveText(
        "Yesterday at 9:59 AM",
      );
      await drawFrames(page, 6);
      const before = await personBubble(page).evaluate(measureOwnLine);
      await at(10, 0);
      await expect(personBubble(page).locator("time")).toHaveText(
        "Yesterday at 10:00 AM",
      );
      await drawFrames(page, 6);
      const after = await personBubble(page).evaluate(measureOwnLine);

      expect(after.bubbleWidth).toBeCloseTo(before.bubbleWidth, 1);
      expect(after.bubbleHeight).toBeCloseTo(before.bubbleHeight, 1);
      for (const reading of [before, after]) {
        expect(reading.inline).toBe(false);
        expect(reading.timeVisible).toBe(true);
        expect(reading.belowTheBlock).toBe(true);
        expect(reading.insideBubble).toBe(true);
        expect(Math.abs(reading.timeRightGap)).toBeLessThanOrEqual(0.5);
      }
    });

    test("a bubble keeps its box as a relative time ages from Just now to 1 minute ago to 10 minutes ago", async ({
      page,
    }) => {
      await page.clock.install({ time: new Date("2026-12-27T12:00:00Z") });
      await openLoaded(page, "?block");
      await expect(personBubble(page).locator("time")).toHaveText("Just now");
      await drawFrames(page, 6);
      const justNow = await personBubble(page).evaluate(measureOwnLine);

      await page.clock.fastForward(60_000);
      await expect(personBubble(page).locator("time")).toHaveText(
        "1 minute ago",
      );
      await drawFrames(page, 6);
      const oneMinute = await personBubble(page).evaluate(measureOwnLine);

      await page.clock.fastForward(9 * 60_000);
      await expect(personBubble(page).locator("time")).toHaveText(
        "10 minutes ago",
      );
      await drawFrames(page, 6);
      const tenMinutes = await personBubble(page).evaluate(measureOwnLine);

      for (const reading of [oneMinute, tenMinutes]) {
        expect(reading.bubbleWidth).toBeCloseTo(justNow.bubbleWidth, 1);
        expect(reading.bubbleHeight).toBeCloseTo(justNow.bubbleHeight, 1);
        expect(reading.stampWidth).toBeCloseTo(justNow.stampWidth, 1);
        expect(Math.abs(reading.timeRightGap)).toBeLessThanOrEqual(0.5);
      }
    });

    test("a waiting bubble queued yesterday keeps the same width as when sending", async ({
      page,
    }) => {
      await openLoaded(page, "?status=Sending&text=Please%20check");
      await drawFrames(page, 6);
      const sending = await sizeOf(personBubble(page));

      await openLoaded(page, "?status=Sent&text=Please%20check");
      await page.evaluate(() => {
        const yesterday = Date.now() - 24 * 60 * 60 * 1000;
        window.__bubbleTime?.setLastAt(yesterday);
      });
      await expect(
        personBubble(page).getByTestId("courier-waiting-bar"),
      ).toBeVisible();
      await expect(personBubble(page).locator("time")).toHaveCount(0);
      await drawFrames(page, 6);
      const waiting = await sizeOf(personBubble(page));

      expect(waiting.width).toBeCloseTo(sending.width, 1);
      expect(waiting.height).toBeCloseTo(sending.height, 1);
    });
  });
}

test.describe("phone 390, a message that wraps near its column", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    locale: "en-US",
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("keeps its box across the font swap", async ({ page }, testInfo) => {
    const font = await holdFont(page);
    await openHeld(page, `?text=${encodeURIComponent(WRAPPED_TEXT)}`);
    await expect.poll(() => font.requests()).toBeGreaterThan(0);
    await drawFrames(page, 10);
    const bubble = personBubble(page);
    const held = await sizeOf(bubble);
    const heldRoom = await bubble.evaluate(measureInlineRoom);

    await arrive(page, font);
    const drawn = await sizeOf(bubble);
    const drawnRoom = await bubble.evaluate(measureInlineRoom);

    testInfo.annotations.push({
      type: "box before and after the face arrives",
      description: JSON.stringify({ held, drawn, heldRoom, drawnRoom }),
    });
    expect(heldRoom.lines).toBe(2);
    expect(drawnRoom.lines).toBe(2);
    // The face really changed the text.
    expect(Math.abs(drawnRoom.text - heldRoom.text)).toBeGreaterThan(0.5);
    expect(drawn.width).toBeCloseTo(held.width, 1);
    expect(drawn.height).toBeCloseTo(held.height, 1);
  });
});
