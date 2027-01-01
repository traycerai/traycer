import { expect, test, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";
import {
  DEVICES,
  expectNoBlankFrame,
  expectTextStays,
  fontsLoaded,
  framesOfOpening,
  SAME_PLACE_PX,
  TILE,
  WATCHED_FRAMES,
  type OpeningFrame,
} from "./support/opening-frames";
import { chooseQueueSize } from "./support/message-queue";

/**
 * A chat's text is seen as soon as the waiting picture leaves, and it stands
 * in that frame where it stays. The list builds the rows, finds the place to
 * show and only then uncovers them, so a chat can be blank although its rows
 * are built, or show them at one place and move them in the next frame.
 *
 * `courier-old-chat-eye.tsx` is the real chat tile, with a message box that is
 * measured as the app measures it. `kept-thread-switch.tsx` opens a chat by a
 * press on a tab and takes a running reply.
 */

/** The room between two rows is less than this. */
const ROOM_BETWEEN_ROWS_PX = 48;

/** The key of a row the chat doesn't have. */
const GONE_ROW = encodeURIComponent("assistant:gone#m1:text-99");
const LONG_THREAD = '[data-thread="long"] [data-testid="chat-messages-scroll"]';

/** The rows fill the view in the first picture. */
function expectFillsTheView(frames: readonly OpeningFrame[]): void {
  expect(
    frames.find((frame) => frame.seen)?.uncovered,
    "the tallest part of the first picture without a row",
  ).toBeLessThan(ROOM_BETWEEN_ROWS_PX);
}

/**
 * The first picture shows the end of the chat. Where the view comes to rest
 * says what the end looks like: the list may lay out room below the last row
 * for one frame, so the first frame's own distance from the end is not asked.
 */
function expectShowsTheEnd(frames: readonly OpeningFrame[]): void {
  const first = frames.find((frame) => frame.seen);
  const last = frames.at(-1);
  expect(last?.fromEnd, "the view rests at the end").toBeLessThan(1);
  expect(first?.inView.at(-1), "the last row shown").toBe(last?.inView.at(-1));
}

/**
 * The real tile of a long, uneven chat whose host has not answered yet, in the
 * Detailed view: its list ends in a footer, which the bots view leaves out.
 */
async function openTile(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=unfolded&uneven=60&held${query}`,
  );
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await page.evaluate(() => window.__eyeProbe?.chooseView(true));
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await fontsLoaded(page);
}

/** The page with the short thread shown and the long one's task never shown. */
async function openThreads(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("kept-thread-switch")}?steps=40&opensLong${query}`,
  );
  await page.waitForFunction(() => window.__switchProbe.ready());
  await fontsLoaded(page);
}

async function press(page: Page, name: "short" | "long"): Promise<void> {
  const { x, y } = await centreOf(page.getByTestId(`strip-${name}`));
  await page.mouse.click(x, y);
}

async function show(page: Page, name: "short" | "long"): Promise<void> {
  const before = await page.evaluate(() =>
    window.__switchProbe.paintedSwitches(),
  );
  await press(page, name);
  await page.waitForFunction(
    (count) => window.__switchProbe.paintedSwitches() > count,
    before,
    { polling: "raf" },
  );
}

