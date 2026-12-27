import { test, expect, type Page } from "@playwright/test";
import {
  fixture,
  nextFrames,
  centreOf,
  wheelsDelivered,
} from "./support/fixtures";
import { record, stop, checkStationary } from "./support/chat-tile-frames";

interface RecordSummary {
  length: number;
  text: string | null;
  tokens?: number;
}
declare global {
  interface Window {
    readonly __runningTurn: {
      start(at: number, hold: boolean): void;
      write(n: number, steer: boolean): void;
      hold(): void;
      release(): void;
      answer(index: number): void;
      correct(split: boolean): void;
      echoUsage(): void;
      pending(): { from: number; to: number; revision: number }[];
      state(): {
        chatId: string;
        count: number;
        whole: RecordSummary | null;
        continuation: RecordSummary | null;
      };
    };
  }
}

const viewport = { width: 960, height: 922 };
test.use({ viewport });
const transcript = (page: Page) => page.getByTestId("chat-messages-scroll");
const newest = (page: Page) =>
  page.getByRole("button", { name: "Scroll to end", exact: true });
const state = (page: Page) => page.evaluate(() => window.__runningTurn.state());
const pendingReads = (page: Page) =>
  page.evaluate(() => window.__runningTurn.pending());
const tail = (page: Page) =>
  transcript(page).evaluate(
    (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
  );
async function open(page: Page, detail: boolean, hold: boolean, clock: number) {
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?held=1&history=new&resetRows=54&runningTurn=1" +
      (detail ? "&detailed=1" : ""),
  );
  await page.waitForFunction(() => "__runningTurn" in window);
  await page.evaluate(
    ({ clock, hold }) => window.__runningTurn.start(clock, hold),
    { clock, hold },
  );
  if (!hold) await ready(page, detail);
}
async function ready(page: Page, detail: boolean) {
  const scroller = transcript(page);
  await expect(scroller).toBeVisible();
  await expect(
    scroller.getByText("Checkpoint 6", { exact: true }).first(),
  ).toBeInViewport();
  await expect
    .poll(
      async () =>
        (await scroller.locator("[data-courier-row-box]").count()) > 0,
    )
    .toBe(!detail);
  await expect.poll(() => tail(page)).toBeLessThanOrEqual(2);
  await nextFrames(page, 6);
}
const wheelDistance = 370;
async function up(page: Page) {
  const scroller = transcript(page);
  const p = await centreOf(scroller);
  await page.mouse.move(p.x, p.y);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: -wheelDistance }], 1);
  await expect(scroller).toHaveAttribute("data-scroll-mode", "free-scrolling");
  await expect(newest(page)).toBeVisible();
  await expect.poll(() => tail(page)).toBeGreaterThan(180);
  await nextFrames(page, 8);
}
test("moving up during streamed text keeps the visible rows in place on every paint", async ({
  page,
}, info) => {
  await open(page, true, false, Date.now() - 300000);
  await page.evaluate(() => window.__runningTurn.write(1, false));
  await expect(transcript(page)).toContainText("Result 1 is ready.");
  // Keep one recording from before the native scroll until all writes have painted.
  const reader = await record(page);
  await nextFrames(page, 2);
  await page.evaluate(() =>
    window.addEventListener(
      "wheel",
      () => window.__runningTurn.write(2, false),
      {
        once: true,
      },
    ),
  );
  await up(page);
  await expect(transcript(page)).toContainText("Result 2 is ready.");
  for (let i = 3; i <= 6; i++) {
    await page.evaluate((i) => window.__runningTurn.write(i, false), i);
    await nextFrames(page, 6);
  }
  await expect(transcript(page)).toContainText("Result 6 is ready.");
  const frames = await stop(reader, info, "streaming while reading");
  expect(
    frames.find((f) => f.ph || !f.visible.some((row) => row.text.trim())),
  ).toBeUndefined();
  const before = frames[0].visible.find((row) => row.text === "s-3");
  if (!before) throw new Error("Missing reading line before the wheel");
  // Chrome delivers this single wheel tick in one step. Anchor to the
  // original text plus the wheel distance, even on the first detached paint.
  const landing = frames.findIndex((frame) => frame.end > 2);
  expect(landing).toBeGreaterThan(0);
  const reading = frames.slice(landing);
  expect(reading.length).toBeGreaterThan(12);
  for (const frame of reading) {
    const line = frame.visible.find(
      (row) => row.id === before.id && row.text === before.text,
    );
    if (!line)
      throw new Error("Reading line lost in frame " + String(frame.frame));
    expect(
      Math.abs(line.y - before.y - wheelDistance),
      "reading line in frame " + String(frame.frame),
    ).toBeLessThanOrEqual(1);
  }
  checkStationary(reading, "reading older rows while the reply grows", false);
});

