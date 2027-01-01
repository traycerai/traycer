import type {
  FrameLocator,
  LaunchOptions,
  Locator,
  Page,
} from "@playwright/test";

declare global {
  interface Window {
    /** Wheel events the page has received, counted by `wheelsDelivered`. */
    __wheelsSeen?: number;
  }
}

/**
 * The URL path of a fixture page in `src/__tests__/browser/`, relative to the
 * shared Vite server `playwright.config.ts` starts (its `baseURL`).
 */
export function fixture(name: string): string {
  return `/src/__tests__/browser/${name}.html`;
}

/**
 * Starts the page's date at 30 December 2026: after the messages that fixtures
 * date in 2026, and still in their year. From any other year their times also
 * show the year, which widens the bubbles and moves everything placed beside
 * them.
 *
 * `page.clock` would also replace the page's animation frames and timers, and
 * a test that reads every painted frame then misses some.
 */
export async function pinFixtureDate(page: Page): Promise<void> {
  const ahead = Date.now() - Date.UTC(2026, 11, 30, 12);
  await page.addInitScript((ahead) => {
    const realNow = Date.now;
    Date.now = () => realNow() - ahead;
    window.Date = new Proxy(Date, {
      construct: (target, args: [] | [string | number | Date]) =>
        args.length === 0
          ? new target(target.now())
          : Reflect.construct(target, args),
    });
  }, ahead);
}

/** Fails before interaction when a fixture ignored the requested layout. */
export async function expectFixtureMessageButtonsPosition(
  page: Page,
  expected: "above" | "beside" | "below",
): Promise<void> {
  const actual = await page
    .locator("html")
    .getAttribute("data-message-buttons-position");
  if (actual !== expected) {
    throw new Error(
      `fixture stored message button position ${String(actual)}; expected ${expected}`,
    );
  }
}

/**
 * A time zone where it is between noon and 1 pm at `now`, for a
 * `test.use({ timezoneId })`. A fixture that dates its messages back from the
 * present crosses midnight when it runs shortly after it, and the "Today"
 * divider then moves everything below it.
 */
export function middayTimeZone(now: Date): string {
  const ahead = 12 - now.getUTCHours();
  // These names count the other way: "Etc/GMT-3" is three hours ahead of UTC.
  return ahead < 0 ? `Etc/GMT+${String(-ahead)}` : `Etc/GMT-${String(ahead)}`;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * An element's layout box, throwing with its locator when it has none.
 */
export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`no layout box for ${locator.toString()}`);
  }
  return box;
}

/**
 * The centre of an element's box, rounded to whole CSS pixels, for a click
 * that must land by COORDINATES: `page.mouse.click(x, y)` dispatches real
 * input wherever the point is, where a locator click first waits for the
 * element itself to be the hit target.
 */
export async function centreOf(locator: Locator): Promise<Point> {
  const box = await boxOf(locator);
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  };
}

/**
 * Resolves once the page in a frame has been drawn. Until then Chrome drops a
 * click sent to its place on the screen, or gives it to the page before it.
 * The page's elements and its script can be there well before that.
 */
export async function pageDrawn(framed: FrameLocator): Promise<void> {
  await framed.locator("html").evaluate(
    () =>
      new Promise<void>((resolve) => {
        const observer = new PerformanceObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe({ type: "paint", buffered: true });
      }),
  );
}

/** Whether the element owns the input point a centre tap would hit. */
export function isHitAtCentre(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(x + width / 2, y + height / 2),
    );
  });
}

/**
 * Far beyond one frame on a loaded runner. Now and then Chrome stops drawing a
 * page that still answers, and a wait for its next frame would then run out the
 * test's 180-second timeout without saying what it waited for.
 */
const FRAME_TIMEOUT_MS = 30_000;

/**
 * Resolves once web fonts have loaded and `count` animation frames have been
 * presented, counted page-side. It is the wait for "the browser has laid out
 * and painted what I just changed", and the synchronisation for a NEGATIVE
 * claim ("nothing fades", "no vertical range") where there is no positive
 * event to wait for: font loading and the first ResizeObserver delivery both
 * move layout, and a reading taken before them proves nothing. Counted in
 * frames and not milliseconds, so a loaded runner takes longer in wall-clock
 * time but never reads early.
 */
export async function nextFrames(page: Page, count: number): Promise<void> {
  await page.evaluate(
    async ({ frames, limitMs }) => {
      const within = async (what: string, wait: Promise<unknown>) => {
        let timer: number | undefined;
        const limit = new Promise<never>((_resolve, reject) => {
          timer = window.setTimeout(() => {
            reject(new Error(`nextFrames: no ${what} in ${String(limitMs)}ms`));
          }, limitMs);
        });
        try {
          await Promise.race([wait, limit]);
        } finally {
          window.clearTimeout(timer);
        }
      };
      await within("end of font loading", document.fonts.ready);
      let frame = 0;
      do {
        frame += 1;
        await within(
          `animation frame ${String(frame)} of ${String(frames)}`,
          new Promise((resolve) => {
            requestAnimationFrame(resolve);
          }),
        );
      } while (frame < frames);
    },
    { frames: count, limitMs: FRAME_TIMEOUT_MS },
  );
}

/**
 * Has Chrome repaint the page as it is now, by taking a picture of it. Chrome
 * aims a press by a frame it drew, which on a loaded runner can lag animation
 * frames by 200ms. After something moved over a board's or page's frame, a
 * press sent at once can still land in that frame.
 */
export async function waitForRepaint(page: Page): Promise<void> {
  await page.screenshot({
    clip: { x: 0, y: 0, width: 1, height: 1 },
    caret: "initial",
  });
}

