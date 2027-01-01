import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { expectQueued } from "./support/message-queue.ts";

async function openRunningChat(page: Page, search: string): Promise<void> {
  await page.goto(`${fixture("chat-send-follow")}${search}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
  await expect(page.getByRole("textbox")).toBeVisible();
  await nextFrames(page, 2);
}

async function lastMessageId(page: Page): Promise<string | null> {
  return page.evaluate(() => window.__followDriver?.lastMessageId() ?? null);
}

async function stopCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    if (window.__followDriver === undefined) throw new Error("no driver");
    return window.__followDriver.stops();
  });
}

async function wireMessageSends(page: Page): Promise<number> {
  return page.evaluate(() => {
    if (window.__followDriver === undefined) throw new Error("no driver");
    return window.__followDriver.wireMessageSends();
  });
}

test.describe("phone composer mid-turn", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  test("sends a draft entered after Stop only when the turn settles", async ({
    page,
  }) => {
    await openRunningChat(page, "");

    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await stop.tap();
    expect(await stopCount(page)).toBe(1);
    await page.evaluate(() =>
      window.__followDriver?.host.earlierTurnStopping(),
    );
    await expect(
      page.getByRole("button", { name: "Stopping", exact: true }),
    ).toBeVisible();

    const editor = page.getByRole("textbox");
    await editor.tap();
    await page.keyboard.type("send after stop settles");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await nextFrames(page, 2);
    expect(await wireMessageSends(page)).toBe(0);

    await page.evaluate(() => window.__followDriver?.host.earlierTurnEnded());
    await expect.poll(() => wireMessageSends(page)).toBe(1);
    await nextFrames(page, 2);
    expect(await wireMessageSends(page)).toBe(1);
  });

  test("shows a single enabled Stop button while a turn runs with an empty composer", async ({
    page,
  }) => {
    await openRunningChat(page, "");

    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toHaveCount(1);
    await expect(stop).toBeVisible();
    await expect(stop).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Queue", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Send", exact: true }),
    ).toHaveCount(0);
  });

  test("swaps Stop for Queue while typing a multiline draft and restores enabled Stop when cleared", async ({
    page,
  }) => {
    await openRunningChat(page, "?focus-row");

    const editor = page.getByRole("textbox");
    await editor.tap();
    await page.keyboard.type("first line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second line");

    const lines = (await editor.innerText())
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    expect(lines).toEqual(["first line", "second line"]);

    const queue = page.getByRole("button", { name: "Queue", exact: true });
    await expect(queue).toHaveCount(1);
    await expect(queue).toBeVisible();
    await expect(queue).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Stop", exact: true }),
    ).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");

    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toHaveCount(1);
    await expect(stop).toBeVisible();
    await expect(stop).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Queue", exact: true }),
    ).toHaveCount(0);
  });

  test("tapping Queue twice quickly in the same spot queues once and does not stop the turn", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
    await page.goto(fixture("chat-send-follow"));
    await page.waitForFunction(() => window.__followDriver?.ready === true);
    await page.evaluate(() => {
      window.__followDriver?.open("running");
    });
    const editor = page.getByRole("textbox");
    await expect(editor).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const message = "double-tap queue check";
    await editor.tap();
    await page.keyboard.type(message);

    const queue = page.getByRole("button", { name: "Queue", exact: true });
    await expect(queue).toBeVisible();
    await expect(queue).toBeEnabled();
    const point = await centreOf(queue);

    await page.touchscreen.tap(point.x, point.y);
    await page.clock.runFor(0);
    const firstMessageId = await lastMessageId(page);
    expect(firstMessageId).not.toBeNull();

    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();

    await page.touchscreen.tap(point.x, point.y);
    await page.clock.runFor(0);

    expect(await stopCount(page)).toBe(0);
    expect(await lastMessageId(page)).toBe(firstMessageId);
    await expectQueued(page, 1);
    await expect(
      page.getByRole("button", { name: "Queue", exact: true }),
    ).toHaveCount(0);
    await expect(stop).toHaveCount(1);
    await expect(stop).toBeVisible();
    await expect(stop).toBeDisabled();

    await page.clock.runFor(499);
    await expect(stop).toBeDisabled();

    await page.clock.runFor(1);
    await expect(stop).toBeEnabled();
  });

  test("gives the running Stop button a 44 px touch area clear of the neighbour to its left", async ({
    page,
  }) => {
    await openRunningChat(page, "");

    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    const box = await stop.boundingBox();
    if (box === null) throw new Error("Stop button has no layout box");

    const hitOnToolbar = await page.evaluate(({ x, y, width, height }) => {
      const cx = x + width / 2;
      const cy = y + height / 2;
      const hitsStop = (px: number, py: number): boolean => {
        const el = document.elementFromPoint(px, py);
        return (
          el !== null && el.closest('[data-testid="chat-stop-button"]') !== null
        );
      };
      const stopEl = document.querySelector('[data-testid="chat-stop-button"]');
      let nearestLeftRight: number | null = null;
      for (const button of document.querySelectorAll("button")) {
        if (button === stopEl) continue;
        const rect = button.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.bottom <= y || rect.top >= y + height) continue;
        if (rect.right > x + 1) continue;
        if (nearestLeftRight === null || rect.right > nearestLeftRight) {
          nearestLeftRight = rect.right;
        }
      }
      return {
        left5: hitsStop(x - 5, cy),
        right5: hitsStop(x + width + 5, cy),
        top5: hitsStop(cx, y - 5),
        bottom5: hitsStop(cx, y + height + 5),
        left8: hitsStop(x - 8, cy),
        offViewport: hitsStop(-50, cy),
        leftGap: nearestLeftRight === null ? null : x - nearestLeftRight,
      };
    }, box);

    expect(hitOnToolbar.left5).toBe(true);
    expect(hitOnToolbar.right5).toBe(true);
    expect(hitOnToolbar.top5).toBe(true);
    expect(hitOnToolbar.bottom5).toBe(true);
    expect(hitOnToolbar.left8).toBe(false);
    expect(hitOnToolbar.offViewport).toBe(false);
    expect(hitOnToolbar.leftGap).not.toBeNull();
    expect(hitOnToolbar.leftGap).toBeGreaterThanOrEqual(11.5);

    await openRunningChat(page, "?focus-row");

    const focusStop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(focusStop).toBeVisible();
    const focusBox = await focusStop.boundingBox();
    if (focusBox === null) throw new Error("focus-row Stop has no layout box");

    const hitOnFocusRow = await page.evaluate(({ x, y, width, height }) => {
      const cx = x + width / 2;
      const cy = y + height / 2;
      const hitAt = (px: number, py: number): Element | null =>
        document.elementFromPoint(px, py);
      const hitsStop = (px: number, py: number): boolean => {
        const el = hitAt(px, py);
        return (
          el !== null && el.closest('[data-testid="chat-stop-button"]') !== null
        );
      };
      const topEl = hitAt(cx, y - 5);
      return {
        left5: hitsStop(x - 5, cy),
        left8: hitsStop(x - 8, cy),
        top5StopOrGrabber:
          topEl !== null &&
          topEl.closest(
            '[data-testid="chat-stop-button"], [data-composer-grabber]',
          ) !== null,
      };
    }, focusBox);

    expect(hitOnFocusRow.left5).toBe(true);
    expect(hitOnFocusRow.left8).toBe(false);
    expect(hitOnFocusRow.top5StopOrGrabber).toBe(true);
  });

  test("releasing a touch press after Queue turns into Stop does not stop the turn", async ({
    page,
  }) => {
    await openRunningChat(page, "");

    const editor = page.getByRole("textbox");
    await editor.tap();
    await page.keyboard.type("draft cleared mid-press");

    const queue = page.getByRole("button", { name: "Queue", exact: true });
    await expect(queue).toBeVisible();
    const point = await centreOf(queue);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: point.x, y: point.y }],
    });

    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");

    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    await expect(stop).toBeEnabled();

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await nextFrames(page, 2);

    expect(await stopCount(page)).toBe(0);
    expect(await lastMessageId(page)).toBeNull();
  });
});

test.describe("desktop composer mid-turn", () => {
  test.use({ viewport: { width: 1200, height: 800 }, hasTouch: false });

  test("keeps a single Stop button while typing during a running turn", async ({
    page,
  }) => {
    await openRunningChat(page, "");

    const editor = page.getByRole("textbox");
    await editor.click();
    await page.keyboard.type("draft while running");

    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toHaveCount(1);
    await expect(stop).toBeVisible();
    await expect(stop).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Queue", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Send", exact: true }),
    ).toHaveCount(0);
  });
});