for (const { device, size } of DEVICES) {
  test.describe(device, () => {
    test.use({ viewport: size });

    const openedTile = async (
      page: Page,
      query: string,
    ): Promise<readonly OpeningFrame[]> => {
      await openTile(page, query);
      return framesOfOpening(page, TILE, () =>
        page.evaluate(() => window.__eyeProbe?.answer()),
      );
    };

    test("a long chat has no blank frame when its rows arrive", async ({
      page,
    }) => {
      expectNoBlankFrame(await openedTile(page, ""));
    });

    test("a long chat's first picture shows its end, and the text stays there", async ({
      page,
    }) => {
      const frames = await openedTile(page, "");
      expectShowsTheEnd(frames);
      expectTextStays(frames);
    });

    // What stands over the end of the chat has its height before the text is
    // seen. If it grew after that, it would push the text up.
    test("a long chat's text stays above a long draft and waiting messages", async ({
      page,
    }) => {
      await chooseQueueSize(page, "full");
      const frames = await openedTile(page, "&draft=8");
      await expect(page.getByText("Draft line 8")).toBeVisible();
      await expect(page.getByTestId("queued-message-header")).toBeVisible();
      expectNoBlankFrame(frames);
      expectShowsTheEnd(frames);
      expectTextStays(frames);
    });

    test("a long chat builds each row once, and none that is gone when its text is seen", async ({
      page,
    }) => {
      const frames = await openedTile(page, "");
      const built = await page.evaluate(() => window.__firstOpen?.built ?? []);
      const kept = frames.find((frame) => frame.seen)?.tops ?? {};
      expect(built.toSorted()).toEqual(Object.keys(kept).toSorted());
    });

    // The chat waits at its end for the saved row, and nothing follows the end
    // there: only the list can take the view to it when the rows above it turn
    // out taller than guessed.
    test("a chat left at a row it doesn't have yet opens at its end", async ({
      page,
    }) => {
      const frames = await openedTile(page, `&leftAt=${GONE_ROW}`);
      expectNoBlankFrame(frames);
      expectShowsTheEnd(frames);
      expectFillsTheView(frames);
      expectTextStays(frames);
    });
  });
}

// The working row changes the list while its first scroll is under way, at some
// heights of the window and not at others.
for (const height of [620, 800, 980]) {
  test.describe(`a chat with a reply running, in a window ${String(height)}px tall`, () => {
    test.use({ viewport: { width: 1280, height } });

    test("has no blank frame, and its text stays where it was first seen", async ({
      page,
    }) => {
      await openThreads(page, "");
      await page.evaluate(() => window.__switchProbe.setTurn("long", true));
      const frames = await framesOfOpening(page, LONG_THREAD, () =>
        press(page, "long"),
      );
      expectNoBlankFrame(frames);
      expectShowsTheEnd(frames);
      expectTextStays(frames);
    });
  });
}

// The list has written its first scroll to the end and heard of it, but has not
// finished it: the rows above the view still have guessed heights. A person who
// turns the wheel then keeps the rows in front of them. How far the first scroll
// gets before it is finished depends on the height of the window: at 620, 720 and
// 980 px the list never took such a view away.
test.describe("a long chat scrolled while it opens", () => {
  test.use({ viewport: DEVICES[0].size });

  test("stays near its end when the person scrolls", async ({ page }) => {
    await openTile(page, "");
    const frames = await framesOfOpening(page, TILE, () =>
      page.evaluate((selector) => {
        const onFirstScroll = ({ target }: Event): void => {
          if (!(target instanceof HTMLElement) || !target.matches(selector))
            return;
          document.removeEventListener("scroll", onFirstScroll, true);
          // Added now, it runs after the list's own listener for this same event.
          target.addEventListener(
            "scroll",
            () => {
              target.dispatchEvent(
                new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
              );
              target.scrollBy(0, -120);
            },
            { once: true },
          );
        };
        document.addEventListener("scroll", onFirstScroll, true);
        window.__eyeProbe?.answer();
      }, TILE),
    );
    expect(
      frames.at(-1)?.fromEnd,
      "how far from the end the wheel took the view",
    ).toBeCloseTo(120, -1);
    expectNoBlankFrame(frames);
    expectTextStays(frames);
  });
});

