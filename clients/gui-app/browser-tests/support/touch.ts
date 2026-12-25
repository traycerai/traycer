import type { Page } from "@playwright/test";

/**
 * Moves a finger sideways and lifts it after a rest. The rest is in the events'
 * own timestamps, in seconds: lifted sooner, the swipe would leave Chrome
 * gliding, and the next tap would only stop the glide and never click.
 */
export async function swipeHorizontally(
  page: Page,
  fromX: number,
  toX: number,
  y: number,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const startedAt = Date.now() / 1000;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: fromX, y }],
    timestamp: startedAt,
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: toX, y }],
    timestamp: startedAt + 0.05,
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
    timestamp: startedAt + 0.25,
  });
  await cdp.detach();
}
