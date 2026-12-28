import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's conversation draws a waiting bar in place of the time of a message the host
// holds for the next turn, and a tap on it opens the steer dialog. Real input
// in Chrome decides what jsdom cannot: where the dialog's send button lands
// under a finger, what Enter does on the focused button, and which control a
// press just above the time reaches.
//
// Drives `src/__tests__/browser/chat-send-follow.html?courier&waiting`: the
// real store, transcript and dialog, with `window.__waitingDialog` counting
// the sends the dialog answered.

test.use({ colorScheme: "dark" });

const LONG_MESSAGE = Array.from(
  { length: 16 },
  (_, index) => `Sentence ${String(index + 1)} of a long message that wraps.`,
).join(" ");

async function openRunning(
  page: Page,
  waitingParam: "end_turn" | "send_now",
): Promise<void> {
  const waitingQuery =
    waitingParam === "send_now" ? "waiting=send-now" : "waiting";
  await page.goto(
    `${fixture("chat-send-follow")}?courier&${waitingQuery}&bot=${encodeURIComponent("Deploy bot")}`,
  );
  await page.waitForFunction("window.__followDriver?.ready === true");
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
}

/** Sends `text` through the composer and returns its minted message id. */
async function sendThroughComposer(page: Page, text: string): Promise<string> {
  const previousId = await page.evaluate(
    () => window.__followDriver?.lastMessageId() ?? null,
  );
  await page.getByRole("textbox").click();
  await page.keyboard.insertText(text);
  // On a phone, Return adds a line; the composer's button sends.
  const queue = page.getByRole("button", { name: "Queue", exact: true });
  if ((await queue.count()) > 0) await queue.click();
  else await page.keyboard.press("Enter");
  await page.waitForFunction((prev) => {
    const next = window.__followDriver?.lastMessageId() ?? null;
    return next !== null && next !== prev;
  }, previousId);
  return page.evaluate(() => {
    const id = window.__followDriver?.lastMessageId() ?? "";
    if (id === "") throw new Error("send produced no message id");
    return id;
  });
}

/** Sends `text` and has the host hold it for the next turn. */
async function sendHeldForNextTurn(page: Page, text: string): Promise<void> {
  const id = await sendThroughComposer(page, text);
  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueStatus(messageId, "pending", "next_turn");
  }, id);
  await expect(page.getByTestId("courier-waiting-send")).toBeVisible();
}

/**
 * Sends a message held as a same-turn steer, verifies the plain waiting bar
 * appears, then stores it and verifies the bar clears without changing the
 * bubble's height.
 */
async function expectSteerWaitingKeepsBubbleHeight(page: Page): Promise<void> {
  const id = await sendThroughComposer(
    page,
    "Check the deploy log and keep the branch clean until CI passes",
  );
  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueStatus(
      messageId,
      "steer_requested",
      "same_turn",
    );
  }, id);

  const waiting = page.getByTestId("courier-waiting");
  await expect(waiting).toBeVisible();
  await expect(waiting.getByTestId("courier-waiting-bar")).toBeVisible();
  await expect(page.getByTestId("courier-waiting-send")).toHaveCount(0);

  const bubble = page.locator(
    `[data-message-id="${id}"] [data-user-message-display] .rounded-4xl`,
  );
  const before = await bubble.boundingBox();
  if (before === null) throw new Error("sent bubble is not drawn");

  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueRemoved();
    window.__followDriver?.host.acceptNow(messageId);
  }, id);

  await expect(waiting).toHaveCount(0);
  await nextFrames(page, 2);
  const after = await bubble.boundingBox();
  if (after === null) throw new Error("stored bubble is not drawn");
  expect(after.height).toBe(before.height);
}

function sentFromDialog(page: Page): Promise<number> {
  return page.evaluate(() => window.__waitingDialog?.steered.length ?? -1);
}

function openedFromDialog(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => [...(window.__waitingDialog?.opened ?? [])]);
}

test("Enter on the dialog's focused Wait closes it and sends nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openRunning(page, "end_turn");
  await sendHeldForNextTurn(page, "Use Codex for the rest of this");

  await page.getByTestId("courier-waiting-send").click();
  await page.getByRole("button", { name: /^Wait/ }).focus();
  await page.keyboard.press("Enter");

  await expect(page.getByTestId("steer-settings-conflict-dialog")).toHaveCount(
    0,
  );
  expect(await sentFromDialog(page)).toBe(0);
});

