import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import { z } from "zod";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";
import {
  NOTHING_IN_CHATS,
  RESTYLED_IN_CHATS,
  restyledDuring,
} from "./support/restyled-elements";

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
      readonly putLateContent: (
        name: ThreadName,
        rowKey: string,
        kind: "picture" | "comparison" | "pair" | "page",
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
/** The page with the short thread shown and the long one not opened yet. */
async function loadShort(page: Page, query: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    `${fixture("kept-thread-switch")}?steps=${String(LONG_STEPS)}${query}`,
  );
  await page.waitForFunction(() => window.__switchProbe.ready());
}

async function load(page: Page, query: string): Promise<void> {
  await loadShort(page, query);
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
}

async function open(page: Page, warm: boolean): Promise<void> {
  await load(page, "");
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

/** One part of a long answer: a heading, prose, a list, code and a table. */
function answerPart(part: number): string {
  const n = String(part);
  return [
    `## Section ${n}`,
    `The \`handler${n}\` reads the **body** first and then [checks it](https://example.test/${n}).`,
    Array.from(
      { length: 5 },
      (_unused, i) => `- **step ${String(i)}** calls \`run${n}\``,
    ).join("\n"),
    `\`\`\`ts\n${`const value = await run${n}(input.items[0], { retry: 1 });\n`.repeat(20)}\`\`\``,
    `| Name | Before | After |\n|---|---:|---:|\n${"| row | 7 | 9 |\n".repeat(5)}`,
  ].join("\n\n");
}

/** Gives the shown thread an answer of 15 such parts, and waits until it is drawn. */
async function giveLongAnswer(page: Page, name: ThreadName): Promise<void> {
  const text = Array.from({ length: 15 }, (_unused, i) => answerPart(i)).join(
    "\n\n",
  );
  await page.evaluate(
    ([thread, answer]) => window.__switchProbe.appendTurn(thread, answer, 0),
    [name, `${text}\n\nLONG-ANSWER-END`] as const,
  );
  await page.waitForFunction(
    (thread) => window.__switchProbe.hasText(thread, "LONG-ANSWER-END"),
    name,
  );
}

/** What a round trip restyles: to the long thread, and back to the short one. */
async function restyledByRoundTrip(
  page: Page,
  cdp: CDPSession,
): Promise<readonly [number, number]> {
  await switchTo(page, "long");
  await switchTo(page, "short");
  const toLong = await restyledDuring(cdp, () => clickSwitch(page, "long"));
  await settle(page);
  const toShort = await restyledDuring(cdp, () => clickSwitch(page, "short"));
  return [toLong, toShort];
}

for (const { threads, query, longAnswers } of [
  { threads: "threads with short answers", query: "", longAnswers: false },
  { threads: "threads with long answers", query: "", longAnswers: true },
  {
    threads: "chats of one task with long answers",
    query: "&samePane",
    longAnswers: true,
  },
]) {
  test(`a switch between two kept ${threads} restyles next to nothing in them`, async ({
    page,
  }) => {
    await load(page, query);
    if (longAnswers) {
      for (const name of ["long", "short"] as const) {
        await clickSwitch(page, name);
        await giveLongAnswer(page, name);
      }
    }
    const cdp = await page.context().newCDPSession(page);
    const whole = await restyledByRoundTrip(page, cdp);
    // The same switches with nothing in either chat to style: the difference
    // is what they restyle inside the chats.
    await page.addStyleTag({ content: NOTHING_IN_CHATS });
    const around = await restyledByRoundTrip(page, cdp);
    const counts = JSON.stringify({ whole, around });
    expect(whole[0] - around[0], counts).toBeLessThan(RESTYLED_IN_CHATS);
    expect(whole[1] - around[1], counts).toBeLessThan(RESTYLED_IN_CHATS);
  });
}

test("a chat opened for the first time restyles next to nothing in the long chat of its task that it replaces", async ({
  page,
}) => {
  const cdp = await page.context().newCDPSession(page);
  const firstShow = async (leftIsEmpty: boolean): Promise<number> => {
    await loadShort(page, "&samePane");
    await giveLongAnswer(page, "short");
    if (leftIsEmpty) {
      await page.addStyleTag({
        content:
          '[data-testid="stable-tile-surface-record-tile-short"] > * { display: none !important; }',
      });
    }
    await nextFrames(page, STILL_FRAMES);
    return restyledDuring(cdp, () => clickSwitch(page, "long"));
  };
  const whole = await firstShow(false);
  const around = await firstShow(true);
  expect(whole - around, JSON.stringify({ whole, around })).toBeLessThan(
    RESTYLED_IN_CHATS,
  );
});

/** Counts the frames in which the hidden long thread is laid out, from now on. */
async function countMeasuringFrames(
  page: Page,
): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const record = document.querySelector<HTMLElement>(
      '[data-testid="stable-tile-surface-record-tile-long"]',
    );
    if (record === null) throw new Error("the long thread has no record");
    window.__measuringFrames = 0;
    new MutationObserver(() => {
      if (record.style.contentVisibility === "visible")
        window.__measuringFrames += 1;
    }).observe(record, { attributes: true, attributeFilter: ["style"] });
  });
  return () => page.evaluate(() => window.__measuringFrames);
}

