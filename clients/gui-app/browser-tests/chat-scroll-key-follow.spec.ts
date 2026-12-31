import { expect, test, type Page } from "@playwright/test";
import { expectAtRest, settle } from "./support/chat-scroll-oracle";
import {
  openAtRest,
  pointAtTranscript,
  wheel,
} from "./support/chat-scroll-windowed-line";

// The list adds padding when it moves the reading row down before the new
// height reaches the DOM. Keep that frame until Chrome delivers the key.
async function releaseIntoAdjustment(page: Page): Promise<void> {
  const content = page.locator(
    '[data-testid="chat-messages-scroll"] > .legend-list-content-container',
  );
  await content.evaluate((element) => {
    const request = window.requestAnimationFrame;
    let held = true;
    window.requestAnimationFrame = (callback) => {
      function frame(time: number): void {
        if (held && element.style.paddingBottom) request(frame);
        else callback(time);
      }
      return request(frame);
    };
    window.addEventListener(
      "keydown",
      () => {
        window.requestAnimationFrame = request;
        held = false;
      },
      { capture: true, once: true },
    );
    window.__chatScrollProbe.releaseRanges();
  });
  await expect
    .poll(() =>
      content.evaluate((element) => parseFloat(element.style.paddingBottom)),
    )
    .toBeGreaterThan(0);
}

async function startAboveEnd(
  page: Page,
  distance: number,
  padded: boolean,
): Promise<void> {
  await openAtRest(page, "&dock=none&turns=40");
  await page.evaluate(() => window.__chatScrollProbe.appendTurn());
  await settle(page, 12);
  await moveAboveEnd(page, distance);
  if (padded) await releaseIntoAdjustment(page);
}

async function moveAboveEnd(page: Page, distance: number): Promise<void> {
  await pointAtTranscript(page);
  // In the unpadded cases keep the page back. An arrival mid-glide
  // can stop Space before it reaches the end.
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  // One arrow step alone does not ask for an older page. Start the read
  // first, then return to within one step of the end.
  await wheel(page, [-510], 0);
  await expect(page.locator("[data-chat-scroll-pill]")).toBeVisible();
  if (distance !== 510) await wheel(page, [510 - distance], 0);
  const away = await settle(page, 12);
  expect(away.mode).toBe("free-scrolling");
  expect(Math.abs(away.fromEnd - distance)).toBeLessThanOrEqual(1);
}

async function growReply(page: Page, previousHeight: number): Promise<void> {
  await page.evaluate(() => {
    for (let i = 0; i < 9; i++) window.__chatScrollProbe.grow();
  });
  await page.waitForFunction((height) => {
    const view = window.__chatScrollProbe.geometry();
    return view !== null && view.scrollHeight > height;
  }, previousHeight);
}

for (const padded of [true, false]) {
  const when = padded
    ? "during a list adjustment"
    : "without a list adjustment";
  // At 700 px high Space travels 612 px. A pixel left is the strict edge.
  const steps: [string, number][] = [
    ["Space", 510],
    ["Space", 613],
  ];
  if (padded) steps.push(["End", 510], ["PageDown", 510], ["ArrowDown", 30]);
  for (const [key, distance] of steps) {
    test(`${key} from ${distance} px above the end ${when} follows the reply`, async ({
      page,
    }) => {
      await startAboveEnd(page, distance, padded);
      await page.keyboard.press(key);
      const landed = await settle(page, 12);
      expect(landed.fromEnd).toBeLessThanOrEqual(1);
      await growReply(page, landed.scrollHeight);
      await expectAtRest(
        page,
        { kind: "tail" },
        "the new last line stays in view",
      );
    });
  }

  for (const [key, distance] of [
    ["PageDown", 800],
    ["ArrowDown", 70],
    ["Space", 614],
  ] as const) {
    test(`${key} stopping short ${when} leaves the reader detached`, async ({
      page,
    }) => {
      await startAboveEnd(page, distance, padded);
      await page.keyboard.press(key);
      const landed = await settle(page, 12);
      expect(landed.fromEnd).toBeGreaterThan(1);
      expect(landed.fromEnd).toBeLessThan(distance);
      expect(landed.mode).toBe("free-scrolling");
    });
  }
}

test("Page Up interrupts Space before it reaches the end", async ({ page }) => {
  await startAboveEnd(page, 510, false);
  await startGlide(page);
  await page.keyboard.press("PageUp");
  const after = await settle(page, 12);
  expect(after.fromEnd).toBeGreaterThan(510);
  expect(after.mode).toBe("free-scrolling");
});

async function startGlide(page: Page): Promise<void> {
  await page.keyboard.press("Space");
  await page.waitForFunction(() => {
    const view = window.__chatScrollProbe.geometry();
    if (view === null) return false;
    const gap = view.scrollHeight - view.clientHeight - view.scrollTop;
    return gap > 1 && gap < 400;
  });
}

test("widening the chat during Space can clamp the view without resuming follow", async ({
  page,
}) => {
  await openAtRest(page, "&dock=none&turns=40");
  await page.setViewportSize({ width: 650, height: 700 });
  await settle(page, 12);
  await page.evaluate(() => window.__chatScrollProbe.appendTurn());
  await page.evaluate(() => {
    for (let i = 0; i < 180; i++) window.__chatScrollProbe.grow();
  });
  await settle(page, 12);
  await moveAboveEnd(page, 510);
  await startGlide(page);
  await page.setViewportSize({ width: 900, height: 700 });
  const clamped = await settle(page, 12);
  expect(clamped.fromEnd).toBeLessThanOrEqual(1);
  await growReply(page, clamped.scrollHeight);
  const after = await settle(page, 12);
  expect(after.mode).toBe("free-scrolling");
  expect(after.fromEnd).toBeGreaterThan(1);
});