test("same-turn steer shows the plain waiting bar and keeps the bubble height unchanged once stored", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openRunning(page, "end_turn");
  await expectSteerWaitingKeepsBubbleHeight(page);
});

test("hover shows the Waiting. Send now tooltip and a double click opens one dialog without sending", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openRunning(page, "send_now");
  await sendHeldForNextTurn(page, "Send this into the running turn");

  const waiting = page.getByTestId("courier-waiting-send");
  await waiting.hover();
  await expect(
    page.getByRole("tooltip", { name: "Waiting. Send now" }),
  ).toBeVisible();

  await waiting.dblclick();
  await expect(page.getByTestId("steer-settings-conflict-dialog")).toHaveCount(
    1,
  );
  expect(await sentFromDialog(page)).toBe(0);
});

for (const width of [390, 320]) {
  test.describe(`a phone ${String(width)} wide`, () => {
    test.use({ hasTouch: true, isMobile: true });

    test("a double tap on Waiting does not end the turn, a later tap on the button does", async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");
      await sendHeldForNextTurn(page, LONG_MESSAGE);
      const waiting = page.getByTestId("courier-waiting-send");
      const box = await waiting.boundingBox();
      if (box === null) throw new Error("Waiting is not drawn");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;

      // Freeze before opening so the guard measures only the requested gap,
      // even when Playwright takes time to locate the button and deliver the tap.
      const tapWaiting = async (gapMs: number) => {
        const now = await page.evaluate(() => Date.now());
        await page.clock.pauseAt(now + 5_000);
        await page.touchscreen.tap(x, y);
        await expect(
          page.getByTestId("steer-settings-conflict-confirm"),
        ).toBeVisible();
        await page.clock.runFor(gapMs);
      };

      for (const gapMs of [100, 300]) {
        await tapWaiting(gapMs);
        // The second tap lands on the send button wherever the dialog draws
        // it: under the finger at 390, above it at 320 where the footer
        // stacks.
        const target = await page.evaluate(() => {
          const button = document.querySelector(
            '[data-testid="steer-settings-conflict-confirm"]',
          );
          if (button === null) return null;
          const rect = button.getBoundingClientRect();
          const px = rect.left + rect.width / 2;
          const py = rect.top + rect.height / 2;
          const hit = document.elementFromPoint(px, py)?.closest("button");
          return hit === button ? { px, py } : null;
        });
        if (target === null) {
          throw new Error("the dialog's send button is not the hit target");
        }
        await page.touchscreen.tap(target.px, target.py);
        await page.clock.resume();
        await nextFrames(page, 5);
        expect(await sentFromDialog(page)).toBe(0);
        await page.keyboard.press("Escape");
        await expect(
          page.getByTestId("steer-settings-conflict-dialog"),
        ).toHaveCount(0);
      }

      await tapWaiting(700);
      const confirm = await page
        .getByTestId("steer-settings-conflict-confirm")
        .boundingBox();
      if (confirm === null) throw new Error("the dialog's button is not drawn");
      await page.touchscreen.tap(
        confirm.x + confirm.width / 2,
        confirm.y + confirm.height / 2,
      );
      await page.clock.resume();
      await nextFrames(page, 5);
      expect(await sentFromDialog(page)).toBe(1);
    });

    test("a press at the bottom of Show more reaches Show more, not Waiting", async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");
      await sendHeldForNextTurn(page, LONG_MESSAGE);
      const more = await page
        .getByRole("button", { name: /Show more/ })
        .boundingBox();
      if (more === null) throw new Error("Show more is not drawn");

      const hit = await page.evaluate(
        ([px, py]) =>
          document.elementFromPoint(px, py)?.closest("button")?.textContent ??
          null,
        [more.x + more.width / 2, more.y + more.height - 1],
      );

      expect(hit).toMatch(/Show more/);
    });

    test("same-turn steer shows the plain waiting bar and keeps the bubble height unchanged once stored", async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");
      await expectSteerWaitingKeepsBubbleHeight(page);
    });

    test("Waiting button stays inside its row, is at least 40px tall inline, and only taps inside it open that message's dialog", async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");

      const firstId = await sendThroughComposer(
        page,
        "Check the deploy log and keep the branch clean until CI passes",
      );
      const secondId = await sendThroughComposer(
        page,
        "Then tag the release once the checks turn green",
      );
      await page.evaluate(
        ([id1, id2]) => {
          window.__followDriver?.host.queueStatus(id1, "pending", "next_turn");
          window.__followDriver?.host.queueStatus(id2, "pending", "next_turn");
        },
        [firstId, secondId] as const,
      );

      const firstButton = page.locator(
        `[data-message-id="${firstId}"] [data-testid="courier-waiting-send"]`,
      );
      const secondButton = page.locator(
        `[data-message-id="${secondId}"] [data-testid="courier-waiting-send"]`,
      );
      await expect(firstButton).toBeVisible();
      await expect(secondButton).toBeVisible();
      await nextFrames(page, 2);

      const geom = await page.evaluate(
        ([id1, id2]) => {
          const readButton = (button: HTMLElement) => {
            const rect = button.getBoundingClientRect();
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            };
          };
          const btn1 = document.querySelector<HTMLElement>(
            `[data-message-id="${id1}"] [data-testid="courier-waiting-send"]`,
          );
          const btn2 = document.querySelector<HTMLElement>(
            `[data-message-id="${id2}"] [data-testid="courier-waiting-send"]`,
          );
          if (btn1 === null || btn2 === null) {
            throw new Error("Waiting buttons are not drawn");
          }
          const row1 = btn1.closest<HTMLElement>("[data-row-key]");
          const row2 = btn2.closest<HTMLElement>("[data-row-key]");
          const frame1 = btn1.closest<HTMLElement>(
            "[data-courier-stamp-frame]",
          );
          if (row1 === null || row2 === null || frame1 === null) {
            throw new Error("Row or stamp frame not found");
          }
          const r1 = row1.getBoundingClientRect();
          const r2 = row2.getBoundingClientRect();
          return {
            button1: readButton(btn1),
            button2: readButton(btn2),
            row1: {
              left: r1.left,
              right: r1.right,
              top: r1.top,
              bottom: r1.bottom,
            },
            row2: {
              left: r2.left,
              right: r2.right,
              top: r2.top,
              bottom: r2.bottom,
            },
            inline1: frame1.hasAttribute("data-courier-stamp-inline"),
          };
        },
        [firstId, secondId] as const,
      );

      testInfo.annotations.push({
        type: "waiting-hit-area",
        description: `${geom.button1.width.toFixed(2)}x${geom.button1.height.toFixed(2)} (inline=${String(geom.inline1)})`,
      });
      console.warn(
        `[phone ${String(width)}] Waiting button: width=${geom.button1.width.toFixed(2)}px height=${geom.button1.height.toFixed(2)}px inline=${String(geom.inline1)}`,
      );

      // Entirely inside its own row and clear of the next row.
      expect(geom.button1.top).toBeGreaterThanOrEqual(geom.row1.top);
      expect(geom.button1.bottom).toBeLessThanOrEqual(geom.row1.bottom);
      expect(geom.button1.left).toBeGreaterThanOrEqual(geom.row1.left);
      expect(geom.button1.right).toBeLessThanOrEqual(geom.row1.right);
      expect(geom.button1.bottom).toBeLessThanOrEqual(geom.row2.top - 4);

      expect(geom.inline1).toBe(true);
      expect(
        geom.button1.height,
        `Waiting button height was ${geom.button1.height.toFixed(2)}px, expected >= 40px`,
      ).toBeGreaterThanOrEqual(40);

      const expectedQueueItemId = `queue-${firstId}`;
      const insidePoints: ReadonlyArray<readonly [string, number, number]> = [
        [
          "centre",
          geom.button1.left + geom.button1.width / 2,
          geom.button1.top + geom.button1.height / 2,
        ],
        ["top-left", geom.button1.left + 1, geom.button1.top + 1],
        ["top-right", geom.button1.right - 1, geom.button1.top + 1],
        ["bottom-left", geom.button1.left + 1, geom.button1.bottom - 1],
        ["bottom-right", geom.button1.right - 1, geom.button1.bottom - 1],
      ];

      for (const [label, px, py] of insidePoints) {
        const before = (await openedFromDialog(page)).length;
        await page.touchscreen.tap(px, py);
        await expect(
          page.getByTestId("steer-settings-conflict-dialog"),
          `tap at ${label} (${px.toFixed(1)}, ${py.toFixed(1)}) should open dialog`,
        ).toHaveCount(1);
        const opened = await openedFromDialog(page);
        expect(opened).toHaveLength(before + 1);
        expect(opened.at(-1)).toBe(expectedQueueItemId);
        await page.keyboard.press("Escape");
        await expect(
          page.getByTestId("steer-settings-conflict-dialog"),
        ).toHaveCount(1);
        await page.getByTestId("steer-settings-conflict-dialog").waitFor({
          state: "detached",
        });
      }

      const outsidePoints: ReadonlyArray<readonly [string, number, number]> = [
        [
          "above-top",
          geom.button1.left + geom.button1.width / 2,
          geom.button1.top - 2,
        ],
        [
          "left-of-left",
          geom.button1.left - 2,
          geom.button1.top + geom.button1.height / 2,
        ],
      ];

      for (const [label, px, py] of outsidePoints) {
        const before = (await openedFromDialog(page)).length;
        await page.touchscreen.tap(px, py);
        await nextFrames(page, 3);
        await expect(
          page.getByTestId("steer-settings-conflict-dialog"),
          `tap at ${label} (${px.toFixed(1)}, ${py.toFixed(1)}) should not open dialog`,
        ).toHaveCount(0);
        expect(await openedFromDialog(page)).toHaveLength(before);
      }

      const nextBubbleTop = await page
        .locator(`[data-message-id="${secondId}"] [data-courier-bubble-box]`)
        .evaluate((bubble) => bubble.getBoundingClientRect().top);
      const beforeNextBubbleTap = (await openedFromDialog(page)).length;
      await page.touchscreen.tap(
        geom.button2.left + geom.button2.width / 2,
        nextBubbleTop + 2,
      );
      await expect(
        page.getByTestId("steer-settings-conflict-dialog"),
      ).toHaveCount(0);
      expect(await openedFromDialog(page)).toHaveLength(beforeNextBubbleTap);
    });

    test("a link at the end of the last line still receives taps instead of Waiting", async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");

      const id = await sendThroughComposer(
        page,
        "see https://example.com/docs ",
      );
      await page.evaluate((messageId) => {
        window.__followDriver?.host.queueStatus(
          messageId,
          "pending",
          "next_turn",
        );
      }, id);

      const waiting = page.locator(
        `[data-message-id="${id}"] [data-testid="courier-waiting-send"]`,
      );
      const link = page.locator(
        `[data-message-id="${id}"] a[href="https://example.com/docs"]`,
      );
      await expect(waiting).toBeVisible();
      await expect(link).toBeVisible();
      await nextFrames(page, 2);

      const linkBox = await link.boundingBox();
      if (linkBox === null) throw new Error("link is not drawn");
      const cx = linkBox.x + linkBox.width / 2;
      const cy = linkBox.y + linkBox.height / 2;

      const hitHref = await page.evaluate(
        ([px, py]) =>
          document
            .elementFromPoint(px, py)
            ?.closest("a")
            ?.getAttribute("href") ?? null,
        [cx, cy] as const,
      );
      expect(hitHref).toBe("https://example.com/docs");

      // Prevent navigation so we can verify tapping the link opens no Waiting dialog.
      await page.evaluate((messageId) => {
        const anchor = document.querySelector<HTMLAnchorElement>(
          `[data-message-id="${messageId}"] a[href="https://example.com/docs"]`,
        );
        anchor?.addEventListener("click", (event) => {
          event.preventDefault();
        });
      }, id);

      const hitPoints = [[cx, cy] as const];
      const waitingBox = await waiting.boundingBox();
      if (
        waitingBox !== null &&
        Math.abs(waitingBox.y - linkBox.y) < linkBox.height
      ) {
        hitPoints.push([linkBox.x + linkBox.width - 1, cy]);
      }
      for (const [x, y] of hitPoints) {
        const hit = await page.evaluate(
          ([px, py]) =>
            document
              .elementFromPoint(px, py)
              ?.closest("a")
              ?.getAttribute("href") ?? null,
          [x, y] as const,
        );
        expect(hit).toBe("https://example.com/docs");
        await page.touchscreen.tap(x, y);
        await expect(
          page.getByTestId("steer-settings-conflict-dialog"),
        ).toHaveCount(0);
        expect(await openedFromDialog(page)).toEqual([]);
      }
    });
  });
}