test("a hidden thread is laid out after a change until nothing in it moves, and a still one never", async ({
  page,
}) => {
  await open(page, false);
  await switchTo(page, "long");
  await putLateContent(page, "pair");
  const record = page.getByTestId("stable-tile-surface-record-tile-long");
  // An animation without an end, as a running turn's, is no change.
  await record
    .locator("[data-row-key]")
    .last()
    .evaluate((row) => {
      const spinner = document.createElement("div");
      spinner.className = "animate-spin";
      row.append(spinner);
    });
  await clickSwitch(page, "short");
  // Past the one frame that every thread just left is laid out in.
  await nextFrames(page, STILL_FRAMES);
  const measured = await countMeasuringFrames(page);
  await nextFrames(page, STILL_FRAMES);
  expect(await measured(), "a still thread").toBe(0);
  await expect(record).toHaveCSS("content-visibility", "hidden");
  await expect(record).not.toHaveAttribute("inert");

  await page.evaluate(() => window.__switchProbe.deliverLateContent());
  // The picture's size, and then that of the box that takes it.
  await expect.poll(measured).toBeGreaterThanOrEqual(2);
  await nextFrames(page, STILL_FRAMES);
  const settled = await measured();
  expect(settled).toBeLessThanOrEqual(6);
  await nextFrames(page, STILL_FRAMES);
  expect(await measured(), "the thread is still again").toBe(settled);
});

test("a hidden thread of the pane on screen is laid out at the pane's new size", async ({
  page,
}) => {
  await load(page, "&samePane");
  await nextFrames(page, STILL_FRAMES);
  const measured = await countMeasuringFrames(page);
  await page.setViewportSize({ width: 1000, height: 640 });
  await expect.poll(measured).toBeGreaterThanOrEqual(1);
});

for (const { when, leave } of [
  {
    when: "that was there when the thread was left",
    leave: async (page: Page) => {
      await page.evaluate(() => window.__switchProbe.deliverLateContent());
      await expect(countIn(page)).not.toHaveText("0");
      await expect(countIn(page)).toHaveAttribute("data-in-view", "true");
      await clickSwitch(page, "short");
    },
  },
  {
    when: "that arrives in a hidden thread",
    leave: async (page: Page) => {
      await clickSwitch(page, "short");
      await nextFrames(page, STILL_FRAMES);
      await page.evaluate(() => window.__switchProbe.deliverLateContent());
    },
  },
]) {
  test(`a page ${when} runs on there, and is not told that it left the view`, async ({
    page,
  }) => {
    await open(page, false);
    await switchTo(page, "long");
    await putLateContent(page, "page");
    await leave(page);
    await nextFrames(page, STILL_FRAMES);
    const count = async (): Promise<number> =>
      Number(await countIn(page).textContent());
    const before = await count();
    await expect.poll(count).toBeGreaterThan(before + STILL_FRAMES);
    // A player pauses when it is told so.
    expect(await countIn(page).getAttribute("data-in-view")).not.toBe("false");
  });
}

/** What the page put in the thread has counted. */
function countIn(page: Page): Locator {
  return page
    .frameLocator('iframe[title="A page in the chat"]')
    .locator("#count");
}

/** Puts content that has not arrived yet in the shown long thread's last row. */
async function putLateContent(
  page: Page,
  kind: "pair" | "page",
): Promise<void> {
  await page.evaluate((content) => {
    const rowKey = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-thread="long"] [data-row-key]',
      ),
    ).at(-1)?.dataset.rowKey;
    if (rowKey === undefined) throw new Error("the long thread has no row");
    window.__switchProbe.putLateContent("long", rowKey, content);
  }, kind);
}

test("nothing in a hidden thread takes the focus, a click or a find hit while it changes", async ({
  page,
}) => {
  await open(page, false);
  await switchTo(page, "long");
  await page.evaluate(() => {
    const row = document.querySelector('[data-thread="long"] [data-row-key]');
    if (row === null) throw new Error("the long thread has no row");
    const button = document.createElement("button");
    button.dataset.testid = "changing-button";
    button.textContent = "Changing";
    // Over the thread's whole box.
    button.style.cssText = "position:fixed;inset:0;z-index:50";
    row.append(button);
  });
  await clickSwitch(page, "short");
  await nextFrames(page, STILL_FRAMES);
  const reached = await page.evaluate(async (count) => {
    const button = document.querySelector<HTMLElement>(
      '[data-testid="changing-button"]',
    );
    const shown = document.querySelector(
      '[data-testid="stable-tile-surface-record-tile-short"]',
    );
    if (button === null || shown === null) throw new Error("nothing to reach");
    const { left, top, width, height } = shown.getBoundingClientRect();
    const taken = new Set<string>();
    const reach = (from: string): void => {
      button.focus();
      if (document.activeElement === button) taken.add(`focus, ${from}`);
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      if (hit === button) taken.add(`click, ${from}`);
      if (window.find("Changing")) taken.add(`find, ${from}`);
    };
    const channel = new MessageChannel();
    channel.port1.onmessage = () => reach("between frames");
    for (let i = 0; i < count; i += 1) {
      await new Promise(requestAnimationFrame);
      reach("in a frame");
      // Each frame changes it, so it is laid out in the next one.
      button.style.paddingTop = `${String(i)}px`;
      channel.port2.postMessage(null);
    }
    return [...taken];
  }, STILL_FRAMES);
  expect(reached).toEqual([]);
  await expect(page.getByTestId("changing-button")).toHaveCSS(
    "padding-top",
    `${String(STILL_FRAMES - 1)}px`,
  );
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
    __measuringFrames: number;
    /** The browser's own find; `lib.dom.d.ts` leaves it out. */
    readonly find: (text: string) => boolean;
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
