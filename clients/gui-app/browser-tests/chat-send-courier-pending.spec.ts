import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";
import {
  chooseQueueSize,
  openQueue,
  QUEUE_CHIP,
} from "./support/message-queue.ts";

/** One animation frame of the sent message's bubble, from the first frame the page knows its id. */
interface SentBubbleFrame {
  /** Whether the bubble was in the page on this frame. */
  readonly present: boolean;
  readonly width: number;
  readonly height: number;
  readonly time: number;
  readonly waiting: number;
  readonly bar: number;
  readonly clock: string;
  readonly room: string;
  readonly fonts: string;
  readonly faded: boolean;
}

declare global {
  interface Window {
    __sentBubbleFrames?: SentBubbleFrame[];
    __stopSentBubbleFrames?: boolean;
  }
}

// A message the person sends into a bot's chat, drawn under the Courier skin
// (the bubble view), shows at once as on its way: the bubble with its time in
// the corner and a thin bar on its bottom edge, before the host has accepted
// it. No status is written on the bubble in any state; the row's hidden live
// region is the one place the words are read, which `statusText` leaves out.

/** A bot's chat in the Focused view, to the transcript and the composer. */
const COURIER_BOT = `?courier&bot=${encodeURIComponent("Deploy bot")}`;

async function openCourier(page: Page): Promise<void> {
  await page.goto(`${fixture("chat-send-follow")}${COURIER_BOT}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("idle");
  });
}

test("a message sent into a bot's chat is drawn as sending before the host accepts it", async ({
  page,
}) => {
  await openCourier(page);
  await page.getByRole("textbox").click();
  await page.keyboard.type("a message on its way");
  await page.keyboard.press("Enter");
  await expect(page.getByText("a message on its way")).toBeVisible();
  await expect(sendingBar(page)).toHaveCount(1);
  await expect(statusText(page)).toHaveCount(0);
  await expect(liveRegionOf(page, "a message on its way")).toHaveText(
    "Sending",
  );
});

// A message parked for a chat its host dropped the records of: built and
// handed on as the tile does, it is drawn as on its way while nothing is
// sent and the host has not been asked yet.
test("a message parked for a chat whose host dropped its records is drawn as sending", async ({
  page,
}) => {
  await openCourier(page);
  await page.evaluate(() => {
    window.__followDriver?.park("a message parked for its host");
  });
  await expect(page.getByText("a message parked for its host")).toBeVisible();
  await expect(sendingBar(page)).toHaveCount(1);
  await expect(statusText(page)).toHaveCount(0);
});

// A message sent into a bot's chat while a turn runs goes into that turn: it
// is a bubble from the press of Enter, and never a queue row.
test("a message sent while a turn runs is a bubble at once, with no queue chip, and stays one bubble through to stored", async ({
  page,
}) => {
  await openCourier(page);
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
  await countQueueMounts(page, QUEUE_CHIP);

  const messageId = await typeAndSend(page, "while it works");
  const expectOneBubble = async (step: string): Promise<void> => {
    await nextFrames(page, 2);
    await expect(rowOf(page, messageId), step).toHaveCount(1);
    await expect(page.getByText("while it works"), step).toHaveCount(1);
    await expect(page.locator(QUEUE_CHIP), step).toHaveCount(0);
  };

  await expectOneBubble("pressed");
  await acknowledgeOnHost(page);
  await expectOneBubble("accepted");
  for (const status of ["steer_requested", "steering"] as const) {
    await page.evaluate(
      ([id, next]) => {
        window.__followDriver?.host.queueStatus(id, next, "same_turn");
      },
      [messageId, status] as const,
    );
    await expectOneBubble(status);
  }
  await dropFromHostQueue(page);
  await expectOneBubble("taken off the queue");
  await storeOnHost(page, messageId);
  await expectOneBubble("stored");
  await expect(stampOf(page, messageId).locator("time")).toHaveCount(1);
  await expect(sendingBar(page)).toHaveCount(0);
  expect(await queueMounts(page)).toBe(0);
});

test("a message the host holds for the next turn is one queue row in the chip until it is stored, then one bubble", async ({
  page,
}) => {
  const messageId = await sendMessage(
    page,
    "running",
    COURIER_BOT,
    "after this one",
  );
  const queueRow = page.getByTestId("queued-message-row");

  await page.evaluate((id) => {
    window.__followDriver?.host.queueStatus(id, "pending", "next_turn");
  }, messageId);
  await openQueue(page);
  await expect(queueRow).toHaveCount(1);
  await expect(queueRow).toContainText("after this one");
  await expect(
    queueRow.getByRole("button", { name: "Edit queued message" }),
  ).toBeVisible();
  await expect(rowOf(page, messageId)).toHaveCount(0);
  await expect(sendingBar(page)).toHaveCount(0);

  await dropFromHostQueue(page);
  await storeOnHost(page, messageId);
  await expect(queueRow).toHaveCount(0);
  await expect(rowOf(page, messageId)).toHaveCount(1);
  await expect(stampOf(page, messageId).locator("time")).toHaveCount(1);
});

const SHORT_BOT = "Deploy bot";
const LONG_BOT =
  "Quarterly infrastructure reliability and cost review assistant for every regional platform team and their on-call rotations worldwide";

const VIEWPORTS = [
  {
    name: "desktop 1280",
    shot: "1280",
    use: { viewport: { width: 1280, height: 900 } },
  },
  {
    name: "phone 390",
    shot: "390",
    use: {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
    },
  },
] as const;

for (const { name, shot, use } of VIEWPORTS) {
  test.describe(name, () => {
    test.use(use);

    // The corner of the person's bubble shows its time from the first paint
    // and never a status; the bar is drawn until the turn takes the message,
    // and the content is at full strength once the host has the message.
    test("a short bot name: the corner reads the time throughout, the bar goes once the turn takes the message", async ({
      page,
    }, testInfo) => {
      const id = await sendMessage(
        page,
        "idle",
        `?courier&bot=${encodeURIComponent(SHORT_BOT)}`,
        "take this next",
      );
      await expect(stampOf(page, id).locator("time")).toHaveCount(1);
      await expect(statusText(page)).toHaveCount(0);
      await expect(sendingBar(page)).toHaveCount(1);
      expect(await contentOpacity(page, id)).toBeLessThan(1);

      await acknowledgeOnHost(page);
      await expect(liveRegionOf(page, "take this next")).toHaveText(
        `Sent · waiting for ${SHORT_BOT}`,
      );
      // Once the host has the message, the waiting bar sits in place of the clock.
      await expect(stampOf(page, id).locator("time")).toHaveCount(0);
      await expect(
        rowOf(page, id).getByTestId("courier-waiting-bar"),
      ).toBeVisible();
      await expect(statusText(page)).toHaveCount(0);
      await expect(sendingBar(page)).toHaveCount(1);
      expect(await contentOpacity(page, id)).toBe(1);
      await nextFrames(page, 3);
      await page.screenshot({
        path: testInfo.outputPath(`v2-${shot}-waiting.png`),
      });

      await expect(rowOf(page, id)).toHaveCount(1);
      await expect(sendingBar(page)).toHaveCount(1);
      await expect(statusText(page)).toHaveCount(0);

      await storeOnHost(page, id);
      await expect(rowOf(page, id)).toHaveCount(1);
      await expect(stampOf(page, id).locator("time")).toHaveCount(1);
      await expect(sendingBar(page)).toHaveCount(0);
      await expect(liveRegionOf(page, "take this next")).toHaveText("");
      await expect(page.getByText(/waiting for/u)).toHaveCount(0);
      await nextFrames(page, 3);
      await page.screenshot({
        path: testInfo.outputPath(`v2-${shot}-taken.png`),
      });
    });

    // A bot's name, however long, is not written on the bubble: the bubble
    // stays within its cap, on no more lines than the message needs, and the
    // page does not overflow.
    test("a long bot name is not written on the bubble, which stays within its cap", async ({
      page,
    }, testInfo) => {
      const id = await sendMessage(
        page,
        "idle",
        `?courier&bot=${encodeURIComponent(LONG_BOT)}`,
        "a message to a bot with a long name",
      );
      await acknowledgeOnHost(page);
      await expect(
        liveRegionOf(page, "a message to a bot with a long name"),
      ).toContainText("Sent · waiting for Quarterly");
      await expect(statusText(page)).toHaveCount(0);
      await nextFrames(page, 3);
      await page.screenshot({
        path: testInfo.outputPath(`v2-${shot}-waiting-long.png`),
      });

      const shape = await rowOf(page, id).evaluate((row) => {
        const stampEl = row.querySelector<HTMLElement>(
          '[data-testid="courier-bubble-stamp"]',
        );
        const frame = row.querySelector<HTMLElement>(
          "[data-user-message-display] > [tabindex]",
        );
        const column = row.querySelector<HTMLElement>(
          "[data-user-message-display]",
        );
        const bubble = frame?.firstElementChild ?? null;
        if (
          stampEl === null ||
          frame === null ||
          column === null ||
          bubble === null
        ) {
          throw new Error("the row has no stamped bubble");
        }
        const stampBox = stampEl.getBoundingClientRect();
        const bubbleBox = bubble.getBoundingClientRect();
        return {
          stampHeight: stampBox.height,
          stampLineHeight: parseFloat(getComputedStyle(stampEl).lineHeight),
          bubbleHeight: bubbleBox.height,
          stampLeft: stampBox.left,
          stampRight: stampBox.right,
          bubbleLeft: bubbleBox.left,
          bubbleRight: bubbleBox.right,
          frameWidth: frame.getBoundingClientRect().width,
          columnWidth: column.getBoundingClientRect().width,
          pageOverflow:
            document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(shape.stampHeight).toBeLessThanOrEqual(shape.stampLineHeight + 1);
      expect(shape.stampLeft).toBeGreaterThanOrEqual(shape.bubbleLeft - 0.5);
      expect(shape.stampRight).toBeLessThanOrEqual(shape.bubbleRight + 0.5);
      expect(shape.frameWidth).toBeLessThanOrEqual(
        shape.columnWidth * 0.86 + 1,
      );
      expect(shape.pageOverflow).toBe(false);
    });

    // With message times hidden only an acknowledged row shows "Waiting" in the corner,
    // no clock is drawn in any state, and the bar shows while on its way.
    test("with times hidden only an acknowledged row shows Waiting in the corner, and the bar shows until the turn takes it", async ({
      page,
    }) => {
      const id = await sendMessage(
        page,
        "idle",
        `?courier&timestamps=hidden&bot=${encodeURIComponent(SHORT_BOT)}`,
        "times are hidden",
      );
      await expect(sendingBar(page)).toHaveCount(1);
      await expect(stampOf(page, id)).toHaveCount(0);
      await expect(rowOf(page, id).locator("time")).toHaveCount(0);
      await acknowledgeOnHost(page);
      await expect(liveRegionOf(page, "times are hidden")).toHaveText(
        `Sent · waiting for ${SHORT_BOT}`,
      );
      await expect(sendingBar(page)).toHaveCount(1);
      await expect(stampOf(page, id)).toHaveCount(1);
      await expect(rowOf(page, id).locator("time")).toHaveCount(0);
      await expect(
        rowOf(page, id).getByTestId("courier-waiting-bar"),
      ).toBeVisible();
      await expect(statusText(page)).toHaveCount(0);

      await storeOnHost(page, id);
      await expect(rowOf(page, id)).toHaveCount(1);
      await expect(sendingBar(page)).toHaveCount(0);
      await expect(page.getByText(/waiting for/u)).toHaveCount(0);
      await expect(rowOf(page, id).locator("time")).toHaveCount(0);
      await expect(stampOf(page, id)).toHaveCount(0);
    });

    // The bubble is one box from its first frame to the turn taking it, for a
    // short and a long text and for a short and a long bot name: every frame
    // of the whole send is read, and a frame sequence is saved.
    for (const bot of [SHORT_BOT, LONG_BOT]) {
      for (const text of [
        "take this next",
        "a much longer message that wraps onto several lines in the bubble, so that any change of its corner would show as a change of its height or of where its last line breaks",
      ]) {
        test(`the bubble keeps its size through sending, waiting and taken: ${
          bot === SHORT_BOT ? "short" : "long"
        } bot name, ${text.length < 40 ? "short" : "long"} text`, async ({
          page,
        }, testInfo) => {
          await page.emulateMedia({ colorScheme: "dark" });
          await page.goto(
            `${fixture("chat-send-follow")}?courier&bot=${encodeURIComponent(bot)}`,
          );
          await page.waitForFunction(
            () => window.__followDriver?.ready === true,
          );
          await page.evaluate(() => {
            document.documentElement.classList.add("dark");
            window.__followDriver?.open("idle");
          });
          // Every frame from the first one on which the page knows the sent
          // message's id: whether its bubble is there, and its box.
          await page.evaluate(() => {
            const frames: SentBubbleFrame[] = [];
            window.__sentBubbleFrames = frames;
            window.__stopSentBubbleFrames = false;
            const record = (bubble: HTMLElement | null): void => {
              if (bubble === null) {
                frames.push({
                  present: false,
                  width: 0,
                  height: 0,
                  time: 0,
                  waiting: 0,
                  bar: 0,
                  clock: "",
                  room: "",
                  fonts: document.fonts.status,
                  faded: false,
                });
                return;
              }
              const box = bubble.getBoundingClientRect();
              frames.push({
                present: true,
                width: box.width,
                height: box.height,
                time: bubble.querySelectorAll("time").length,
                waiting: bubble.querySelectorAll(
                  '[data-testid="courier-waiting"], [data-testid="courier-waiting-send"]',
                ).length,
                bar: bubble.querySelectorAll(
                  '[data-testid="courier-sending-bar"]',
                ).length,
                clock: bubble.querySelector("time")?.textContent ?? "",
                room:
                  bubble
                    .querySelector<HTMLElement>("[data-courier-stamp-frame]")
                    ?.style.getPropertyValue("--courier-stamp") ?? "",
                fonts: document.fonts.status,
                faded:
                  bubble.querySelector(
                    "[data-courier-stamp-body].opacity-55",
                  ) !== null,
              });
            };
            const look = (): void => {
              const sentId = window.__followDriver?.lastMessageId() ?? null;
              if (sentId !== null) {
                record(
                  document.querySelector<HTMLElement>(
                    `[data-message-id="${sentId}"] [data-user-message-display] .rounded-4xl`,
                  ),
                );
              }
              if (window.__stopSentBubbleFrames !== true) {
                requestAnimationFrame(look);
              }
            };
            requestAnimationFrame(look);
          });
          await page.getByRole("textbox").click();
          await page.keyboard.type(text);
          await page.keyboard.press("Enter");
          await page.waitForFunction(
            () => window.__followDriver?.lastMessageId() !== null,
          );
          const id =
            (await page.evaluate(() =>
              window.__followDriver?.lastMessageId(),
            )) ?? "";
          let frameNumber = 0;
          const seq = async (): Promise<void> => {
            frameNumber += 1;
            await page.screenshot({
              path: testInfo.outputPath(
                `seq-${bot === SHORT_BOT ? "short" : "long"}-bot-${
                  text.length < 40 ? "short" : "long"
                }-text-${shot}-${String(frameNumber).padStart(2, "0")}.png`,
              ),
            });
          };
          await expect(stampOf(page, id).locator("time")).toHaveCount(1);
          await seq();
          await nextFrames(page, 4);
          await seq();
          await nextFrames(page, 20);
          await seq();
          await acknowledgeOnHost(page);
          await expect(liveRegionOf(page, text)).toContainText(
            "Sent · waiting",
          );
          await seq();
          await nextFrames(page, 10);
          await seq();
          await nextFrames(page, 3);
          await seq();
          await storeOnHost(page, id);
          await expect(sendingBar(page)).toHaveCount(0);
          await seq();
          await nextFrames(page, 4);
          await seq();
          await nextFrames(page, 20);
          await seq();
          await nextFrames(page, 20);
          await seq();

          const recorded = await page.evaluate(() => {
            window.__stopSentBubbleFrames = true;
            return window.__sentBubbleFrames ?? [];
          });
          expect(recorded.length).toBeGreaterThan(20);
          // The bubble is missing on no frame once it has been drawn; the
          // frames before its first, if any, are counted, not skipped.
          const firstDrawn = recorded.findIndex((frame) => frame.present);
          expect(firstDrawn).toBeGreaterThanOrEqual(0);
          testInfo.annotations.push({
            type: "frames before the bubble's first",
            description: String(firstDrawn),
          });
          const frames = recorded.slice(firstDrawn);
          expect(frames.filter((frame) => !frame.present)).toEqual([]);
          // Where a frame's box differs from the one before it, with what the
          // bubble held then.
          const changes = frames.flatMap((frame, index) => {
            if (index === 0) return [];
            const before = frames[index - 1];
            return before.width === frame.width &&
              before.height === frame.height
              ? []
              : [{ index, before, after: frame }];
          });
          expect(changes).toEqual([]);
          // The corner holds the time or Waiting on every frame, the bar until taken.
          expect(
            frames.every((frame) => frame.time + frame.waiting === 1),
          ).toBe(true);
          expect(frames[0]?.time).toBe(1);
          expect(frames.at(-1)?.time).toBe(1);
          expect(frames[0]?.bar).toBe(1);
          expect(frames[frames.length - 1]?.bar).toBe(0);
        });
      }
    }

    // A reader scrolled up in a long chat does not see the row they read move
    // when the corner changes from the status to the time.
    test("a reader scrolled up keeps the first visible row where it was when the turn takes the message", async ({
      page,
    }) => {
      const id = await sendMessage(
        page,
        "idle",
        `?courier&bot=${encodeURIComponent(SHORT_BOT)}`,
        "scroll check",
      );
      await acknowledgeOnHost(page);
      await expect(liveRegionOf(page, "scroll check")).toContainText(
        "Sent · waiting for",
      );
      // The reader scrolls up with the wheel, as a person does.
      const scroller = page.getByTestId("chat-messages-scroll");
      await scroller.hover();
      await wheelsDelivered(page, [{ deltaX: 0, deltaY: -250 }], 0);
      await scrollSettled(page);

      const firstVisible = (): Promise<{ id: string; top: number }> =>
        page.evaluate(() => {
          const node = document.querySelector<HTMLElement>(
            '[data-testid="chat-messages-scroll"]',
          );
          if (node === null) throw new Error("no scroller");
          const base = node.getBoundingClientRect().top;
          for (const row of node.querySelectorAll<HTMLElement>(
            "[data-message-id]",
          )) {
            const box = row.getBoundingClientRect();
            if (box.bottom > base + 1) {
              return { id: row.dataset.messageId ?? "", top: box.top - base };
            }
          }
          throw new Error("no visible row");
        });
      // Rows scrolled into view are measured over the next frames; the
      // reading position is taken once the list has stopped moving by itself.
      await nextFrames(page, 30);
      await scrollSettled(page);
      const before = await firstVisible();
      await nextFrames(page, 30);
      const unchanged = await firstVisible();
      expect(unchanged.id).toBe(before.id);
      expect(Math.abs(unchanged.top - before.top)).toBeLessThanOrEqual(1);
      await storeOnHost(page, id);
      await expect(stampOf(page, id).locator("time")).toHaveCount(1);
      await scrollSettled(page);
      const after = await firstVisible();
      expect(after.id).toBe(before.id);
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
    });

    // A reader at the end stays at the end, with the bubble fully in view.
    test("a reader at the end stays at the end, with the bubble in view, when the turn takes the message", async ({
      page,
    }) => {
      const id = await sendMessage(
        page,
        "idle",
        `?courier&bot=${encodeURIComponent(SHORT_BOT)}`,
        "end check",
      );
      await acknowledgeOnHost(page);
      await expect(liveRegionOf(page, "end check")).toContainText(
        "Sent · waiting for",
      );
      await storeOnHost(page, id);
      await expect(stampOf(page, id).locator("time")).toHaveCount(1);
      await nextFrames(page, 10);

      const geometry = await page.evaluate((messageId) => {
        const node = document.querySelector<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        const dock = document.querySelector<HTMLElement>(
          "[data-chat-lower-surfaces-overlay]",
        );
        const row =
          node?.querySelector<HTMLElement>(
            `[data-message-id="${messageId}"]`,
          ) ?? null;
        if (node === null || row === null)
          throw new Error("no scroller or row");
        const rowBox = row.getBoundingClientRect();
        const dockTop = dock?.getBoundingClientRect().top ?? Infinity;
        return {
          fromEnd: node.scrollHeight - node.clientHeight - node.scrollTop,
          rowBottom: rowBox.bottom,
          visibleBottom: Math.min(node.getBoundingClientRect().bottom, dockTop),
          rowTop: rowBox.top,
          scrollerTop: node.getBoundingClientRect().top,
        };
      }, id);
      expect(geometry.fromEnd).toBeLessThanOrEqual(2);
      expect(geometry.rowBottom).toBeLessThanOrEqual(
        geometry.visibleBottom + 1,
      );
      expect(geometry.rowTop).toBeGreaterThanOrEqual(geometry.scrollerTop - 1);
    });
  });
}

/** From now on, counts every time a match of `selector` is put in the page, however briefly it stays. */
async function countQueueMounts(page: Page, selector: string): Promise<void> {
  await page.evaluate((matched) => {
    window.__queueMounts = 0;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (node.matches(matched) || node.querySelector(matched) !== null)
          ) {
            window.__queueMounts = (window.__queueMounts ?? 0) + 1;
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }, selector);
}

function queueMounts(page: Page): Promise<number> {
  return page.evaluate(() => window.__queueMounts ?? -1);
}

/** Waits until the list's scroll position has not changed for 10 frames. */
function scrollSettled(page: Page): Promise<void> {
  return page.evaluate(async () => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (node === null) throw new Error("no scroller");
    let last = node.scrollTop;
    for (let still = 0, frames = 0; still < 10; frames += 1) {
      if (frames > 600) throw new Error("the scroll never settled");
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
      still = node.scrollTop === last ? still + 1 : 0;
      last = node.scrollTop;
    }
  });
}

/** The row for a message, by its id. */
function rowOf(page: Page, messageId: string): Locator {
  return page.locator(
    `[data-testid="chat-messages-scroll"] [data-message-id="${messageId}"]`,
  );
}

/** The thin bar over a person's bubble while its message is on its way. */
function sendingBar(page: Page): Locator {
  return page.getByTestId("courier-sending-bar");
}

/**
 * A status written as visible text: the hidden live region (`.sr-only`) is
 * the one place the words are read in a bot's conversation, so it is left out.
 */
function statusText(page: Page): Locator {
  return page
    .getByText(/^(Sending|Setting up|Sent · waiting for)/u)
    .and(page.locator(":not(.sr-only)"));
}

/** The hidden live region of the row holding `text`. */
function liveRegionOf(page: Page, text: string): Locator {
  return page
    .locator("[data-message-id]")
    .filter({ hasText: text })
    .locator('.group\\/message > [role="status"].sr-only');
}

/** The corner of the person's bubble: its time. */
function stampOf(page: Page, messageId: string): Locator {
  return rowOf(page, messageId).getByTestId("courier-bubble-stamp");
}

/** How opaque the bubble's content is drawn: 1 at full strength. */
function contentOpacity(page: Page, messageId: string): Promise<number> {
  return rowOf(page, messageId)
    .locator("[data-courier-stamp-body]")
    .evaluate((body) => parseFloat(getComputedStyle(body).opacity));
}

/** Opens a bot's chat, idle or mid-turn, and sends `text`; returns its message id. */
async function sendMessage(
  page: Page,
  kind: "idle" | "running",
  query: string,
  text: string,
): Promise<string> {
  await page.goto(`${fixture("chat-send-follow")}${query}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate((scenario) => {
    window.__followDriver?.open(scenario);
  }, kind);
  return typeAndSend(page, text);
}

/** Types `text` into the composer, presses Enter and returns its message id. */
async function typeAndSend(page: Page, text: string): Promise<string> {
  await page.getByRole("textbox").click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => window.__followDriver?.lastMessageId() !== null,
  );
  const messageId = await page.evaluate(
    () => window.__followDriver?.lastMessageId() ?? null,
  );
  expect(messageId).not.toBeNull();
  return messageId ?? "";
}

