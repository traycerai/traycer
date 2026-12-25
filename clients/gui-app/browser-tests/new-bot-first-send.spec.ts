import { expect, test, type Browser, type Page } from "@playwright/test";

import { fixture, nextFrames, recordTileCrashes } from "./support/fixtures.ts";

/**
 * A New bot tab turns into its running bot under the person's eyes. Its
 * message box is the bot's own, in the same place, and from the frame Send is
 * pressed in the message is drawn as sent: the create's answer, the tab's
 * change to the chat and the chat's first snapshot move nothing. Its row in the
 * Bots list is there before the press and stays in its place.
 */

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

let tileCrashes: readonly string[] = [];
test.beforeEach(({ page }) => {
  tileCrashes = recordTileCrashes(page);
});
test.afterEach(() => {
  expect(tileCrashes, "a tile crashed").toEqual([]);
});

const FIRST_MESSAGE = "Fix the flaky login test";
const LATER_TEXT = "Then open a PR";
/** Wider than a bubble, so where they wrap shows how wide a bubble may be. */
const WIDE_MESSAGE =
  "Fix the flaky login test, and look at why it only fails in the nightly run: the screenshots show the form half drawn, and nobody could make it fail on their own computer so far.";
const WIDE_REPLY =
  "The login test waits for a fixed 200 ms. I am replacing that with a wait for the form itself, because the nightly run draws the form later than any of our own computers do, and then the test types into nothing.";
const RECT_EPSILON_PX = 1;
const BUBBLE = "[data-user-message-display]";
const EDITOR = "[data-chat-composer] [contenteditable=true]";
const STILL = {
  editor: EDITOR,
  button:
    "[data-chat-composer] button:is([aria-label=Send], [aria-label=Stop])",
  bubble: `${BUBBLE} > [data-courier-bubble-box]`,
  reply: '[data-message-id*="message-reply"] [data-courier-bubble]',
  workingLine: '[data-testid="courier-working-status"]',
  listRow:
    ':is([data-testid="task-panel-draft-bot-row"], [data-testid="task-panel-bot-row"])',
} as const;

type Part = keyof typeof STILL;
type Rect = readonly [number, number, number, number];

interface FrameSample {
  /** Where each part is painted, or `null` unless exactly one is. */
  readonly rects: Readonly<Record<Part, Rect | null>>;
  /** The word on the bot's row in the Bots list. */
  readonly listWord: string | null;
  readonly boxText: string | null;
  /** Whether the computer has been asked for the bot. */
  readonly asked: boolean;
  readonly start: boolean;
  readonly waitText: boolean;
  readonly focusInBox: boolean;
  /** How opaque the box's settings buttons are, such as the model's. */
  readonly settingsOpacity: ReadonlyArray<string>;
}

/** Samples every painted frame from the next one on. */
async function recordFrames(page: Page): Promise<void> {
  await page.evaluate((parts) => {
    const frames: FrameSample[] = [];
    Reflect.set(window, "__newBotFrames", frames);
    const painted = (element: Element): boolean => {
      const { width, height } = element.getBoundingClientRect();
      return (
        width > 0 &&
        height > 0 &&
        element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      );
    };
    const rectOf = (selector: string): Rect | null => {
      const shown = Array.from(document.querySelectorAll(selector)).filter(
        painted,
      );
      if (shown.length !== 1) return null;
      const { x, y, width, height } = shown[0].getBoundingClientRect();
      return [x, y, width, height];
    };
    const probe = Reflect.get(window, "__newBotProbe") as {
      readonly createRequested: () => boolean;
    };
    const record = (): void => {
      frames.push({
        rects: {
          editor: rectOf(parts.editor),
          button: rectOf(parts.button),
          bubble: rectOf(parts.bubble),
          reply: rectOf(parts.reply),
          workingLine: rectOf(parts.workingLine),
          listRow: rectOf(parts.listRow),
        },
        listWord:
          document.querySelector('[data-testid="bot-activity-word"]')
            ?.textContent ?? null,
        boxText: document.querySelector(parts.editor)?.textContent ?? null,
        asked: probe.createRequested(),
        start: rectOf('[data-testid="courier-empty-start"]') !== null,
        waitText: /Waiting for|Loading|Opening/.test(document.body.innerText),
        focusInBox:
          document
            .querySelector("[data-chat-composer]")
            ?.contains(document.activeElement) === true,
        settingsOpacity: Array.from(
          document.querySelectorAll(
            "[data-chat-composer] button[aria-haspopup]",
          ),
          (button) => getComputedStyle(button).opacity,
        ),
      });
    };
    const tick = (): void => {
      // An observer made in the frame runs last in it, after what moves layout.
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        record();
      });
      observer.observe(document.documentElement);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, STILL);
}

