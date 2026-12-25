import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { z } from "zod";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";

/**
 * Switching between two kept threads (two task tabs, each holding a hosted
 * chat, `src/__tests__/browser/kept-thread-switch.tsx`) must not lay the
 * document out from script, and must leave each transcript where its reader
 * left it: scroll position, follow-the-bottom and the reading row, also when
 * content arrives or the window is resized while the thread is hidden.
 */

type ThreadName = "short" | "long";

interface ThreadView {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly fromEnd: number;
  readonly mode: string | null;
  readonly reading: {
    readonly rowKey: string;
    readonly offset: number;
  } | null;
}

declare global {
  interface Window {
    __switchProbe: {
      readonly ready: () => boolean;
      readonly paintedSwitches: () => number;
      readonly shown: () => ThreadName;
      readonly view: () => ThreadView | null;
      readonly rowTop: (rowKey: string) => number | null;
      readonly appendTurn: (
        name: ThreadName,
        marker: string,
        paragraphs: number,
      ) => void;
      readonly rowCount: (name: ThreadName) => number;
      readonly hasText: (name: ThreadName, text: string) => boolean;
      readonly setTurn: (name: ThreadName, streaming: boolean) => void;
      readonly drop: (name: ThreadName) => void;
      readonly putLateContent: (
        name: ThreadName,
        rowKey: string,
        kind: "picture" | "comparison" | "pair",
      ) => void;
      readonly deliverLateContent: () => void;
      readonly remeasure: () => void;
      readonly chooseLook: (theme: "light" | "dark", textSize: number) => void;
      readonly paint: (name: ThreadName) => {
        readonly opacity: number;
        readonly held: boolean;
      } | null;
    };
  }
}

/** The follow latch's own epsilon: the strict bottom. */
const STRICT_BOTTOM_PX = 1;
/**
 * A row that must not have moved may differ by subpixel layout only: two
 * layouts of the same box can round a fractional top differently, and nothing
 * else is allowed to account for the difference.
 */
const HELD_PX = 2;
const LONG_END_MARKER = "LONG-END-MARKER";
const STILL_FRAMES = 12;

async function view(page: Page): Promise<ThreadView> {
  const current = await page.evaluate(() => window.__switchProbe.view());
  if (current === null) throw new Error("no transcript is shown");
  return current;
}

/** Waits until the shown transcript's geometry and mode stop changing. */
async function settle(page: Page): Promise<ThreadView> {
  let previous = await view(page);
  let still = 0;
  for (let i = 0; i < 400 && still < STILL_FRAMES; i += 1) {
    await nextFrames(page, 1);
    const current = await view(page);
    const same =
      current.scrollTop === previous.scrollTop &&
      current.scrollHeight === previous.scrollHeight &&
      current.clientHeight === previous.clientHeight &&
      current.mode === previous.mode;
    still = same ? still + 1 : 0;
    previous = current;
  }
  return previous;
}

/** A trusted click on the strip button; resolves once the switch's second frame has run. */
async function clickSwitch(page: Page, name: ThreadName): Promise<void> {
  const before = await page.evaluate(() =>
    window.__switchProbe.paintedSwitches(),
  );
  const { x, y } = await centreOf(page.getByTestId(`strip-${name}`));
  await page.mouse.click(x, y);
  await page.waitForFunction(
    ([count, target]) =>
      window.__switchProbe.paintedSwitches() > count &&
      window.__switchProbe.shown() === target,
    [before, name] as const,
    { polling: "raf" },
  );
}

async function switchTo(page: Page, name: ThreadName): Promise<ThreadView> {
  await clickSwitch(page, name);
  return settle(page);
}

/**
 * Long enough for a 1500px wheel up from the end to land mid-transcript with
 * rows above and below the viewport; every claim here needs no more.
 */
const LONG_STEPS = 40;

/** Loads the page with both bodies mounted, the short thread shown. */
async function open(page: Page, warm: boolean): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    `${fixture("kept-thread-switch")}?steps=${String(LONG_STEPS)}`,
  );
  await page.waitForFunction(() => window.__switchProbe.ready());
  // The long body mounts on its first show, as a retained tab's does; once it
  // has shown its tail, both bodies are mounted.
  await clickSwitch(page, "long");
  await expect
    .poll(() =>
      page.evaluate(
        (marker) => window.__switchProbe.hasText("long", marker),
        LONG_END_MARKER,
      ),
    )
    .toBe(true);
  await clickSwitch(page, "short");
  if (!warm) return;
  // A warm-up round trip: the claim is about switches after the first. Each
  // leg settles, so no landing is still in flight when the timed switch shows
  // the thread again - a show with one in flight takes the live check.
  await switchTo(page, "long");
  await switchTo(page, "short");
}

