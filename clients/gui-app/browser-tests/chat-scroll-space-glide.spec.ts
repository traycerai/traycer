import { expect, test, type Page } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import {
  openAtRest,
  pointAtTranscript,
  wheel,
} from "./support/chat-scroll-windowed-line";
import { nativeThumb, showNativeScrollbar } from "./support/chat-scrollbar";
import { chromeLaunchOptions } from "./support/fixtures";

test.use({
  launchOptions: {
    ...chromeLaunchOptions(["--disable-features=OverlayScrollbar"]),
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

test.beforeEach(async ({ page }) => {
  await openAtRest(page, "&turns=40&dock=none");
  await showNativeScrollbar(page);
  await page.evaluate(() => window.__chatScrollProbe.appendTurn());
  await settle(page, 12);
  // Keep an older page from interrupting Space before the reader can.
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  await pointAtTranscript(page);
  await wheel(page, [-510], 0);
  expect((await settle(page, 12)).fromEnd).toBe(510);
});

async function startGlide(page: Page): Promise<void> {
  await page.keyboard.press("Space");
  await page.waitForFunction(() => {
    const view = window.__chatScrollProbe.geometry();
    if (!view) return false;
    const gap = view.scrollHeight - view.clientHeight - view.scrollTop;
    return gap > 200 && gap < 510;
  });
}

for (const delta of [-250, 150]) {
  test(`a wheel of ${String(delta)} px replaces Space's glide once`, async ({
    page,
  }) => {
    const scroller = page.getByTestId("chat-messages-scroll");
    const input = await scroller.evaluateHandle((node) => ({
      gap: new Promise<number>((resolve) => {
        node.addEventListener(
          "wheel",
          () => resolve(node.scrollHeight - node.clientHeight - node.scrollTop),
          { capture: true, once: true },
        );
      }),
    }));
    await startGlide(page);
    await wheel(page, [delta], 0);
    const before = await input.evaluate((value) => value.gap);
    const after = await settle(page, 12);
    expect(after.fromEnd).toBe(before - delta);
    expect(after.mode).toBe("free-scrolling");
  });
}

test("a finger on the transcript stops Space's glide", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await startGlide(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 365, y: 110 }],
  });
  const held = await settle(page, 12);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  expect(held.fromEnd).toBeGreaterThan(1);
  const lifted = await settle(page, 12);
  expect(lifted.fromEnd).toBe(held.fromEnd);
  expect(lifted.mode).toBe("free-scrolling");
});

test("a scrollbar drag during Space keeps the reader where they let go", async ({
  page,
}) => {
  const thumb = await nativeThumb(page.getByTestId("chat-messages-scroll"));
  await page.mouse.move(thumb.x, thumb.y);
  await startGlide(page);
  await page.mouse.down();
  await page.mouse.move(thumb.x, thumb.y - 100, { steps: 10 });
  await page.mouse.up();
  const after = await settle(page, 12);
  expect(after.fromEnd).toBeGreaterThan(510);
  expect(after.mode).toBe("free-scrolling");
});

test("a second Space can finish the glide and follow the reply", async ({
  page,
}) => {
  await startGlide(page);
  await page.keyboard.press("Space");
  const after = await settle(page, 12);
  expect(after.fromEnd).toBeLessThanOrEqual(1);
  expect(after.mode).toBe("following-end");
});