async function framesOf(page: Page): Promise<ReadonlyArray<FrameSample>> {
  return page.evaluate(
    () => Reflect.get(window, "__newBotFrames") as FrameSample[],
  );
}

function drift(a: Rect | null, b: Rect | null): number {
  if (a === null || b === null) return Number.POSITIVE_INFINITY;
  return Math.max(...a.map((value, index) => Math.abs(value - b[index])));
}

async function openNewBot(page: Page, message: string): Promise<void> {
  await page.goto(fixture("new-bot-first-send"));
  await expect(page.getByText("Start a new bot")).toBeVisible();
  await page.locator(EDITOR).click();
  await page.keyboard.type(message);
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
}

async function answerCreate(page: Page): Promise<void> {
  await page.waitForFunction("window.__newBotProbe.createRequested()");
  await page.evaluate("window.__newBotProbe.answerCreate()");
  await page.waitForFunction("window.__newBotProbe.streamConnected()");
}

/** Until the chat draws the message from its own records. */
async function deliverFirstSnapshot(page: Page): Promise<void> {
  await page.evaluate("window.__newBotProbe.deliverFirstSnapshot()");
  await page.waitForFunction("window.__newBotProbe.openingRetired()");
}

test("nothing moves from the press through the running bot's first snapshot", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  await nextFrames(page, 5);
  await recordFrames(page);
  await nextFrames(page, 5);
  await page.keyboard.press("Enter");
  await expect(page.locator(BUBBLE)).toContainText(FIRST_MESSAGE);
  await nextFrames(page, 5);
  await answerCreate(page);
  await nextFrames(page, 5);
  await deliverFirstSnapshot(page);
  await nextFrames(page, 10);

  const all = await framesOf(page);
  const settled = all[all.length - 1];
  const pressed = all.findIndex((frame) => !frame.start);
  expect(pressed).toBeGreaterThan(0);
  all.forEach((frame, index) => {
    const parts: ReadonlyArray<Part> =
      index < pressed
        ? ["editor", "button", "listRow"]
        : ["editor", "button", "bubble", "workingLine", "listRow"];
    for (const part of parts) {
      expect(
        drift(frame.rects[part], settled.rects[part]),
        `${part} in frame ${String(index)} of ${String(all.length)}, sent in ${String(pressed)}`,
      ).toBeLessThanOrEqual(RECT_EPSILON_PX);
    }
    expect(frame.listWord, `the list's word in frame ${String(index)}`).toBe(
      index < pressed ? "Draft" : "Working",
    );
    // The message is in the box or in the chat: never in both, never in neither.
    expect(frame.boxText, `the box in frame ${String(index)}`).toBe(
      index < pressed ? FIRST_MESSAGE : "",
    );
    expect(frame.waitText, `wait text in frame ${String(index)}`).toBe(false);
    expect(frame.focusInBox, `focus in frame ${String(index)}`).toBe(true);
    expect(
      new Set(frame.settingsOpacity),
      `settings buttons in frame ${String(index)}`,
    ).toEqual(new Set(["1"]));
  });
});

test("the computer is asked for the bot before the page draws anything, and the next frame has the message", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  await recordFrames(page);
  await page.keyboard.press("Enter");
  await expect(page.locator(BUBBLE)).toContainText(FIRST_MESSAGE);
  await nextFrames(page, 3);

  expect(await page.evaluate("window.__newBotProbe.boxAtRequest()")).toBe(
    FIRST_MESSAGE,
  );
  const asked = (await framesOf(page)).filter((frame) => frame.asked);
  expect(asked.length).toBeGreaterThan(0);
  asked.forEach((frame, index) => {
    expect(frame.boxText, `the box in frame ${String(index)}`).toBe("");
    expect(frame.rects.bubble, `frame ${String(index)}`).not.toBeNull();
  });
});