/** The reader wheels into the middle of the long transcript and rests there. */
async function detach(page: Page): Promise<ThreadView> {
  await switchTo(page, "long");
  const { x, y } = await centreOf(
    page.getByTestId("chat-messages-scroll").last(),
  );
  await page.mouse.move(x, y);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: -1500 }], 0);
  const rested = await settle(page);
  if (rested.mode !== "free-scrolling" || rested.fromEnd <= STRICT_BOTTOM_PX) {
    throw new Error(`could not detach: ${JSON.stringify(rested)}`);
  }
  if (rested.reading === null) throw new Error("no reading row");
  return rested;
}

async function follow(page: Page): Promise<ThreadView> {
  const rested = await switchTo(page, "long");
  expect(rested.mode, "the long thread follows the bottom").toBe(
    "following-end",
  );
  expect(rested.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
  return rested;
}

/** The reading row `before` named, as the shown transcript has it now. */
async function readingOffsetNow(
  page: Page,
  before: ThreadView,
): Promise<number | null> {
  const reading = before.reading;
  if (reading === null) throw new Error("no reading row");
  return page.evaluate((id) => window.__switchProbe.rowTop(id), reading.rowKey);
}

async function expectReadingRowHeld(
  page: Page,
  before: ThreadView,
  label: string,
): Promise<void> {
  const reading = before.reading;
  if (reading === null) throw new Error("no reading row");
  const after = await view(page);
  expect(after.mode, `${label}: still a free reader`).toBe("free-scrolling");
  const top = await readingOffsetNow(page, before);
  expect(top, `${label}: ${reading.rowKey} is mounted`).not.toBeNull();
  expect(
    Math.abs((top ?? 0) - reading.offset),
    `${label}: ${reading.rowKey} was ${reading.offset.toFixed(1)}px below the top, is ${String(top)}; scrollTop ${before.scrollTop} -> ${String(after.scrollTop)}, scrollHeight ${before.scrollHeight} -> ${String(after.scrollHeight)}`,
  ).toBeLessThanOrEqual(HELD_PX);
}

async function expectStrictBottom(page: Page, label: string): Promise<void> {
  const after = await settle(page);
  expect(after.mode, `${label}: mode`).toBe("following-end");
  expect(
    after.fromEnd,
    `${label}: scrollTop=${String(after.scrollTop)} scrollHeight=${String(after.scrollHeight)} clientHeight=${String(after.clientHeight)}`,
  ).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
}

/** The host appends a user turn and its reply (two rows) to the hidden long thread. */
async function appendWhileHidden(page: Page, marker: string): Promise<void> {
  const rows = await page.evaluate(() => window.__switchProbe.rowCount("long"));
  await page.evaluate(
    (text) => window.__switchProbe.appendTurn("long", text, 6),
    marker,
  );
  await expect
    .poll(() => page.evaluate(() => window.__switchProbe.rowCount("long")))
    .toBe(rows + 2);
}

/** The trace event fields this spec reads; the rest of an event is ignored. */
const traceEventSchema = z.object({
  name: z.string(),
  cat: z.string().optional(),
  ph: z.string().optional(),
  ts: z.number(),
  dur: z.number().optional(),
  pid: z.number(),
  tid: z.number(),
  args: z
    .object({
      name: z.string().optional(),
      data: z.object({ type: z.string().optional() }).optional(),
      beginData: z
        .object({
          stackTrace: z
            .array(
              z.object({
                functionName: z.string().optional(),
                url: z.string().optional(),
                lineNumber: z.number().optional(),
              }),
            )
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

type TraceEvent = z.infer<typeof traceEventSchema>;

interface LayoutSummary {
  /** The click's own task was found, so the window opened where the click ran. */
  readonly windowOpened: boolean;
  readonly layouts: number;
  readonly forcedLayouts: number;
  readonly forcedStyles: number;
  /** Where each forced read came from, for a failure message. */
  readonly forcedBy: readonly string[];
}

/**
 * Layout and style-recalc events from the click's task to the second frame
 * after it (`kept-switch-painted`). One that carries a JavaScript stack was
 * forced by a script read; one without is the frame's own.
 */
function summarizeTrace(events: readonly TraceEvent[]): LayoutSummary {
  const marks = events.filter((e) => e.cat?.includes("blink.user_timing"));
  const from = marks.find((e) => e.name === "kept-switch-start");
  const to = marks.find((e) => e.name === "kept-switch-painted");
  if (from === undefined || to === undefined) {
    throw new Error("the trace has no switch marks");
  }
  const onMain = events.filter((e) => e.pid === from.pid && e.tid === from.tid);
  const click = onMain
    .filter(
      (e) =>
        e.name === "EventDispatch" &&
        e.args?.data?.type === "click" &&
        e.ts <= from.ts,
    )
    .pop();
  const clickTask =
    click === undefined
      ? undefined
      : onMain.find(
          (e) =>
            e.name === "RunTask" &&
            e.ph === "X" &&
            e.ts <= click.ts &&
            e.ts + (e.dur ?? 0) >= click.ts,
        );
  const inWindow = onMain.filter(
    (e) => e.ts >= (clickTask?.ts ?? from.ts) && e.ts <= to.ts,
  );
  const forcedByScript = (e: TraceEvent): boolean =>
    (e.args?.beginData?.stackTrace?.length ?? 0) > 0;
  const layouts = inWindow.filter((e) => e.name === "Layout" && e.ph !== "E");
  const styles = inWindow.filter(
    (e) => e.name === "UpdateLayoutTree" && e.ph !== "E",
  );
  return {
    windowOpened: clickTask !== undefined,
    layouts: layouts.length,
    forcedLayouts: layouts.filter(forcedByScript).length,
    forcedStyles: styles.filter(forcedByScript).length,
    forcedBy: [...layouts, ...styles].filter(forcedByScript).map(
      (e) =>
        `${e.name}: ` +
        (e.args?.beginData?.stackTrace ?? [])
          .slice(0, 4)
          .map(
            (frame) =>
              `${frame.functionName ?? "?"}@${(frame.url ?? "").split("/").pop()?.split("?")[0] ?? ""}:${String(frame.lineNumber)}`,
          )
          .join(" < "),
    ),
  };
}

async function traceSwitch(
  page: Page,
  cdp: CDPSession,
  name: ThreadName,
): Promise<LayoutSummary> {
  const events: TraceEvent[] = [];
  const collect = (message: { readonly value: readonly unknown[] }): void => {
    for (const raw of message.value) {
      const parsed = traceEventSchema.safeParse(raw);
      if (parsed.success) events.push(parsed.data);
    }
  };
  cdp.on("Tracing.dataCollected", collect);
  const done = new Promise<void>((resolve) => {
    cdp.once("Tracing.tracingComplete", () => resolve());
  });
  await cdp.send("Tracing.start", {
    traceConfig: {
      includedCategories: [
        "toplevel",
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.stack",
        "blink.user_timing",
      ],
    },
    transferMode: "ReportEvents",
  });
  await clickSwitch(page, name);
  await cdp.send("Tracing.end");
  await done;
  cdp.off("Tracing.dataCollected", collect);
  return summarizeTrace(events);
}

test("a switch between two kept threads forces no layout and no style recalc", async ({
  page,
}) => {
  await open(page, true);
  const cdp = await page.context().newCDPSession(page);
  const toLong = await traceSwitch(page, cdp, "long");
  await settle(page);
  const toShort = await traceSwitch(page, cdp, "short");
  const summary = { toLong, toShort };
  expect(
    toLong.windowOpened && toShort.windowOpened,
    JSON.stringify(summary),
  ).toBe(true);
  expect(
    toLong.layouts > 0 && toShort.layouts > 0,
    `the frame laid out: ${JSON.stringify(summary)}`,
  ).toBe(true);
  expect(
    [toLong.forcedLayouts, toShort.forcedLayouts],
    `forced layouts: ${JSON.stringify(summary)}`,
  ).toEqual([0, 0]);
  expect(
    [toLong.forcedStyles, toShort.forcedStyles],
    `forced style recalcs: ${JSON.stringify(summary)}`,
  ).toEqual([0, 0]);
});

test("content arriving while hidden: a following thread shown again is at the new strict bottom", async ({
  page,
}) => {
  await open(page, false);
  await follow(page);
  await clickSwitch(page, "short");
  const marker = "APPENDED-WHILE-HIDDEN-FOLLOWER";
  await appendWhileHidden(page, marker);
  await clickSwitch(page, "long");
  await expect
    .poll(() =>
      page.evaluate(
        (text) => window.__switchProbe.hasText("long", text),
        marker,
      ),
    )
    .toBe(true);
  await expectStrictBottom(page, "follower after content arrived while hidden");
});

test("content arriving while hidden: a free reader keeps the reading row where it was", async ({
  page,
}) => {
  await open(page, false);
  const before = await detach(page);
  await clickSwitch(page, "short");
  await appendWhileHidden(page, "APPENDED-WHILE-HIDDEN-READER");
  await clickSwitch(page, "long");
  await settle(page);
  await expectReadingRowHeld(
    page,
    before,
    "reader after content arrived while hidden",
  );
});

test("window resized while hidden: a following thread shown again is at the strict bottom", async ({
  page,
}) => {
  await open(page, false);
  await follow(page);
  await clickSwitch(page, "short");
  await page.setViewportSize({ width: 1000, height: 640 });
  await nextFrames(page, 3);
  await clickSwitch(page, "long");
  await expect
    .poll(async () => (await view(page)).clientHeight)
    .toBeLessThan(640);
  await expectStrictBottom(page, "follower after a resize while hidden");
});

test("window resized while hidden: a free reader keeps the reading row where it was", async ({
  page,
}) => {
  await open(page, false);
  const before = await detach(page);
  await clickSwitch(page, "short");
  await page.setViewportSize({ width: 1000, height: 640 });
  await nextFrames(page, 3);
  await clickSwitch(page, "long");
  await expect
    .poll(async () => (await view(page)).clientHeight)
    .toBeLessThan(before.clientHeight);
  await settle(page);
  await expectReadingRowHeld(
    page,
    before,
    "reader after a resize while hidden",
  );
});

test("round trips leave a free reader's scroll position unchanged", async ({
  page,
}) => {
  await open(page, false);
  const before = await detach(page);
  for (let trip = 0; trip < 2; trip += 1) {
    await clickSwitch(page, "short");
    await clickSwitch(page, "long");
  }
  await settle(page);
  const after = await view(page);
  expect(after.scrollTop, "scrollTop").toBeCloseTo(before.scrollTop, 0);
  expect(after.mode, "mode").toBe("free-scrolling");
  await expectReadingRowHeld(page, before, "reader after round trips");
});

test("round trips leave a following thread at the strict bottom", async ({
  page,
}) => {
  await open(page, false);
  const before = await follow(page);
  for (let trip = 0; trip < 2; trip += 1) {
    await clickSwitch(page, "short");
    await clickSwitch(page, "long");
  }
  await settle(page);
  const after = await view(page);
  expect(after.scrollTop, "scrollTop").toBeCloseTo(before.scrollTop, 0);
  await expectStrictBottom(page, "follower after round trips");
});

interface PaintFrame {
  readonly opacity: number;
  readonly held: boolean;
  readonly hasMarker: boolean;
  readonly fromEnd: number | null;
  readonly mode: string | null;
}

declare global {
  interface Window {
    __paintFrames: PaintFrame[];
    __stopPaintFrames: () => void;
  }
}

/** Records the long thread's painted opacity, hold and transcript on every frame. */
async function recordPaintFrames(page: Page, marker: string): Promise<void> {
  await page.evaluate((text) => {
    window.__paintFrames = [];
    let running = true;
    window.__stopPaintFrames = () => {
      running = false;
    };
    const tick = (): void => {
      const probe = window.__switchProbe;
      const paint = probe.paint("long");
      const view = probe.shown() === "long" ? probe.view() : null;
      window.__paintFrames.push({
        opacity: paint === null ? -1 : paint.opacity,
        held: paint !== null && paint.held,
        hasMarker: probe.hasText("long", text),
        fromEnd: view === null ? null : view.fromEnd,
        mode: view === null ? null : view.mode,
      });
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, marker);
}

test("a return mid-stream holds the record unpainted until its transcript is laid out, then paints it current and at the bottom", async ({
  page,
}) => {
  await open(page, false);
  await follow(page);
  await page.evaluate(() => window.__switchProbe.setTurn("long", true));
  await clickSwitch(page, "short");
  const marker = "APPENDED-MID-STREAM";
  await appendWhileHidden(page, marker);
  await nextFrames(page, STILL_FRAMES);
  expect(
    await page.evaluate(
      (text) => window.__switchProbe.hasText("long", text),
      marker,
    ),
    "the hidden transcript skips the streamed turn",
  ).toBe(false);

  await recordPaintFrames(page, marker);
  await clickSwitch(page, "long");
  await page.waitForFunction(
    () => {
      const recent = window.__paintFrames.slice(-3);
      return (
        recent.length === 3 &&
        recent.every((frame) => !frame.held && frame.opacity === 1)
      );
    },
    undefined,
    { polling: "raf" },
  );
  await page.evaluate(() => {
    window.__stopPaintFrames();
  });
  const frames = await page.evaluate(() => window.__paintFrames);

  const held = frames.filter((frame) => frame.held);
  expect(held.length, "the reveal took a hold").toBeGreaterThan(0);
  expect(
    held.map((frame) => frame.opacity),
    "every held frame is unpainted",
  ).toEqual(held.map(() => 0));
  const firstPainted = frames.find(
    (frame) => !frame.held && frame.opacity === 1,
  );
  expect(firstPainted, "a painted frame follows the hold").toBeDefined();
  expect(firstPainted?.hasMarker, "the first painted frame is current").toBe(
    true,
  );
  expect(firstPainted?.mode).toBe("following-end");
  expect(firstPainted?.fromEnd ?? Infinity).toBeLessThanOrEqual(
    STRICT_BOTTOM_PX,
  );
});
