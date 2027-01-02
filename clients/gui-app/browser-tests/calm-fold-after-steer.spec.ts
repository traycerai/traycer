import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures";
import { STRICT_BOTTOM_PX } from "./support/chat-scroll-oracle";
import { installFrameReader } from "./support/painted-frames";

const STEER = "A specific steer that must stay readable.";

interface ActivityProbe {
  readonly startTurn: () => string;
  readonly startTool: (command: string) => string;
  readonly completeTool: (blockId: string) => void;
  readonly steer: (text: string) => void;
}

interface FrameSample extends PaintedRow {
  readonly frameTime: number;
  readonly sampledAt: number;
  readonly frame: number;
  readonly end: number;
  readonly liveHeight: number;
  readonly indicator: number | null;
  readonly endInset: string;
  readonly rowKeys: readonly string[];
}

interface WriterEvent {
  readonly frame: number;
  readonly order: number;
  readonly source: string;
  readonly path: string;
  readonly from: number;
  readonly to: number;
}

declare global {
  interface Window {
    __activityProbe: ActivityProbe;
    __calmFoldCapture?: {
      readonly frames: FrameSample[];
      readonly writers: WriterEvent[];
      stop: () => void;
      inputOrder: number | null;
      wheelExitHeight: number | null;
    };
  }
}