for (const [when, shown] of [
  ["before its tab shows the bot", false],
  ["before the bot's own list has the message", true],
] as const) {
  test(`the message stays on screen when the first turn is over ${when}`, async ({
    page,
  }) => {
    await openNewBot(page, FIRST_MESSAGE);
    await recordFrames(page);
    await page.keyboard.press("Enter");
    await expect(page.locator(BUBBLE)).toContainText(FIRST_MESSAGE);
    if (!shown)
      await page.evaluate("window.__newBotProbe.runWholeTurnOnceDelivered()");
    await answerCreate(page);
    if (shown) {
      await page.waitForFunction("window.__newBotProbe.delivered()");
      await page.evaluate("window.__newBotProbe.runWholeTurn()");
    }
    await nextFrames(page, 5);
    await deliverFirstSnapshot(page);
    await nextFrames(page, 10);

    const all = await framesOf(page);
    all.forEach((frame, index) => {
      expect(
        [frame.boxText === FIRST_MESSAGE, frame.rects.bubble !== null],
        `in the box, in the chat: frame ${String(index)} of ${String(all.length)}`,
      ).toEqual([frame.start, !frame.start]);
    });
  });
}

test("a message stopped before the bot's own list has it is back in the box, and no longer in the chat", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  await recordFrames(page);
  await page.keyboard.press("Enter");
  await expect(page.locator(BUBBLE)).toContainText(FIRST_MESSAGE);
  await answerCreate(page);
  await page.waitForFunction("window.__newBotProbe.delivered()");
  await page.evaluate("window.__newBotProbe.deliverStopped()");
  await expect(page.locator(EDITOR)).toHaveText(FIRST_MESSAGE);
  await expect(page.locator(BUBBLE)).toHaveCount(0);
  await nextFrames(page, 10);

  const all = await framesOf(page);
  all.forEach((frame, index) => {
    expect(
      frame.boxText === FIRST_MESSAGE && frame.rects.bubble !== null,
      `in the box and in the chat: frame ${String(index)} of ${String(all.length)}`,
    ).toBe(false);
  });
});

test("a letter typed straight after Enter is in the next message", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  // Sent together, so the letter does not wait for the page to answer Enter.
  await Promise.all([page.keyboard.press("Enter"), page.keyboard.press("x")]);

  await expect(page.locator(EDITOR)).toHaveText("x");
  await expect(page.locator(BUBBLE)).toContainText(FIRST_MESSAGE);
});

test("a reply that comes as soon as the bot is created is drawn once, in one place, in every frame from its first", async ({
  page,
}) => {
  await openNewBot(page, WIDE_MESSAGE);
  await recordFrames(page);
  await page.keyboard.press("Enter");
  await answerCreate(page);
  await page.evaluate(
    `window.__newBotProbe.deliverReply(${JSON.stringify(WIDE_REPLY)})`,
  );
  // Drawn twice while the live chat's list is laid out unseen.
  await expect(page.getByText(WIDE_REPLY).first()).toBeVisible();
  await expect(page.getByTestId("chat-messages-scroll")).toBeVisible();
  await page.waitForFunction("window.__newBotProbe.openingRetired()");
  await nextFrames(page, 10);

  const all = await framesOf(page);
  const settled = all[all.length - 1];
  const replied = all.findIndex((frame) => frame.rects.reply !== null);
  expect(replied).toBeGreaterThan(0);
  all.slice(replied).forEach((frame, index) => {
    for (const part of ["bubble", "reply"] as const) {
      expect(
        drift(frame.rects[part], settled.rects[part]),
        `${part} in frame ${String(index)} after the reply`,
      ).toBeLessThanOrEqual(RECT_EPSILON_PX);
    }
  });
});

/** A style pass of Chrome's own trace, and the marks around the change. */
interface TraceEvent {
  readonly name: string;
  readonly ts: number;
  readonly args: { readonly elementCount?: number };
}

/** How many elements Chrome styles again when one more part is put into the last message. */
async function styledByOnePart(browser: Browser, page: Page): Promise<number> {
  await browser.startTracing(page, {
    categories: ["devtools.timeline", "blink.user_timing"],
  });
  await page.evaluate((bubble) => {
    const part = document.createElement("i");
    // A state other components' `:has()` rules read, as a new row's buttons have.
    part.dataset.state = "open";
    document.body.getBoundingClientRect();
    performance.mark("part-put-in");
    Array.from(document.querySelectorAll(bubble)).at(-1)?.append(part);
    document.body.getBoundingClientRect();
    performance.mark("part-styled");
  }, BUBBLE);
  const trace = (await browser.stopTracing()).toString("utf8");
  const { traceEvents } = JSON.parse(trace) as {
    readonly traceEvents: ReadonlyArray<TraceEvent>;
  };
  const at = (mark: string): number => {
    const event = traceEvents.find(({ name }) => name === mark);
    if (event === undefined) throw new Error(`no ${mark} in the trace`);
    return event.ts;
  };
  const [from, to] = [at("part-put-in"), at("part-styled")];
  return traceEvents
    .filter(
      ({ name, ts }) => name === "UpdateLayoutTree" && ts >= from && ts <= to,
    )
    .reduce((sum, { args }) => sum + (args.elementCount ?? 0), 0);
}