test("a real click reaches newest during an outstanding running-turn repair", async ({
  page,
}) => {
  await open(page, true, false, Date.now() - 300000);
  await up(page);
  await page.evaluate(() => {
    window.__runningTurn.hold();
    window.__runningTurn.write(1, true);
  });
  await expect
    .poll(async () => (await pendingReads(page)).length)
    .toBeGreaterThan(0);
  const pending = (await pendingReads(page))[0];
  // The tail now moves past the outstanding request. Respond to any
  // newer request first so a click cannot "pass" by draining the backlog.
  await page.evaluate(() => window.__runningTurn.write(2, true));
  expect((await state(page)).count - 1).toBeGreaterThan(pending.to);
  expect(pending).toMatchObject({ from: 54, to: 55, revision: 1 });
  await newest(page).click();
  await nextFrames(page, 4);
  expect(await pendingReads(page)).toContainEqual(pending);
  await page.evaluate(() => {
    const h = window.__runningTurn;
    const next = h.pending().findIndex((r) => r.to === 57);
    if (next >= 0) h.answer(next);
  });
  await expect.poll(() => tail(page)).toBeLessThanOrEqual(2);
  await expect(transcript(page)).toHaveAttribute(
    "data-scroll-mode",
    "following-end",
  );
  await expect(
    transcript(page).getByText("Result 2 is ready.", { exact: true }),
  ).toBeInViewport();
  expect(await pendingReads(page)).toContainEqual(pending);
  await page.evaluate(() => window.__runningTurn.release());
  await nextFrames(page, 6);
  await expect(
    transcript(page).getByText("Result 2 is ready.", { exact: true }),
  ).toBeInViewport();
  await expect.poll(() => tail(page)).toBeLessThanOrEqual(2);
  await expect(newest(page)).toBeHidden();
});