// The list takes a chat that waits for its saved row to its end by itself. That
// must not reach the row, nor the person's hand, once either has the view.
test.describe("a chat that waits at its end for the row it was left at", () => {
  test.use({ viewport: DEVICES[0].size });

  test("goes to that row when it arrives", async ({ page }) => {
    const saved = "assistant:message-uneven-assistant-3-turn";
    await openTile(page, `&late=20&leftAt=${saved}`);
    const frames = await framesOfOpening(page, TILE, () =>
      page.evaluate(() => window.__eyeProbe?.answer()),
    );
    expectShowsTheEnd(frames);
    await page.evaluate(() => window.__eyeProbe?.answer());
    const row = page.locator(`${TILE} [data-row-key="${saved}"]`);
    const view = await page.locator(TILE).boundingBox();
    await expect
      .poll(async () => {
        const box = await row.boundingBox();
        return box === null || view === null
          ? Infinity
          : Math.abs(box.y - view.y);
      })
      .toBeLessThan(SAME_PLACE_PX);
    await nextFrames(page, WATCHED_FRAMES);
    const box = await row.boundingBox();
    expect(Math.abs((box?.y ?? Infinity) - (view?.y ?? 0))).toBeLessThan(
      SAME_PLACE_PX,
    );
  });

  test("stays where the person scrolls it under a held button", async ({
    page,
  }) => {
    await openTile(page, `&leftAt=${GONE_ROW}`);
    const { x, y } = await centreOf(page.getByTestId("chat-tile"));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await framesOfOpening(page, TILE, () =>
      page.evaluate(() => window.__eyeProbe?.answer()),
    );
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -400 }], 0);
    const place = (): Promise<number> =>
      page.locator(TILE).evaluate((scroller) => scroller.scrollTop);
    await nextFrames(page, WATCHED_FRAMES);
    const taken = await place();
    await nextFrames(page, WATCHED_FRAMES);
    await page.mouse.up();
    await nextFrames(page, WATCHED_FRAMES);
    expect(await place()).toBe(taken);
    const fromEnd = await page
      .locator(TILE)
      .evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      );
    expect(fromEnd).toBeGreaterThan(300);
  });
});

for (const { device, query, size } of DEVICES) {
  test.describe(`${device}: a chat that was not kept, opened again`, () => {
    test.use({ viewport: size });

    /** The person switches away, and the app lets the long chat go. */
    const letGo = async (page: Page): Promise<void> => {
      await show(page, "short");
      await page.evaluate(() => window.__switchProbe.drop("long"));
      await expect(page.locator(LONG_THREAD)).toHaveCount(0);
      await nextFrames(page, 3);
    };

    test("shows its end at once", async ({ page }) => {
      await openThreads(page, query);
      await show(page, "long");
      await nextFrames(page, WATCHED_FRAMES);
      await letGo(page);
      const frames = await framesOfOpening(page, LONG_THREAD, () =>
        press(page, "long"),
      );
      expectNoBlankFrame(frames);
      expectShowsTheEnd(frames);
      expectTextStays(frames);
    });

    test("shows the place the person had scrolled up to at once", async ({
      page,
    }) => {
      await openThreads(page, query);
      await show(page, "long");
      await nextFrames(page, WATCHED_FRAMES);
      const { x, y } = await centreOf(page.locator(LONG_THREAD));
      await page.mouse.move(x, y);
      await wheelsDelivered(page, [{ deltaX: 0, deltaY: -1500 }], 0);
      await nextFrames(page, WATCHED_FRAMES);
      const read = await page.evaluate(() => window.__switchProbe.view());
      if (read?.reading === null || read?.reading === undefined)
        throw new Error("no row is read");
      const { rowKey, offset } = read.reading;
      await letGo(page);
      const frames = await framesOfOpening(page, LONG_THREAD, () =>
        press(page, "long"),
      );
      expectNoBlankFrame(frames);
      expect(
        Math.abs((frames[0].tops[rowKey] ?? Infinity) - offset),
        `${rowKey} stands ${offset.toFixed(1)}px down, as it was left`,
      ).toBeLessThan(SAME_PLACE_PX);
      expectTextStays(frames);
    });
  });
}