const MORE_MESSAGES = Array.from(
  { length: 12 },
  (_, index) => `Step ${String(index + 1)}`,
);

test("one more part in a message does not have the whole chat styled again", async ({
  browser,
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  await page.keyboard.press("Enter");
  await answerCreate(page);
  await deliverFirstSnapshot(page);
  // Enough messages that one row is a small part of the chat.
  await page.evaluate(
    `window.__newBotProbe.deliverMoreMessages(${JSON.stringify(MORE_MESSAGES)})`,
  );
  await expect(page.locator(BUBBLE).last()).toContainText("Step 12");
  await nextFrames(page, 10);

  const inChat = await page
    .locator('[data-testid^="stable-tile-surface-record-"]')
    .evaluate((frame) => frame.getElementsByTagName("*").length);
  const styled = await styledByOnePart(browser, page);
  expect(styled, "the new part is styled").toBeGreaterThan(0);
  expect(styled, `of ${String(inChat)} elements`).toBeLessThan(inChat / 2);
});

test("text typed while the bot is being created is in the running bot's box", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  await page.keyboard.press("Enter");
  await expect(page.locator(EDITOR)).toHaveText("");
  await page.keyboard.type(LATER_TEXT);
  await answerCreate(page);
  await deliverFirstSnapshot(page);

  await expect(page.locator(BUBBLE)).toHaveCount(1);
  await expect(page.locator(EDITOR)).toHaveText(LATER_TEXT);
});

test("a message whose bot could not be created goes back in the box", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  await page.keyboard.press("Enter");
  await expect(page.locator(EDITOR)).toHaveText("");
  await page.waitForFunction("window.__newBotProbe.createRequested()");
  await page.evaluate("window.__newBotProbe.refuseCreate()");

  await expect(page.locator(EDITOR)).toHaveText(FIRST_MESSAGE);
  await expect(page.locator(BUBBLE)).toHaveCount(0);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await answerCreate(page);
  await deliverFirstSnapshot(page);
  await expect(page.locator(BUBBLE)).toContainText(FIRST_MESSAGE);
  await expect(page.locator(EDITOR)).toHaveText("");
});

test("a long message's sheet opens over the whole tab, and stays inside it", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  for (let line = 0; line < 18; line += 1) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("more");
  }
  const shell = page.locator("[data-chat-composer] [data-composer-shell]");
  const list = await page.getByTestId("task-panel-draft-bot-row").boundingBox();
  await page.getByRole("button", { name: /expand/i }).click();

  await expect(shell).toHaveAttribute("data-composer-expanded", "");
  const sheet = await shell.boundingBox();
  if (sheet === null || list === null) throw new Error("expected both boxes");
  expect(sheet.x).toBeGreaterThanOrEqual(list.x + list.width);
  expect(sheet.height).toBeGreaterThan(600);
  // Its top edge is painted, not cut off with the box's own strip.
  expect(
    await shell.evaluate((element) => {
      const { x, y, width } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + 8));
    }),
  ).toBe(true);
});

test("a message taller than a short tab leaves its Send row in view", async ({
  page,
}) => {
  await openNewBot(page, FIRST_MESSAGE);
  for (let line = 0; line < 14; line += 1) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("more");
  }
  await page.setViewportSize({ width: 1280, height: 180 });

  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeInViewport({ ratio: 1 });
  const dock = await page
    .locator("[data-chat-lower-surfaces-overlay]")
    .boundingBox();
  const shell = await page
    .locator("[data-chat-composer] [data-composer-shell]")
    .boundingBox();
  if (dock === null || shell === null) throw new Error("expected both boxes");
  // The box is cut at its top, so the tab is short enough to prove it.
  expect(shell.y).toBeLessThan(dock.y);
});
