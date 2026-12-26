import { expect, test, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";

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

/** What one painted frame showed of the chat's rows. */
interface OpeningFrame {
  /** There are rows, and they can be seen: no transparent or hidden element around them. */
  readonly seen: boolean;
  /** The initial loading label is still on screen over an inert chat. */
  readonly preparing: boolean;
  /** The top of every built row in the view's own coordinates, by the row's key. */
  readonly tops: Readonly<Record<string, number>>;
  /** The keys of the rows in view, from the first one down. */
  readonly inView: readonly string[];
  /** The tallest part of the view, above its last row, that no row covers. */
  readonly uncovered: number;
  /** How far the view is from the end of the transcript. */
  readonly fromEnd: number;
}

declare global {
  interface Window {
    __firstOpen?: {
      readonly frames: OpeningFrame[];
      /** The keys of the rows the list built before the text was seen. */
      readonly built: string[];
      running: boolean;
    };
  }
}

/** Frames in which the text must stay where it was first seen. */
const WATCHED_FRAMES = 20;
/** Rounding of a scaled screen; a row that is moved is moved by more. */
const SAME_PLACE_PX = 2;
/** The room between two rows is less than this. */
const ROOM_BETWEEN_ROWS_PX = 48;

/** The key of a row the chat doesn't have. */
const GONE_ROW = encodeURIComponent("assistant:gone#m1:text-99");
const TILE = '[data-testid="chat-tile"] [data-testid="chat-messages-scroll"]';
const LONG_THREAD = '[data-thread="long"] [data-testid="chat-messages-scroll"]';

const DEVICES = [
  { device: "desktop", query: "", size: { width: 1280, height: 800 } },
  { device: "phone", query: "&phone", size: { width: 412, height: 860 } },
] as const;

/**
 * Reads the chat in a task posted from every animation frame: that runs after
 * the frame was painted, with the layout it was painted from. Runs in the page.
 */
function watchOpening(selector: string): void {
  const opening = {
    frames: [] as OpeningFrame[],
    built: [] as string[],
    running: true,
  };
  window.__firstOpen = opening;
  const empty: OpeningFrame = {
    seen: false,
    preparing: false,
    tops: {},
    inView: [],
    uncovered: Infinity,
    fromEnd: Infinity,
  };
  const keyOf = new Map<Element, string>();
  const building = new MutationObserver((changes) => {
    for (const { type, target, addedNodes } of changes)
      for (const node of type === "attributes" ? [target] : addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        const rows = node.matches("[data-row-key]")
          ? [node]
          : node.querySelectorAll<HTMLElement>("[data-row-key]");
        for (const row of rows) {
          const key = row.dataset.rowKey ?? "";
          // One commit reports a row with each element around it that is new.
          if (keyOf.get(row) === key) continue;
          keyOf.set(row, key);
          opening.built.push(key);
        }
      }
  });
  building.observe(document, {
    subtree: true,
    childList: true,
    attributeFilter: ["data-row-key"],
  });
  const showsPreparing = (scroller: HTMLElement, view: DOMRect): boolean => {
    const cover = '[data-testid="chat-tile-preparing"]';
    const label = scroller
      .closest('[data-testid="chat-tile"][inert]')
      ?.parentElement?.querySelector(cover);
    const headline = label?.querySelector("p") ?? label;
    return (
      headline?.textContent === "Loading conversation…" &&
      (
        headline.querySelector(".working-text-shimmer") ?? headline
      ).checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) &&
      document
        .elementFromPoint(
          view.left + view.width / 2,
          view.top + view.height / 2,
        )
        ?.closest(cover) === label
    );
  };
  const read = (): void => {
    const scroller = document.querySelector<HTMLElement>(selector);
    if (scroller === null) {
      if (opening.frames.length > 0) opening.frames.push(empty);
      return;
    }
    const view = scroller.getBoundingClientRect();
    const built = Array.from(
      scroller.querySelectorAll<HTMLElement>("[data-row-key]"),
      (row) => ({
        row,
        key: row.dataset.rowKey ?? "",
        box: row.getBoundingClientRect(),
      }),
    );
    const rows = built
      .filter(({ box }) => box.bottom > view.top && box.top < view.bottom)
      .sort((a, b) => a.box.top - b.box.top);
    // Before the first row is built there is nothing to show. From then on a
    // frame with no row in the view is a blank one: the rows can stand outside
    // it, or be gone again.
    if (built.length === 0 && opening.frames.length === 0) return;
    let covered = view.top;
    let uncovered = 0;
    for (const { box } of rows) {
      uncovered = Math.max(uncovered, box.top - covered);
      covered = Math.max(covered, box.bottom);
    }
    const seen =
      rows.length > 0 &&
      rows.every(({ row }) =>
        row.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }),
      );
    if (seen) building.disconnect();
    opening.frames.push({
      seen,
      preparing: showsPreparing(scroller, view),
      tops: Object.fromEntries(
        built.map(({ key, box }) => [key, box.top - view.top]),
      ),
      inView: rows.map(({ key }) => key),
      uncovered,
      fromEnd:
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
    });
  };
  const channel = new MessageChannel();
  channel.port1.onmessage = read;
  const tick = (): void => {
    channel.port2.postMessage(null);
    if (opening.running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Every frame from the first one with rows on, until the text was seen long enough. */
async function framesOfOpening(
  page: Page,
  selector: string,
  open: () => Promise<void>,
): Promise<readonly OpeningFrame[]> {
  await page.evaluate(watchOpening, selector);
  await open();
  await page.waitForFunction(
    (count) =>
      (window.__firstOpen?.frames.filter((frame) => frame.seen).length ?? 0) >
      count,
    WATCHED_FRAMES,
    { polling: "raf" },
  );
  return page.evaluate(() => {
    if (window.__firstOpen === undefined)
      throw new Error("nothing was watched");
    window.__firstOpen.running = false;
    return window.__firstOpen.frames;
  });
}

/** Only the initial measurement can show the loading label. Threads have
 * no such label. A blank frame or a return to loading always fails. */
function expectNoBlankFrame(frames: readonly OpeningFrame[]): void {
  const first = frames.findIndex((frame) => frame.seen);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(
    frames.flatMap((frame, index) =>
      frame.seen || (index < first && frame.preparing) ? [] : [index],
    ),
    "frames without visible text or the initial loading label",
  ).toEqual([]);
}

/** Every row of the first picture stays where that picture showed it. */
function expectTextStays(frames: readonly OpeningFrame[]): void {
  const seen = frames.filter((frame) => frame.seen);
  const moved = seen.flatMap((frame, index) =>
    seen[0].inView
      .map((key) => ({
        frame: index,
        key,
        top: seen[0].tops[key],
        now: frame.tops[key],
      }))
      .filter(({ top, now }) => !(Math.abs(now - top) < SAME_PLACE_PX)),
  );
  expect(moved, "rows that moved after they were first seen").toEqual([]);
}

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

/** The app has its fonts before a chat is opened; a font that arrives later moves text. */
async function fontsLoaded(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(Array.from(document.fonts, (font) => font.load())),
  );
  await nextFrames(page, 3);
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
