import { expect, test, type Page } from "@playwright/test";
import { expectAtRest, readView, settle } from "./support/chat-scroll-oracle";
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
  await pointAtTranscript(page);
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  // One arrow step alone does not ask for an older page. Start the read
  // first, then return to within one step of the end.
  await wheel(page, [-510], 0);
  await expect(page.locator("[data-chat-scroll-pill]")).toBeVisible();
  if (distance !== 510) await wheel(page, [510 - distance], 0);
  const away = await settle(page, 12);
  expect(away.mode).toBe("free-scrolling");
  expect(Math.abs(away.fromEnd - distance)).toBeLessThanOrEqual(1);
  if (padded) await releaseIntoAdjustment(page);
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

for (const [key, distance, padded] of [
  ["End", 510, true],
  ["PageDown", 510, true],
  ["ArrowDown", 30, true],
  ["Space", 510, true],
  ["Space", 510, false],
  // One pixel beyond a full step in the 700 px viewport.
  ["PageDown", 701, false],
  ["ArrowDown", 41, false],
  ["Space", 613, false],
] as const) {
  const when = padded
    ? "during a list adjustment"
    : "without a list adjustment";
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

for (const padded of [true, false]) {
  const when = padded
    ? "during a list adjustment"
    : "without a list adjustment";
  for (const [key, distance] of [
    ["PageDown", 800],
    ["ArrowDown", 70],
    ["Space", 800],
  ] as const) {
    test(`${key} stopping short ${when} leaves the reader detached`, async ({
      page,
    }) => {
      await startAboveEnd(page, distance, padded);
      await page.keyboard.press(key);
      const first = await readView(page);
      const landed = await settle(page, 12);
      expect(landed.scrollTop).toBe(first.scrollTop);
      expect(landed.fromEnd).toBeGreaterThan(1);
      expect(landed.fromEnd).toBeLessThan(distance);
      expect(landed.mode).toBe("free-scrolling");
    });
  }
}

test("a wheel up immediately after Space keeps the reader where they scrolled", async ({
  page,
}) => {
  await startAboveEnd(page, 510, false);
  await page.keyboard.press("Space");
  await wheel(page, [-250], 0);
  const landed = await settle(page, 12);
  expect(landed.fromEnd).toBe(250);
  expect(landed.mode).toBe("free-scrolling");
});
