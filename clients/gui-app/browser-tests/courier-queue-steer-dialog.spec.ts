import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  fixture,
  nextFrames,
  waitForFiniteAnimations,
} from "./support/fixtures.ts";
import { openQueue } from "./support/message-queue.ts";

// In a bot's Focused chat, Steer on a person's queue row opens the steer
// dialog. Real input in Chrome decides what jsdom cannot: where the dialog's
// send button lands under a finger, and what Enter does on the focused button.
//
// Drives `src/__tests__/browser/chat-send-follow.html?courier&waiting`: the
// real store, queue panel and dialog, with `window.__waitingDialog` counting
// the sends the dialog answered.

test.use({ colorScheme: "dark" });

const LONG_MESSAGE = Array.from(
  { length: 16 },
  (_, index) => `Sentence ${String(index + 1)} of a long message that wraps.`,
).join(" ");

async function openRunning(page: Page): Promise<void> {
  await page.goto(
    `${fixture("chat-send-follow")}?courier&waiting&bot=${encodeURIComponent("Deploy bot")}`,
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

function steerButton(page: Page): Locator {
  return page.getByRole("button", { name: "Steer queued message now" });
}

/** Sends `text` and has the host hold it for the next turn. */
async function sendHeldForNextTurn(page: Page, text: string): Promise<void> {
  const id = await sendThroughComposer(page, text);
  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueStatus(messageId, "pending", "next_turn");
  }, id);
  await openQueue(page);
  await expect(steerButton(page)).toBeVisible();
}

function sentFromDialog(page: Page): Promise<number> {
  return page.evaluate(() => window.__waitingDialog?.steered.length ?? -1);
}

test("Enter on the dialog's focused Wait closes it and sends nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openRunning(page);
  await sendHeldForNextTurn(page, "Use Codex for the rest of this");

  await steerButton(page).click();
  await page.getByRole("button", { name: /^Wait/ }).focus();
  await page.keyboard.press("Enter");

  await expect(page.getByTestId("steer-settings-conflict-dialog")).toHaveCount(
    0,
  );
  expect(await sentFromDialog(page)).toBe(0);
});

for (const width of [390, 320]) {
  test.describe(`a phone ${String(width)} wide`, () => {
    test.use({ hasTouch: true, isMobile: true });

    test("a double tap on Steer does not end the turn, a later tap on the button does", async ({
      page,
    }) => {
      await page.clock.install();
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page);
      await sendHeldForNextTurn(page, LONG_MESSAGE);
      const steer = steerButton(page);
      // The opened list takes its place a frame after its rows are drawn.
      await waitForFiniteAnimations(page);
      const box = await steer.boundingBox();
      if (box === null) throw new Error("Steer is not drawn");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;

      // Freeze before opening so the guard measures only the requested gap,
      // even when Playwright takes time to locate the button and deliver the tap.
      const tapSteer = async (gapMs: number) => {
        const now = await page.evaluate(() => Date.now());
        await page.clock.pauseAt(now + 5_000);
        await page.touchscreen.tap(x, y);
        await expect(
          page.getByTestId("steer-settings-conflict-confirm"),
        ).toBeVisible();
        await page.clock.runFor(gapMs);
      };

      for (const gapMs of [100, 300]) {
        await tapSteer(gapMs);
        // The second tap lands on the send button wherever the dialog draws
        // it.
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
        // Past the dialog's opening guard, so a refused tap that acts late shows.
        await page.clock.runFor(1_000);
        await page.clock.resume();
        await nextFrames(page, 5);
        expect(await sentFromDialog(page)).toBe(0);
        await page.keyboard.press("Escape");
        await expect(
          page.getByTestId("steer-settings-conflict-dialog"),
        ).toHaveCount(0);
      }

      await tapSteer(700);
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
  });
}