for (const split of [false, true]) {
  test(
    split
      ? "a whole record followed by a split renders each steer and reply once"
      : "the updated row appears before the usage echo of its sibling",
    async ({ page }, info) => {
      // Fit the whole turn in the viewport so virtualization cannot hide a
      // missing or repeated row. Check its visual order, not DOM insertion order.
      if (split) await page.setViewportSize({ ...viewport, height: 1600 });
      await open(page, true, true, Date.now() - 300000);
      await expect.poll(async () => (await pendingReads(page)).length).toBe(1);
      await page.evaluate(() => window.__runningTurn.answer(0));
      await expect
        .poll(async () => (await pendingReads(page))[0])
        .toMatchObject({ from: 41, to: 53, revision: 0 });
      // Freeze the whole answer, change the index, then deliver that old
      // answer before the repair. The split affects all seven assistant rows.
      await page.evaluate((split) => {
        const host = window.__runningTurn;
        host.correct(split);
        host.answer(0);
      }, split);
      const target = split ? 53 : 47;
      const repairIndex = async () =>
        (await pendingReads(page)).findIndex(
          (r) => r.from <= target && r.to >= target && r.revision === 1,
        );
      await expect.poll(repairIndex).toBeGreaterThanOrEqual(0);
      expect((await state(page)).whole).toMatchObject({
        length: 13,
        text: "s-3",
      });
      await page.evaluate(
        (index) => window.__runningTurn.answer(index),
        await repairIndex(),
      );
      if (!split) {
        await expect(
          transcript(page).getByText("s-3more", { exact: true }),
        ).toBeInViewport();
        expect((await state(page)).whole).toMatchObject({
          text: "s-3more",
          tokens: 6,
        });
        await page.evaluate(() => window.__runningTurn.echoUsage());
      }
      await page.evaluate(() => window.__runningTurn.release());
      await ready(page, true);
      const scroller = transcript(page);
      await expect(
        scroller.getByText("s-3more", { exact: true }),
      ).toBeInViewport();
      await expect(scroller.getByText("s-3", { exact: true })).toHaveCount(0);
      await expect(
        scroller.getByText("Checkpoint 6", { exact: true }),
      ).toHaveCount(1);
      await expect(scroller.getByText("s-6", { exact: true })).toHaveCount(1);
      if (split) {
        await expect(
          scroller.getByText("Begin done", { exact: true }),
        ).toBeInViewport();
        await expect(
          scroller.getByText("s-6", { exact: true }),
        ).toBeInViewport();
        const track = await record(page);
        await nextFrames(page, 5);
        const frames = await stop(track, info, "split reply");
        // Only message bodies matter here. Ignore timestamps and the live status.
        for (const frame of frames) {
          const drawn = frame.visible
            .toSorted((a, b) => a.y - b.y)
            .flatMap(
              (row) =>
                row.text
                  .replace(/\s+/g, " ")
                  .match(/Begin done|Checkpoint \d+|s-\d+(?:more)?/g) ?? [],
            );
          expect(
            drawn,
            "visible messages in frame " + String(frame.frame),
          ).toEqual([
            "Begin done",
            "Checkpoint 1",
            "s-1",
            "Checkpoint 2",
            "s-2",
            "Checkpoint 3",
            "s-3more",
            "Checkpoint 4",
            "s-4",
            "Checkpoint 5",
            "s-5",
            "Checkpoint 6",
            "s-6",
          ]);
        }
        expect(await state(page)).toMatchObject({
          whole: { length: 11 },
          continuation: { length: 2 },
        });
      }
    },
  );
}

test("Focused and Detailed windows follow the same chat with independent reading positions", async ({
  browser,
  baseURL,
  page,
}) => {
  // Same device storage broadcasts the mode to sibling tabs, so represent
  // two independent windows on separate clients, both reading this chat.
  const focused = await browser.newPage({ baseURL, viewport });
  const clock = Date.now() - 300000;
  try {
    await Promise.all([
      open(page, true, false, clock),
      open(focused, false, false, clock),
    ]);
    expect((await state(focused)).chatId).toBe((await state(page)).chatId);
    await page.bringToFront();
    await up(page);
    const readingLine = transcript(page).getByText("Checkpoint 3", {
      exact: true,
    });
    await expect(readingLine).toBeInViewport();
    const older = await readingLine.boundingBox();
    if (!older) throw new Error("Reading line absent before writing");
    for (const tab of [page, focused])
      await tab.evaluate(() => window.__runningTurn.write(2, true));
    // The older viewport may have virtualized the newest row. Check the
    // index in both windows and count its DOM nodes when scrolled into view.
    for (const tab of [page, focused])
      await expect
        .poll(() => tab.evaluate(() => window.__resetTile.state().index[1]))
        .toBe(56);
    await expect(
      transcript(focused).getByText("Live request 2", { exact: true }),
    ).toBeInViewport();
    await expect.poll(() => tail(focused)).toBeLessThanOrEqual(2);
    await expect(newest(page)).toBeVisible();
    await expect(
      transcript(page).locator("[data-courier-row-box]"),
    ).toHaveCount(0);
    await expect(
      transcript(focused).locator("[data-courier-row-box]").first(),
    ).toBeAttached();
    await expect(readingLine).toBeInViewport();
    const after = await readingLine.boundingBox();
    if (!after) throw new Error("Reading line absent after writing");
    expect(Math.abs(after.y - older.y)).toBeLessThanOrEqual(1);
    await newest(page).click();
    await expect(
      transcript(page).getByText("Result 2 is ready.", { exact: true }),
    ).toBeInViewport();
    for (const tab of [page, focused]) {
      const steer = transcript(tab).getByText("Live request 2", {
        exact: true,
      });
      await expect(steer).toHaveCount(1);
      await expect(steer).toBeInViewport();
    }
  } finally {
    await focused.close();
  }
});
