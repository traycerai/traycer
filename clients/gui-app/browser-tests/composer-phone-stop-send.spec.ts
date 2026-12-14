import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

async function openRunningChat(page: Page): Promise<void> {
  await page.goto(fixture("chat-send-follow"));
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

test.describe("phone composer mid-turn", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  test("shows a single enabled Stop button while a turn runs with an empty composer", async ({
    page,
  }) => {
    await openRunningChat(page);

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
    await openRunningChat(page);

    const editor = page.getByRole("textbox");
    await editor.tap();
    await page.keyboard.type("first line");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("second line");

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
    await openRunningChat(page);

    const message = "double-tap queue check";
    const editor = page.getByRole("textbox");
    await editor.tap();
    await page.keyboard.type(message);

    const queue = page.getByRole("button", { name: "Queue", exact: true });
    await expect(queue).toBeVisible();
    await expect(queue).toBeEnabled();
    const point = await centreOf(queue);

    await page.touchscreen.tap(point.x, point.y);
    await nextFrames(page, 1);
    const firstMessageId = await lastMessageId(page);
    expect(firstMessageId).not.toBeNull();

    await page.touchscreen.tap(point.x, point.y);
    await nextFrames(page, 2);

    expect(await lastMessageId(page)).toBe(firstMessageId);
    await expect(page.getByText(message)).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Queue", exact: true }),
    ).toHaveCount(0);
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toHaveCount(1);
    await expect(stop).toBeVisible();
    expect(await stopCount(page)).toBe(0);
  });
});

test.describe("desktop composer mid-turn", () => {
  test.use({ viewport: { width: 1200, height: 800 }, hasTouch: false });

  test("keeps a single Stop button while typing during a running turn", async ({
    page,
  }) => {
    await openRunningChat(page);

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