async function openDetailed(
  page: Page,
  turns: number,
  standalone: boolean,
): Promise<void> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&turns=${turns}&tailBytes=65536&view=detailed&sliceIntegrity=1${standalone ? "&dock=none" : ""}`,
  );
  await page.waitForFunction(
    () =>
      "__activityProbe" in window &&
      window.__chatScrollProbe.geometry() !== null,
    undefined,
    { polling: "raf" },
  );
  await installFrameReader(page);
  await expect(page.getByTestId("chat-messages-scroll")).toBeVisible();
}

async function startCapture(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (!scroller) throw new Error("missing transcript scroller");
    const capture = {
      frames: [] as FrameSample[],
      writers: [] as WriterEvent[],
      stop: (): void => undefined,
      inputOrder: null as number | null,
      wheelExitHeight: null as number | null,
    };
    let order = 0;
    let foldingKey: string | undefined;
    const measuredSize = (key: string) =>
      window.__chatScrollProbe.measuredSize?.(key) ?? null;
    const sample = (frame: number): void => {
      const steer = scroller.querySelector<HTMLElement>(
        '[data-message-id="steered-person-message"]',
      );
      // The message two turns back can leave the render window. The
      // folding assistant itself supplies a visible, stable upper edge.
      const id = steer?.dataset.steeredAfter;
      const parts = id
        ? Array.from(
            scroller.querySelectorAll<HTMLElement>(
              `[data-message-id="${CSS.escape(id)}"][data-row-key]`,
            ),
          )
        : [];
      const upper =
        parts.find((part) => part.dataset.rowKey === foldingKey) ??
        parts.find((part) =>
          part.querySelector('[data-testid="activity-live-window"]'),
        );
      const key = upper?.dataset.rowKey;
      if (key) foldingKey = key;
      const bounds = scroller.getBoundingClientRect();
      const above = scroller.querySelector(
        '[data-row-key="assistant:turn-23"]',
      );
      capture.frames.push({
        frameTime: Number(document.timeline.currentTime),
        sampledAt: performance.now(),
        frame,
        top: scroller.scrollTop,
        maxTop: scroller.scrollHeight - scroller.clientHeight,
        end: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
        upperRowTop: upper
          ? upper.getBoundingClientRect().top - bounds.top
          : null,
        // The CSS box may be a frame ahead of the size used to position
        // the next row. Read that size independently of both painted edges.
        endInset: scroller.style.getPropertyValue("--transcript-end-inset"),
        indicator: measuredSize("assistant:turn-burst-1:part:1"),
        upperHeight: key ? measuredSize(key) : null,
        prefix: above
          ? above.getBoundingClientRect().bottom -
            bounds.top +
            scroller.scrollTop
          : null,
        liveHeight:
          upper
            ?.querySelector('[data-testid="activity-live-window"]')
            ?.getBoundingClientRect().height ?? 0,
        steerTop: steer?.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
          ? steer.getBoundingClientRect().top - bounds.top
          : null,
        rowKeys: Array.from(
          scroller.querySelectorAll<HTMLElement>("[data-row-key]"),
          (row) => row.dataset.rowKey ?? "",
        ),
      });
    };
    const stopFrames = window.__inEveryFrame((frame, finalLayout) => {
      if (finalLayout) sample(frame);
    });
    const moved = (event: Event): void => {
      const detail: unknown = Reflect.get(event, "detail");
      if (typeof detail !== "object" || detail === null) return;
      const source: unknown = Reflect.get(detail, "source");
      const from: unknown = Reflect.get(detail, "from");
      const to: unknown = Reflect.get(detail, "to");
      if (typeof from !== "number" || typeof to !== "number") return;
      capture.writers.push({
        frame: capture.frames.length,
        order: order++,
        // Browser fixtures are unminified. Distinguish advance → glide
        // from issue → ordinary follow and a delayed list end command.
        path: new Error().stack ?? "",
        source: typeof source === "string" ? source : "list",
        from,
        to,
      });
    };
    const input = (event: WheelEvent): void => {
      if (!event.isTrusted || capture.inputOrder !== null) return;
      const exit = scroller.querySelector(
        '[data-testid="activity-live-window"][data-shown="false"]',
      );
      capture.wheelExitHeight = exit?.getBoundingClientRect().height ?? 0;
      capture.inputOrder = order++;
    };
    scroller.addEventListener("legend-list-scroller-moved", moved);
    scroller.addEventListener("wheel", input, { passive: true, capture: true });
    capture.stop = (): void => {
      stopFrames();
      scroller.removeEventListener("legend-list-scroller-moved", moved);
      scroller.removeEventListener("wheel", input, true);
    };
    window.__calmFoldCapture = capture;
  });
}

async function beginTurn(page: Page): Promise<string> {
  return page.evaluate(() => window.__activityProbe.startTurn());
}

async function activeTool(page: Page, command: string): Promise<string> {
  return page.evaluate(
    (text) => window.__activityProbe.startTool(text),
    command,
  );
}

async function startVisibleTool(page: Page): Promise<string> {
  const id = await activeTool(page, "node garden/check-first.mjs");
  await expect(
    page.getByText("node garden/check-first.mjs", { exact: false }),
  ).toBeInViewport();
  await page.waitForFunction(() => {
    const geometry = window.__chatScrollProbe.geometry();
    return (
      geometry &&
      geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop <= 1 &&
      document.querySelector(
        '[data-testid="activity-live-window"][data-shown="true"]',
      )
    );
  });
  return id;
}

async function completeTool(page: Page, blockId: string): Promise<void> {
  await page.evaluate((id) => window.__activityProbe.completeTool(id), blockId);
}

async function steer(page: Page): Promise<void> {
  await page.evaluate((text) => window.__activityProbe.steer(text), STEER);
  await expect(page.getByText(STEER, { exact: true })).toBeVisible();
}

async function waitForFoldExit(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const frames = window.__calmFoldCapture?.frames ?? [];
      const arrived = frames.filter((frame) => frame.steerTop !== null);
      if (
        arrived.length < 5 ||
        document.querySelector('[data-testid="activity-live-window"]')
      )
        return false;
      const tail = arrived.slice(-4);
      const top = tail.at(-1)?.steerTop;
      return (
        top !== null &&
        top !== undefined &&
        tail.every(
          (frame) =>
            frame.steerTop !== null && Math.abs(frame.steerTop - top) < 0.1,
        )
      );
    },
    undefined,
    { polling: "raf" },
  );
}

async function stopCapture(page: Page): Promise<{
  readonly frames: readonly FrameSample[];
  readonly writers: readonly WriterEvent[];
}> {
  return page.evaluate(() => {
    const capture = window.__calmFoldCapture;
    if (!capture) throw new Error("frame capture was not installed");
    capture.stop();
    return { frames: capture.frames, writers: capture.writers };
  });
}

interface PaintedRow {
  readonly top: number;
  readonly maxTop: number;
  readonly prefix: number | null;
  readonly upperRowTop: number | null;
  readonly upperHeight: number | null;
  readonly steerTop: number | null;
}

function measured(frame: PaintedRow): frame is PaintedRow & {
  prefix: number;
  upperRowTop: number;
  upperHeight: number;
  steerTop: number;
} {
  return (
    frame.prefix !== null &&
    frame.upperRowTop !== null &&
    frame.upperHeight !== null &&
    frame.steerTop !== null
  );
}

function unexplainedStep(
  before: PaintedRow,
  after: PaintedRow,
  writes: readonly WriterEvent[],
): string | null {
  if (!measured(before) || !measured(after)) return "missing row measurement";
  const prefix = after.prefix - before.prefix;
  let compensation = 0;
  let glide = 0;
  for (const w of writes) {
    if (/\b(?:issue|scrollToEnd)\b/.test(w.path)) return "end reissue";
    const delta = w.to - w.from;
    if (!delta) continue;
    if (w.source === "list") {
      if (compensation || delta !== Math.round(prefix)) return "list remainder";
      compensation = delta;
    } else {
      if (glide || delta < 0 || !/\bglide\b/.test(w.path))
        return "non-glide writer";
      glide = delta;
    }
  }
  // A shorter natural end (including a closing reserve) can clamp the
  // offset. Only the part of the range change that reaches the view counts.
  const scroll = Math.min(before.top + compensation + glide, after.maxTop);
  const command = prefix - (scroll - before.top);
  const steer = command + after.upperHeight - before.upperHeight;
  if (Math.abs(after.upperRowTop - before.upperRowTop - command) > 1)
    return "command drift";
  if (Math.abs(after.steerTop - before.steerTop - steer) > 1)
    return "message drift";
  return null;
}

function checkMotion(
  frames: readonly FrameSample[],
  writers: readonly WriterEvent[],
  shrink: number,
) {
  for (let i = shrink; i < frames.length; i++) {
    const writes = writers.filter((w) => w.frame === i);
    const error = unexplainedStep(frames[i - 1], frames[i], writes);
    if (error)
      throw new Error(
        JSON.stringify({
          error,
          i,
          before: frames[i - 1],
          after: frames[i],
          writes,
        }),
      );
  }
}

// Extracted from the forced 519 → 98 opening and the first typed draft's
// completion. A matching prefix adjustment alone cannot prove follow.
test("rejects a stranded end and a completion written by ordinary follow", () => {
  const before = {
    top: 15428,
    maxTop: 15492,
    prefix: 15760,
    upperRowTop: 332,
    upperHeight: 60,
    steerTop: 392,
  };
  const after = {
    ...before,
    top: 2108,
    maxTop: 2108,
    prefix: 2380,
    upperRowTop: 272,
    steerTop: 332,
  };
  const list = {
    frame: 31,
    order: 0,
    source: "list",
    path: "scrollAdjustBy",
    from: 15428,
    to: 2048,
  };
  const follow = {
    frame: 31,
    order: 1,
    source: "app",
    path: "issue",
    from: 2048,
    to: 2108,
  };
  expect(unexplainedStep(before, after, [list, follow])).toBe("end reissue");
  expect(unexplainedStep(before, after, [{ ...list, to: 2045 }])).toBe(
    "list remainder",
  );
  expect(settledEnd({ top: 17222, maxTop: 17643 })).toBe(false);
});

function settledEnd(frame: Pick<FrameSample, "top" | "maxTop">) {
  return Math.abs(frame.maxTop - frame.top) <= 1;
}

// On a cold WebKit page the base can paint the open command one frame
// before ordinary follow pays the working indicator. The list can also
// round the open end by one pixel on both builds. A carried split must
// arrive paid. The first shrinking frame always uses the full motion check.
function checkArrival(
  engine: string,
  seen: readonly FrameSample[],
  arrival: readonly WriterEvent[],
  {
    firstSteer: first,
    runningWrites,
  }: { firstSteer: number; runningWrites: number },
) {
  const [open, paid] = seen;
  const changes = arrival.filter((w) => w.frame > first && w.from !== w.to);
  if (settledEnd(open) && !changes.length) return seen;
  expect(changes).toHaveLength(1);
  const [write] = changes;
  expect(write.order).toBeLessThan(runningWrites);
  expect(write.frame).toBe(first + 1);
  expect(write.from).toBe(open.top);
  expect(write.to).toBe(paid.top);
  expect(paid.liveHeight).toBe(open.liveHeight);
  if (!measured(open) || !measured(paid)) throw new Error("missing open split");
  if (settledEnd(open)) {
    expect(write.source).toBe("list");
    expect(write.path).toMatch(/\bscrollToEnd\b/);
    const shift = open.top - paid.top;
    expect(Math.abs(shift)).toBe(1);
    expect(open.maxTop).toBe(Math.max(open.top, paid.top));
    if (paid.top !== paid.maxTop) {
      // On main, WebKit reissues the one-line dock's end one pixel
      // short while the indicator is present. The range does not move.
      expect(engine).toBe("webkit");
      expect(arrival.filter((w) => w.frame === write.frame)).toHaveLength(1);
      expect(open.top).toBe(open.maxTop);
      expect(paid.top).toBe(paid.maxTop - 1);
      expect(paid.prefix).toBe(open.prefix);
      expect(paid.rowKeys).toEqual(open.rowKeys);
      expect(paid.maxTop).toBe(open.maxTop);
      expect(paid.top).toBe(open.top - 1);
      for (const frame of [open, paid]) {
        expect(frame.endInset).toBe("130px");
        expect(frame.indicator).toBe(36);
      }
    }
    expect(paid.upperRowTop).toBe(open.upperRowTop + shift);
    expect(paid.steerTop).toBe(open.steerTop + shift);
    return seen;
  }
  expect(paid.top).toBe(paid.maxTop);
  expect(write.source).toBe("app");
  expect(write.path).toMatch(/\bissue\b/);
  expect(write.to).toBe(open.maxTop);
  expect(Math.abs(open.end - (paid.indicator ?? 0))).toBeLessThanOrEqual(1);
  expect(paid.upperRowTop).toBe(open.upperRowTop - open.end);
  expect(paid.steerTop).toBe(open.steerTop - open.end);
  return seen.slice(1);
}

test("only the running command can settle its indicator or round the end before shrink", () => {
  const first = {
    frameTime: 16,
    sampledAt: 18,
    frame: 2,
    top: 15427,
    maxTop: 15480,
    end: 53,
    prefix: 15760,
    upperRowTop: 333,
    upperHeight: 124,
    liveHeight: 64,
    steerTop: 457,
    indicator: 52,
    endInset: "0px",
    rowKeys: [],
  };
  const paid = {
    ...first,
    frame: 3,
    top: 15480,
    end: 0,
    upperRowTop: 280,
    steerTop: 404,
  };
  const write = {
    frame: 2,
    order: 0,
    source: "app",
    path: "issue",
    from: first.top,
    to: paid.top,
  };
  const rounded = {
    ...first,
    top: 15481,
    maxTop: 15481,
    end: 0,
    upperRowTop: 279,
    steerTop: 403,
  };
  const list = {
    ...write,
    from: rounded.top,
    source: "list",
    path: "scrollToEnd",
  };
  const short = {
    ...first,
    top: 15479,
    end: 1,
    upperRowTop: 281,
    steerTop: 405,
  };
  const settle = { ...list, from: short.top };
  const running = { firstSteer: 1, runningWrites: 1 };
  const carried = { firstSteer: 1, runningWrites: 0 };
  const twice = { firstSteer: 1, runningWrites: 2 };
  expect(checkArrival("webkit", [short, paid], [settle], running)).toEqual([
    short,
    paid,
  ]);
  expect(() =>
    checkArrival("webkit", [short, paid], [settle], carried),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [short, paid],
      [{ ...settle, source: "app" }],
      running,
    ),
  ).toThrow();
  const frames = [rounded, paid];
  expect(checkArrival("webkit", frames, [list], running)).toEqual(frames);
  expect(() => checkArrival("webkit", frames, [list], carried)).toThrow();
  expect(() => checkArrival("webkit", frames, [list, list], twice)).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [rounded, { ...paid, maxTop: 15481 }],
      [list],
      running,
    ),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [rounded, { ...paid, liveHeight: 63 }],
      [list],
      running,
    ),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [{ ...rounded, top: 15482, maxTop: 15482 }, paid],
      [{ ...list, from: 15482 }],
      running,
    ),
  ).toThrow();
  const dock = { ...paid, frame: 2, indicator: 36, endInset: "130px" };
  const next = { ...short, frame: 3, indicator: 36, endInset: "130px" };
  const reissue = { ...list, from: dock.top, to: next.top };
  const docked = [dock, next];
  expect(() => checkArrival("chromium", docked, [reissue], running)).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      docked,
      [reissue, { ...reissue, from: next.top }],
      twice,
    ),
  ).toThrow();
  expect(checkArrival("webkit", docked, [reissue], running)).toEqual(docked);
  expect(() => checkArrival("webkit", docked, [reissue], carried)).toThrow();
  expect(() =>
    checkArrival("webkit", docked, [reissue, reissue], twice),
  ).toThrow();
  expect(() =>
    checkArrival("webkit", docked, [{ ...reissue, source: "app" }], running),
  ).toThrow();
  for (const change of [
    { endInset: "0px" },
    { indicator: 52 },
    { maxTop: next.maxTop + 1 },
    { liveHeight: 63 },
  ]) {
    expect(() =>
      checkArrival(
        "webkit",
        [dock, { ...next, ...change }],
        [reissue],
        running,
      ),
    ).toThrow();
  }
  const seen = [first, paid];
  expect(checkArrival("webkit", seen, [write], running)).toEqual([paid]);
  expect(() => checkArrival("webkit", seen, [write], carried)).toThrow();
  expect(() => checkArrival("webkit", seen, [write, write], twice)).toThrow();
  expect(() =>
    checkArrival("webkit", seen, [{ ...write, to: 15479 }], running),
  ).toThrow();
  expect(() =>
    checkArrival("webkit", seen, [{ ...write, source: "list" }], running),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [first, { ...paid, liveHeight: 63 }],
      [write],
      running,
    ),
  ).toThrow();
});

for (const firstSteer of ["during a command", "between commands"] as const) {
  test(`Detailed preserves the steer's viewport ${firstSteer} and glides only the next tool's overflow`, async ({
    page,
    browserName,
  }) => {
    await openDetailed(page, 24, false);
    const turnId = await beginTurn(page);
    const firstTool = await startVisibleTool(page);
    if (firstSteer === "between commands") await completeTool(page, firstTool);
    await startCapture(page);
    await steer(page);
    let runningWrites = 0;
    if (firstSteer === "during a command") {
      // Record the whole arrival, including the next frame in which the
      // running command can settle its indicator or round the end.
      await page.waitForFunction(() => {
        const frames = window.__calmFoldCapture?.frames ?? [];
        const first = frames.findIndex((frame) => frame.steerTop !== null);
        const next = frames.at(first + 1);
        return first >= 0 && next !== undefined && Math.abs(next.end) <= 1;
      });
      // A list write can land between two Playwright calls. Mark the
      // boundary in the same task that completes the command.
      runningWrites = await page.evaluate((id) => {
        const count = window.__calmFoldCapture?.writers.length ?? 0;
        window.__activityProbe.completeTool(id);
        return count;
      }, firstTool);
    }
    await waitForFoldExit(page);

    const fold = await page.evaluate(() => {
      const capture = window.__calmFoldCapture;
      const geometry = window.__chatScrollProbe.geometry();
      const state = window.__chatScrollProbe.windowState();
      if (!capture || !geometry) throw new Error("missing fold measurements");
      const firstSteer = capture.frames.findIndex(
        (frame) => frame.steerTop !== null,
      );
      const openHeight = capture.frames[firstSteer]?.liveHeight ?? 0;
      const shrink = capture.frames.findIndex(
        (sample, i) => i >= firstSteer && sample.liveHeight < openHeight,
      );
      return {
        firstSteer,
        shrink,
        arrival: capture.writers.filter((write) => write.frame < shrink),
        frames: capture.frames.slice(firstSteer),
        activeTurnId: state?.activeTurnId ?? null,
      };
    });
    // Reindexing can move the list before the exit. Keep the trace as a
    // positive control for the sourceless LegendList event.
    await test.info().attach("arrival-writes", {
      body: JSON.stringify({
        writes: fold.arrival,
        frames: fold.frames.slice(0, fold.shrink - fold.firstSteer),
        runningWrites,
      }),
      contentType: "application/json",
    });
    expect(fold.shrink).toBeGreaterThan(0);
    expect(
      fold.arrival.some((w) => w.source === "list" && w.to !== w.from),
    ).toBe(true);
    expect(fold.activeTurnId).toBe(turnId);
    const paid = checkArrival(browserName, fold.frames, fold.arrival, {
      firstSteer: fold.firstSteer,
      runningWrites,
    });
    const upperPositions = paid
      .map((frame) => frame.upperRowTop)
      .filter((top): top is number => top !== null);
    const steerPositions = paid
      .map((frame) => frame.steerTop)
      .filter((top): top is number => top !== null);
    expect(upperPositions.length).toBeGreaterThan(2);
    expect(
      Math.max(...upperPositions) - Math.min(...upperPositions),
    ).toBeLessThanOrEqual(1);
    expect(steerPositions.at(-1)).toBeLessThan(steerPositions[0]);
    expect(fold.frames.at(-1)?.rowKeys).toEqual(fold.frames[0]?.rowKeys);
    expect(paid.every((frame) => frame.end <= STRICT_BOTTOM_PX)).toBe(true);
    const frameCount = await page.evaluate(
      () => window.__calmFoldCapture?.frames.length ?? 0,
    );
    const command = "node garden/move-next.mjs";
    await activeTool(page, command);
    await expect(page.getByText(command, { exact: false })).toBeVisible();
    await page.waitForFunction(
      ({ frameCount, epsilon }) => {
        const capture = window.__calmFoldCapture;
        return (
          capture &&
          capture.frames.length > frameCount &&
          capture.writers.some(
            (write) =>
              write.frame >= frameCount &&
              write.source === "app" &&
              write.to > write.from,
          ) &&
          capture.frames[capture.frames.length - 1].end <= epsilon
        );
      },
      { frameCount, epsilon: STRICT_BOTTOM_PX },
      { polling: "raf" },
    );
    // Include the glide deadline and the subsequent follow reconciliation.
    await page.evaluate(async () => {
      const until = performance.now() + 350;
      while (performance.now() < until)
        await new Promise(requestAnimationFrame);
    });
    const afterNextTool = await page.evaluate(() => {
      const geometry = window.__chatScrollProbe.geometry();
      if (!geometry) throw new Error("missing transcript geometry");
      return {
        top: geometry.scrollTop,
        maxTop: geometry.scrollHeight - geometry.clientHeight,
        activeTurnId:
          window.__chatScrollProbe.windowState()?.activeTurnId ?? null,
      };
    });
    const trace = await stopCapture(page);
    await test.info().attach("fold-and-glide", {
      body: JSON.stringify({ frameCount, shrink: fold.shrink, ...trace }),
      contentType: "application/json",
    });
    checkMotion(trace.frames, trace.writers, fold.shrink);
    const glide = trace.frames.slice(frameCount);
    const offsets = [trace.frames[frameCount - 1], ...glide].map(
      (f) => f.top - (f.prefix ?? 0),
    );
    const intermediate = offsets.some(
      (top) => top > offsets[0] && top < offsets[offsets.length - 1],
    );
    expect(intermediate, JSON.stringify(offsets)).toBe(true);
    expect(offsets.every((top, i) => i === 0 || top >= offsets[i - 1])).toBe(
      true,
    );
    expect(offsets[offsets.length - 1] - offsets[0]).toBeGreaterThan(0);
    expect(afterNextTool.activeTurnId).toBe(turnId);
    expect(settledEnd(afterNextTool)).toBe(true);
    expect(settledEnd(trace.frames[trace.frames.length - 1])).toBe(true);
    await checkAppend(page);
  });
}

async function checkAppend(page: Page) {
  expect(await page.evaluate(() => window.__chatScrollProbe.mode())).toBe(
    "following-end",
  );
  const first = page.locator(
    '[data-message-id="steered-person-message"][data-row-key]',
  );
  await expect(first).toHaveCount(1);
  const original = await first.getAttribute("data-row-key");
  const text = "Check the next command too.";
  await page.evaluate((message) => window.__activityProbe.steer(message), text);
  const second = page.locator(
    '[data-message-id="steered-person-message-2"][data-row-key]',
  );
  await expect(second).toContainText(text);
  await expect(second).toBeInViewport();
  await page.waitForFunction(() => {
    const probe = window.__chatScrollProbe;
    const geometry = probe.geometry();
    return (
      geometry &&
      probe.mode() === "following-end" &&
      Math.abs(
        geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop,
      ) <= 1
    );
  });
  expect(await first.getAttribute("data-row-key")).toBe(original);
  expect(await second.getAttribute("data-row-key")).not.toBe(original);
}

// Reproduce work on the same main thread as the arrival and CSS transition.
// A stall before the transition starts can leave its clock at zero, so also
// block after the first actual shrink, when the easing is steepest.
for (const phase of ["arrival", "reveal", "advancing"] as const) {
  for (const ms of [50, 100, 150]) {
    test(`the message follows the grid after ${ms} ms of work at ${phase}`, async ({
      page,
    }) => {
      await openDetailed(page, 24, false);
      await page.addStyleTag({ content: "html {font-size:15px !important}" });
      await beginTurn(page);
      await completeTool(page, await startVisibleTool(page));
      await completeTool(page, await activeTool(page, "ls garden/beds"));
      await expect(
        page.getByText("ls garden/beds", { exact: false }),
      ).toBeInViewport();
      await page.waitForFunction(() => {
        const grid = document.querySelector(
          '[data-testid="activity-live-window"][data-shown="true"]',
        );
        return (
          grid &&
          grid.getBoundingClientRect().height > 0 &&
          !grid.getAnimations().length
        );
      });
      await startCapture(page);
      const blocked = await page.evaluate(
        ({ phase, ms, text }) =>
          new Promise<number>((resolve) => {
            const selector = '[data-message-id="steered-person-message"]';
            const block = () => {
              const start = performance.now();
              while (performance.now() - start < ms) {
                // Simulate synchronous rendering work.
              }
              resolve(performance.now() - start);
            };
            if (phase === "arrival") {
              const observer = new MutationObserver(() => {
                if (!document.querySelector(selector)) return;
                observer.disconnect();
                block();
              });
              observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["data-message-id"],
              });
            } else {
              const stop = window.__inEveryFrame((_frame, final) => {
                if (!final) return;
                const steer = document.querySelector(selector);
                if (
                  !steer?.checkVisibility({
                    opacityProperty: true,
                    visibilityProperty: true,
                  })
                )
                  return;
                const grid = document.querySelector(
                  '[data-testid="activity-live-window"][data-shown="false"]',
                );
                if (
                  !grid ||
                  (phase === "advancing" &&
                    grid.getBoundingClientRect().height >= 90)
                )
                  return;
                stop();
                block();
              });
            }
            window.__activityProbe.steer(text);
          }),
        { phase, ms, text: STEER },
      );
      expect(blocked).toBeGreaterThanOrEqual(ms);
      await waitForFoldExit(page);
      const trace = await stopCapture(page);
      await test.info().attach("delayed-fold", {
        body: JSON.stringify(trace),
        contentType: "application/json",
      });
      const start = trace.frames.findIndex((f) => f.steerTop !== null);
      expect(start).toBeGreaterThanOrEqual(0);
      const frames = trace.frames.slice(start);
      expect(frames[0].liveHeight).toBe(90);
      expect(frames.at(-1)?.liveHeight).toBe(0);
      const positions = frames.map((frame) => {
        if (frame.steerTop === null || frame.upperRowTop === null)
          throw new Error("Lost a visible row during the fold");
        return frame.steerTop;
      });
      expect(positions[0] - positions[positions.length - 1]).toBe(90);
      for (const [i, frame] of frames.entries()) {
        expect(frame.upperRowTop).toBe(frames[0].upperRowTop);
        if (!i) continue;
        const before = frames[i - 1];
        // The steepest 33.4 ms of this 300 ms curve cover 38.045 px.
        for (const step of [
          before.liveHeight - frame.liveHeight,
          positions[i - 1] - positions[i],
        ]) {
          expect(step).toBeGreaterThanOrEqual(0);
          expect(Math.round(step)).toBeLessThanOrEqual(38);
        }
      }
      expect(
        trace.writers.filter((w) => w.frame > start && w.from !== w.to),
      ).toEqual([]);
      await checkAppend(page);
    });
  }
}

test("releasing an empty turn keeps the docked transcript at the exact end", async ({
  page,
}) => {
  await openDetailed(page, 24, false);
  await beginTurn(page);
  const command = await startVisibleTool(page);
  await startCapture(page);
  await steer(page);
  await completeTool(page, command);
  await waitForFoldExit(page);
  await page.evaluate(() => {
    const frames = window.__calmFoldCapture?.frames;
    const held = frames?.at(-1);
    if (!held || held.prefix === null) throw new Error("missing held row");
    window.__chatScrollProbe.finishTurnReindexed();
    return new Promise<void>((resolve) => {
      // Reindexing temporarily removes the prefix. Wait for its return and
      // a stable range, independently of where the browser actually landed.
      const check = () => {
        const tail = frames?.slice(-6);
        if (
          tail?.every(
            (f) =>
              f.prefix === held.prefix &&
              f.maxTop <= held.maxTop - 64 &&
              f.maxTop === tail[0].maxTop,
          )
        )
          resolve();
        else requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
  });
  const { frames } = await stopCapture(page);
  const tail = frames.slice(-6);
  expect(tail[0].endInset).toBe("130px");
  expect(tail[0].steerTop).not.toBeNull();
  for (const f of tail) {
    expect(f.end).toBe(0);
    expect(f.steerTop).toBe(tail[0].steerTop);
  }
  expect(await page.evaluate(() => window.__chatScrollProbe.mode())).toBe(
    "following-end",
  );
});

test("standalone Detailed continues following after a steer", async ({
  page,
}) => {
  await openDetailed(page, 24, true);
  await beginTurn(page);
  await startVisibleTool(page);
  await steer(page);
  await checkAppend(page);
});

test("a trusted 15 px wheel during the held exit takes ownership without a later corrective write", async ({
  page,
}) => {
  await openDetailed(page, 24, false);
  await beginTurn(page);
  const command = await startVisibleTool(page);
  const scroller = page.getByTestId("chat-messages-scroll");
  const box = await scroller.boundingBox();
  if (!box) throw new Error("missing transcript viewport");
  // The dock puts the closing command under the viewport center. Its inner
  // scroller contains wheel events, so target the transcript above it.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 4);
  await startCapture(page);
  await steer(page);
  await completeTool(page, command);
  const moving = await page.waitForFunction(
    () => {
      const frames = window.__calmFoldCapture?.frames ?? [];
      const first = frames.find((frame) => frame.steerTop !== null);
      const current = frames.at(-1);
      if (
        !first ||
        first.steerTop === null ||
        !current ||
        current.steerTop === null
      )
        return false;
      // A one-pixel edge rounding can occur even without a held exit.
      if (
        first.steerTop - current.steerTop > 1 ||
        !document.querySelector('[data-testid="activity-live-window"]')
      )
        return {
          openHeight: first.liveHeight,
          movement: first.steerTop - current.steerTop,
          top: current.top,
        };
      return false;
    },
    undefined,
    { polling: "raf" },
  );
  const sample = await moving.jsonValue();
  if (!sample) throw new Error("missing exit geometry");
  const { movement, top: beforeInput } = sample;
  expect(movement).toBeGreaterThan(1);
  await page.mouse.wheel(0, -15);
  await expect
    .poll(() =>
      page.evaluate(() => window.__calmFoldCapture?.inputOrder !== null),
    )
    .toBe(true);
  await page.waitForFunction(
    (top) => (window.__chatScrollProbe.geometry()?.scrollTop ?? top) < top,
    beforeInput,
    { polling: "raf" },
  );
  const afterInput = await page.evaluate(
    () => window.__chatScrollProbe.geometry()?.scrollTop ?? -1,
  );
  const { inputOrder, wheelExitHeight } = await page.evaluate(() => {
    if (!window.__calmFoldCapture) throw new Error("missing wheel capture");
    const { inputOrder, wheelExitHeight } = window.__calmFoldCapture;
    return { inputOrder, wheelExitHeight };
  });
  expect(wheelExitHeight).toBeGreaterThan(0);
  expect(wheelExitHeight).toBeLessThan(sample.openHeight);
  await page.waitForFunction(
    () => {
      const capture = window.__calmFoldCapture;
      if (
        !capture ||
        capture.frames.length < 4 ||
        document.querySelector(
          '[data-testid="activity-live-window"][data-shown="false"]',
        )
      )
        return false;
      const tail = capture.frames.slice(-4).map((frame) => frame.top);
      return tail.every((top) => top === tail[0]);
    },
    undefined,
    { polling: "raf" },
  );
  const trace = await stopCapture(page);
  const settledTop = trace.frames.at(-1)?.top ?? -1;
  const laterWrites = trace.writers.filter(
    (write) =>
      write.order > (inputOrder ?? -1) &&
      Math.abs(write.to - write.from) > 0.01,
  );

  expect(afterInput).toBeLessThan(beforeInput);
  expect(laterWrites, JSON.stringify(trace.writers)).toEqual([]);
  // WebKit may deliver the last pixel of the trusted wheel separately.
  expect(settledTop).toBeLessThanOrEqual(afterInput);
  expect(Math.abs(beforeInput - settledTop - 15)).toBeLessThanOrEqual(1);
});

test("Home within the loaded rows releases the remaining fold space", async ({
  page,
}) => {
  await openDetailed(page, 4, false);
  await beginTurn(page);
  const command = await startVisibleTool(page);
  await startCapture(page);
  await steer(page);
  await completeTool(page, command);
  await waitForFoldExit(page);
  const { frames } = await stopCapture(page);
  const open = frames.find((f) => f.steerTop !== null);
  const closed = frames.at(-1);
  if (!open || !closed) throw new Error("missing fold frames");
  expect(open.liveHeight).toBeGreaterThan(0);
  expect(closed.maxTop).toBe(open.maxTop);
  await page.keyboard.press("Home");
  await expect
    .poll(() =>
      page
        .getByTestId("chat-messages-scroll")
        .evaluate((node) => node.scrollTop),
    )
    .toBe(0);
  const maxTop = await page
    .getByTestId("chat-messages-scroll")
    .evaluate((node) => node.scrollHeight - node.clientHeight);
  expect(
    Math.abs(closed.maxTop - maxTop - open.liveHeight),
  ).toBeLessThanOrEqual(1);
});
