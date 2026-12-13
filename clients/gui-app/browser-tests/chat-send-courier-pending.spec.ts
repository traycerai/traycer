import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

// A message the person sends into a bot's chat, drawn under the Courier skin
// (the bubble view), shows at once as on its way: the bubble and its
// "Sending…" mark, before the host has accepted it. Once the host has a
// message the turn has not taken, it reads "Sent · waiting for" the bot.

async function openCourier(page: Page): Promise<void> {
  await page.goto(`${fixture("chat-send-follow")}?courier`);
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
  await expect(page.getByText("Sending…")).toBeVisible();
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
  await expect(page.getByText("Sending…")).toBeVisible();
});

// A message sent into a bot's chat while a turn runs is steered into it. Until
// the host lists it as waiting it reads "Sending…"; then it is the one sent
// message with "Sent · waiting for" the bot, and the queue panel lists no row
// for it.
test("a message sent while a turn runs reads sent and waiting for the bot once the host has it, and is not listed as a queued row", async ({
  page,
}) => {
  const messageId = await sendWhileRunning(page, "?courier", "while it works");

  await expect(page.getByText("while it works")).toHaveCount(1);
  await expect(page.getByText("Sending…")).toBeVisible();
  await queueOnHost(page, messageId);

  await expect(page.getByText("while it works")).toHaveCount(1);
  await expect(stampOf(page, messageId)).toHaveText(
    "Sent · waiting for the bot",
  );
  await expect(page.getByText("Sending…")).toHaveCount(0);
  await expect(page.getByTestId("queued-message-row")).toHaveCount(0);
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

    // The corner of the person's bubble names the bot while the turn has not
    // taken the message, and the content is at full strength; the host's queue
    // lets go first and the stored message follows, and then the corner shows
    // the time.
    test("a short bot name: the corner reads sent and waiting, then the time once the turn takes it", async ({
      page,
    }, testInfo) => {
      const id = await sendWhileRunning(
        page,
        `?courier&bot=${encodeURIComponent(SHORT_BOT)}`,
        "take this next",
      );
      await expect(stampOf(page, id)).toHaveText("Sending…");
      expect(await contentOpacity(page, id)).toBeLessThan(1);

      await queueOnHost(page, id);
      await expect(stampOf(page, id)).toHaveText(
        `Sent · waiting for ${SHORT_BOT}`,
      );
      expect(await contentOpacity(page, id)).toBe(1);
      await expect(page.getByTestId("queued-message-row")).toHaveCount(0);
      await nextFrames(page, 3);
      await page.screenshot({
        path: testInfo.outputPath(`v2-${shot}-waiting.png`),
      });

      // The host's order: its queue lets go first.
      await dropFromHostQueue(page);
      await expect(rowOf(page, id)).toHaveCount(1);
      await expect(stampOf(page, id)).toHaveText(
        `Sent · waiting for ${SHORT_BOT}`,
      );
      await expect(page.getByText(/Sending/u)).toHaveCount(0);

      await storeOnHost(page, id);
      await expect(rowOf(page, id)).toHaveCount(1);
      await expect(stampOf(page, id).locator("time")).toHaveCount(1);
      await expect(stampOf(page, id)).not.toContainText(/Sen[dt]/u);
      await expect(page.getByText(/waiting for/u)).toHaveCount(0);
      await nextFrames(page, 3);
      await page.screenshot({
        path: testInfo.outputPath(`v2-${shot}-taken.png`),
      });
    });

    // A name wider than the bubble ends in an ellipsis inside it: one line,
    // within the bubble, and the bubble no wider than its cap.
    test("a long bot name is cut with an ellipsis inside the bubble, on one line", async ({
      page,
    }, testInfo) => {
      const id = await sendWhileRunning(
        page,
        `?courier&bot=${encodeURIComponent(LONG_BOT)}`,
        "a message to a bot with a long name",
      );
      await queueOnHost(page, id);
      const stamp = stampOf(page, id);
      await expect(stamp).toContainText("Sent · waiting for Quarterly");
      await nextFrames(page, 3);
      await page.screenshot({
        path: testInfo.outputPath(`v2-${shot}-waiting-long.png`),
      });

      const shape = await rowOf(page, id).evaluate((row) => {
        const stampEl = row.querySelector<HTMLElement>(
          '[data-testid="courier-bubble-stamp"]',
        );
        const label = stampEl?.querySelector<HTMLElement>("span") ?? null;
        const frame = row.querySelector<HTMLElement>(
          '[data-user-message-display] > [tabindex="-1"]',
        );
        const column = row.querySelector<HTMLElement>(
          "[data-user-message-display]",
        );
        const bubble = frame?.firstElementChild ?? null;
        if (
          stampEl === null ||
          label === null ||
          frame === null ||
          column === null ||
          bubble === null
        ) {
          throw new Error("the row has no stamped bubble");
        }
        const stampBox = stampEl.getBoundingClientRect();
        const bubbleBox = bubble.getBoundingClientRect();
        return {
          overflowing: label.scrollWidth > label.clientWidth,
          labelHeight: label.getBoundingClientRect().height,
          labelLineHeight: parseFloat(getComputedStyle(label).lineHeight),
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
      expect(shape.overflowing).toBe(true);
      expect(shape.labelHeight).toBeLessThanOrEqual(shape.labelLineHeight + 1);
      expect(shape.stampLeft).toBeGreaterThanOrEqual(shape.bubbleLeft - 0.5);
      expect(shape.stampRight).toBeLessThanOrEqual(shape.bubbleRight + 0.5);
      expect(shape.frameWidth).toBeLessThanOrEqual(
        shape.columnWidth * 0.86 + 1,
      );
      expect(shape.pageOverflow).toBe(false);
    });

    // With message times hidden, a waiting message still says whom it waits
    // for, and once the turn takes it nothing is drawn in the corner.
    test("with times hidden the waiting label shows and no time shows after the turn takes it", async ({
      page,
    }) => {
      const id = await sendWhileRunning(
        page,
        `?courier&timestamps=hidden&bot=${encodeURIComponent(SHORT_BOT)}`,
        "times are hidden",
      );
      await queueOnHost(page, id);
      await expect(stampOf(page, id)).toHaveText(
        `Sent · waiting for ${SHORT_BOT}`,
      );

      await dropFromHostQueue(page);
      await storeOnHost(page, id);
      await expect(rowOf(page, id)).toHaveCount(1);
      await expect(page.getByText(/waiting for/u)).toHaveCount(0);
      await expect(rowOf(page, id).locator("time")).toHaveCount(0);
      await expect(stampOf(page, id)).toHaveCount(0);
    });

    // A reader scrolled up in a long chat does not see the row they read move
    // when the corner changes from the status to the time.
    test("a reader scrolled up keeps the first visible row where it was when the turn takes the message", async ({
      page,
    }) => {
      const id = await sendWhileRunning(
        page,
        `?courier&bot=${encodeURIComponent(SHORT_BOT)}`,
        "scroll check",
      );
      await queueOnHost(page, id);
      await expect(stampOf(page, id)).toContainText("Sent · waiting for");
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
      await dropFromHostQueue(page);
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
      const id = await sendWhileRunning(
        page,
        `?courier&bot=${encodeURIComponent(SHORT_BOT)}`,
        "end check",
      );
      await queueOnHost(page, id);
      await expect(stampOf(page, id)).toContainText("Sent · waiting for");
      await dropFromHostQueue(page);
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

/** The corner of the person's bubble: its status, or its time. */
function stampOf(page: Page, messageId: string): Locator {
  return rowOf(page, messageId).getByTestId("courier-bubble-stamp");
}

/** How opaque the bubble's content is drawn: 1 at full strength. */
function contentOpacity(page: Page, messageId: string): Promise<number> {
  return rowOf(page, messageId)
    .locator("[data-courier-stamp-body]")
    .evaluate((body) => parseFloat(getComputedStyle(body).opacity));
}

/** Opens a bot's chat mid-turn and sends `text`; returns its message id. */
async function sendWhileRunning(
  page: Page,
  query: string,
  text: string,
): Promise<string> {
  await page.goto(`${fixture("chat-send-follow")}${query}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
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

/** The host lists the message as waiting in its queue. */
async function queueOnHost(page: Page, messageId: string): Promise<void> {
  await page.evaluate((id) => {
    window.__followDriver?.host.queueAdded(id);
  }, messageId);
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

// The Message queue block is drawn in a bot's chat only while the queue, or an
// item in it, is paused: nothing merely waiting or on its way to its turn
// mounts it, not even for one frame. A MutationObserver started before the
// send counts every mount of the block through each state the host can send.
test("a message sent while a turn runs never mounts the queue block, whatever the host does with it, until something is paused", async ({
  page,
}) => {
  await page.goto(
    `${fixture("chat-send-follow")}?courier&bot=${encodeURIComponent("Deploy bot")}`,
  );
  await page.waitForFunction("window.__followDriver?.ready === true");
  await page.evaluate(() => {
    window.__followDriver?.open("running");
    window.__queueBlockAppearances = 0;
    const blockSelector =
      '[data-testid="queued-message-rows"], [data-testid="queued-message-row"]';
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (node.matches(blockSelector) ||
              node.querySelector(blockSelector) !== null)
          ) {
            window.__queueBlockAppearances =
              (window.__queueBlockAppearances ?? 0) + 1;
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });

  await page.getByRole("textbox").click();
  await page.keyboard.type("ship it");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => window.__followDriver?.lastMessageId() !== null,
  );
  const id =
    (await page.evaluate(() => window.__followDriver?.lastMessageId())) ?? "";
  expect(id).not.toBe("");
  await nextFrames(page, 2);

  const steps: ReadonlyArray<() => Promise<void>> = [
    () =>
      page.evaluate((messageId) => {
        window.__followDriver?.host.queueAdded(messageId);
      }, id),
    () =>
      page.evaluate(() => {
        window.__followDriver?.host.shellOutputAdded("shell-1");
      }),
    () =>
      page.evaluate((messageId) => {
        window.__followDriver?.host.queueStatus(
          messageId,
          "steer_requested",
          "same_turn",
        );
      }, id),
    () =>
      page.evaluate((messageId) => {
        window.__followDriver?.host.queueStatus(
          messageId,
          "steering",
          "same_turn",
        );
      }, id),
    () =>
      page.evaluate((messageId) => {
        window.__followDriver?.host.queueStatus(
          messageId,
          "injected",
          "same_turn",
        );
      }, id),
    () =>
      page.evaluate((messageId) => {
        window.__followDriver?.host.queueStatus(
          messageId,
          "fallback",
          "next_turn",
        );
      }, id),
    () => dropFromHostQueue(page),
    () => storeOnHost(page, id),
  ];
  for (const step of steps) {
    await step();
    await nextFrames(page, 2);
  }

  await expect(stampOf(page, id).locator("time")).toHaveCount(1);
  await expect(page.getByText("ship it")).toBeVisible();
  expect(await page.evaluate(() => window.__queueBlockAppearances)).toBe(0);

  // The observer is live: a paused item does mount the block, with Resume.
  await page.evaluate(() => {
    window.__followDriver?.host.queueStatus(
      "paused-check",
      "paused",
      "next_turn",
    );
  });
  await expect(page.getByTestId("queued-message-rows")).toBeVisible();
  await expect(page.getByRole("button", { name: /Resume/ })).toBeVisible();
  expect(
    await page.evaluate(() => window.__queueBlockAppearances),
  ).toBeGreaterThan(0);
});