/** The host answers the send, before it stores the message. */
async function acknowledgeOnHost(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__followDriver?.host.sendAcknowledged();
  });
}

/** The host's queue lets go of the message, as a next turn takes it. */
async function dropFromHostQueue(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__followDriver?.host.queueRemoved();
  });
}

/** The host stores the message, after its queue let go. */
async function storeOnHost(page: Page, messageId: string): Promise<void> {
  await page.evaluate((id) => {
    window.__followDriver?.host.acceptNow(id);
  }, messageId);
}

// Observe every mount, including one removed before the next frame.
test("Focused view draws a person's message once, in the conversation while it goes into the running turn and in the queue while it waits, and never lists shell output", async ({
  page,
}) => {
  await chooseQueueSize(page, "full");
  await page.goto(`${fixture("chat-send-follow")}${COURIER_BOT}`);
  await page.waitForFunction("window.__followDriver?.ready === true");
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
  await countQueueMounts(page, '[data-testid="queued-message-rows"]');

  const id = await typeAndSend(page, "ship it");
  const queueRow = page.getByTestId("queued-message-row");
  await nextFrames(page, 2);
  await expect(rowOf(page, id)).toHaveCount(1);
  await expect(queueRow).toHaveCount(0);

  // Each step with the queue rows it draws; otherwise the one copy is a bubble.
  const steps: ReadonlyArray<readonly [() => Promise<void>, number]> = [
    [
      () =>
        page.evaluate((messageId) => {
          window.__followDriver?.host.queueAdded(messageId);
        }, id),
      1,
    ],
    [
      () =>
        page.evaluate(() => {
          window.__followDriver?.host.shellOutputAdded("shell-1");
        }),
      1,
    ],
    [
      () =>
        page.evaluate((messageId) => {
          window.__followDriver?.host.queueStatus(
            messageId,
            "steer_requested",
            "same_turn",
          );
        }, id),
      0,
    ],
    [
      () =>
        page.evaluate((messageId) => {
          window.__followDriver?.host.queueStatus(
            messageId,
            "steering",
            "same_turn",
          );
        }, id),
      0,
    ],
    [
      () =>
        page.evaluate((messageId) => {
          window.__followDriver?.host.queueStatus(
            messageId,
            "injected",
            "same_turn",
          );
        }, id),
      0,
    ],
    [
      () =>
        page.evaluate((messageId) => {
          window.__followDriver?.host.queueStatus(
            messageId,
            "fallback",
            "next_turn",
          );
        }, id),
      1,
    ],
    [() => dropFromHostQueue(page), 1],
    [() => storeOnHost(page, id), 0],
  ];
  for (const [index, [step, queueRows]] of steps.entries()) {
    await step();
    await nextFrames(page, 2);
    await expect(queueRow, `step ${String(index)}`).toHaveCount(queueRows);
    await expect(
      page.getByText("ship it"),
      `step ${String(index)}`,
    ).toHaveCount(1);
  }

  await expect(stampOf(page, id).locator("time")).toHaveCount(1);
  // Once when the host first holds it, and once when it is turned down.
  expect(await queueMounts(page)).toBe(2);

  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueStatus(messageId, "paused", "next_turn");
  }, id);
  await expect(page.getByTestId("probe-run-state")).toHaveAttribute(
    "data-queue-status",
    "paused",
  );
  await expect(rowOf(page, id).getByText("ship it")).toBeVisible();
  // A paused message stays cancellable even where its bubble is saved.
  await expect(queueRow).toHaveCount(1);
  await expect(
    page.getByRole("button", {
      name: /^(Pause|Resume(?: queue)?|Keep paused)$/,
    }),
  ).toHaveCount(0);
});