/**
 * Bound for a page-side condition wait, matching `expect.timeout` in
 * `playwright.config.ts` so a stuck wait fails naming its condition instead of
 * running out the test's 180-second timeout.
 */
export const CONDITION_TIMEOUT_MS = 10_000;

/**
 * Resolves once every finite time-driven CSS transition and animation has
 * finished and two frames have been presented since. Endless animations
 * (spinners, pulses) and scroll-driven timelines (`fade-more-below`) do not
 * hold this up.
 */
export async function waitForFiniteAnimations(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every(
          (animation) =>
            animation.playState !== "running" ||
            !(animation.timeline instanceof DocumentTimeline) ||
            animation.effect === null ||
            animation.effect.getComputedTiming().iterations === Infinity,
        ),
    undefined,
    { polling: "raf", timeout: CONDITION_TIMEOUT_MS },
  );
  await nextFrames(page, 2);
}

/**
 * Waits for an overlay (`dialog`, `menu`, popover, sheet or hover card) to be
 * visible and finish its finite entry animations before measuring layout boxes
 * or dispatching pointer input by coordinates.
 */
export async function settledLayer(
  page: Page,
  layer: Locator,
): Promise<Locator> {
  await layer.waitFor({ state: "visible", timeout: CONDITION_TIMEOUT_MS });
  await waitForFiniteAnimations(page);
  return layer;
}

/**
 * Every tile the canvas's error boundary caught on `page` from now on, as the
 * boundary logs it. A crashed tile draws its fallback, which a check of what
 * stays on screen can miss when another surface still draws the same parts.
 */
export function recordTileCrashes(page: Page): readonly string[] {
  const crashes: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("[epic-canvas] tile crashed"))
      crashes.push(message.text());
  });
  return crashes;
}

/** Far beyond a delivered wheel's latency on a loaded runner: a wheel that
 *  has not arrived by then never will, and the test says why instead of
 *  waiting out its own timeout. */
const WHEEL_DELIVERY_TIMEOUT_MS = 10_000;

export interface WheelDelta {
  readonly deltaX: number;
  readonly deltaY: number;
}

/**
 * Sends `deltas` as wheel input at the mouse's position, `gapFrames` frames
 * apart (0: back to back), and resolves once the page has received every one
 * of them, in an animation frame after the last. This observes event
 * delivery, not the completion of native scrolling: a wheel's default scroll
 * may still land later. `page.mouse.wheel` resolves as soon as the input is
 * queued, and on a loaded runner a page task sent next (a read, a
 * hide, a click) can run before the wheel lands: a test that reads a position
 * after wheeling, or acts on the view the wheel left, sends the wheel through
 * here. The gaps count from each send, as a burst of bare `page.mouse.wheel`
 * calls would, so a burst keeps its cadence and waits once, at its end.
 */
export async function wheelsDelivered(
  page: Page,
  deltas: readonly WheelDelta[],
  gapFrames: number,
): Promise<void> {
  const before = await page.evaluate(() => {
    if (window.__wheelsSeen === undefined) {
      window.__wheelsSeen = 0;
      window.addEventListener(
        "wheel",
        () => {
          window.__wheelsSeen = (window.__wheelsSeen ?? 0) + 1;
        },
        { capture: true, passive: true },
      );
    }
    return window.__wheelsSeen;
  });
  for (const [index, { deltaX, deltaY }] of deltas.entries()) {
    if (index > 0 && gapFrames > 0) await nextFrames(page, gapFrames);
    await page.mouse.wheel(deltaX, deltaY);
  }
  const expected = before + deltas.length;
  try {
    await page.waitForFunction(
      (count) => (window.__wheelsSeen ?? 0) >= count,
      expected,
      { polling: "raf", timeout: WHEEL_DELIVERY_TIMEOUT_MS },
    );
  } catch (error) {
    const seen = await page.evaluate(() => window.__wheelsSeen ?? 0);
    throw new Error(
      `wheelsDelivered: the page received ${String(seen - before)} of ${String(deltas.length)} wheel events in ${String(WHEEL_DELIVERY_TIMEOUT_MS)}ms. ` +
        "A wheel at a point outside the viewport reaches no page: move the mouse onto the visible part of the element first.",
      { cause: error },
    );
  }
}

/**
 * Chrome can deadlock without this. On four processors or more a page starts
 * its next frame before the compositor has activated the last one, and now and
 * then a resize, which first waits for the frame handed over, never returns.
 * The page then answers nothing until the test times out.
 */
const NO_EARLY_MAIN_FRAMES = "--disable-main-frame-before-activation";

/**
 * Chrome can stop drawing a page for good without this. The thread that paints
 * a tile also lends itself to the garbage collector, and now and then it never
 * comes back to the next tile. No frame follows, though the page still answers.
 * With one thread the collector borrows none.
 */
const COLLECT_ON_THE_PAGE_THREAD = "--js-flags=--single-threaded-gc";

/**
 * How every test's Chrome starts, with a spec's extra command-line flags for a
 * `test.use({ launchOptions })`. That REPLACES the config's `launchOptions`
 * (Playwright merges options one level deep), so a spec that wrote its own
 * would lose what the config sets; this carries it across. `channel` is a
 * separate option and is kept from the config untouched.
 */
export function chromeLaunchOptions(args: readonly string[]): LaunchOptions {
  const chromeBin = process.env.CHROME_BIN;
  const all = [NO_EARLY_MAIN_FRAMES, COLLECT_ON_THE_PAGE_THREAD, ...args];
  return chromeBin === undefined
    ? { args: all }
    : { args: all, executablePath: chromeBin };
}
