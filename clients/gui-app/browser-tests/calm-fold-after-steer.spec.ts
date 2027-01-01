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

interface FrameSample {
  readonly frame: number;
  readonly top: number;
  readonly maxTop: number;
  readonly end: number;
  readonly upperRowTop: number | null;
  readonly steerTop: number | null;
  readonly rowKeys: readonly string[];
}

interface WriterEvent {
  readonly frame: number;
  readonly order: number;
  readonly source: string;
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
      trustedInput: boolean;
    };
  }
}

async function openDetailed(page: Page): Promise<void> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&turns=24&tailBytes=65536&view=detailed`,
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
      trustedInput: false,
    };
    let order = 0;
    const sample = (frame: number): void => {
      const upper = scroller.querySelector<HTMLElement>(
        '[data-message-id="message-46"]',
      );
      const steer = scroller.querySelector<HTMLElement>(
        '[data-message-id="steered-person-message"]',
      );
      const bounds = scroller.getBoundingClientRect();
      capture.frames.push({
        frame,
        top: scroller.scrollTop,
        maxTop: scroller.scrollHeight - scroller.clientHeight,
        end: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
        upperRowTop: upper
          ? upper.getBoundingClientRect().top - bounds.top
          : null,
        steerTop: steer ? steer.getBoundingClientRect().top - bounds.top : null,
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
      if (
        typeof source !== "string" ||
        typeof from !== "number" ||
        typeof to !== "number"
      )
        return;
      capture.writers.push({
        frame: capture.frames.length,
        order: order++,
        source,
        from,
        to,
      });
    };
    const input = (event: WheelEvent): void => {
      if (!event.isTrusted) return;
      capture.trustedInput = true;
      capture.inputOrder = order++;
    };
    scroller.addEventListener("legend-list-scroller-moved", moved);
    scroller.addEventListener("wheel", input, { passive: true });
    capture.stop = (): void => {
      stopFrames();
      scroller.removeEventListener("legend-list-scroller-moved", moved);
      scroller.removeEventListener("wheel", input);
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

function changingWritesPerFrame(writers: readonly WriterEvent[]): number[] {
  const counts = new Map<number, number>();
  for (const write of writers) {
    if (Math.abs(write.to - write.from) <= 0.01) continue;
    counts.set(write.frame, (counts.get(write.frame) ?? 0) + 1);
  }
  return [...counts.values()];
}

for (const firstSteer of ["during a command", "between commands"] as const) {
  test(`Detailed preserves the steer's viewport ${firstSteer} and glides only the next tool's overflow`, async ({
    page,
  }) => {
    await openDetailed(page);
    const turnId = await beginTurn(page);
    const firstTool = await startVisibleTool(page);
    if (firstSteer === "between commands") await completeTool(page, firstTool);
    await startCapture(page);
    await steer(page);
    if (firstSteer === "during a command") await completeTool(page, firstTool);
    await waitForFoldExit(page);

    const fold = await page.evaluate(() => {
      const capture = window.__calmFoldCapture;
      const geometry = window.__chatScrollProbe.geometry();
      const state = window.__chatScrollProbe.windowState();
      if (!capture || !geometry) throw new Error("missing fold measurements");
      const firstSteer = capture.frames.findIndex(
        (frame) => frame.steerTop !== null,
      );
      return {
        frames: capture.frames.slice(firstSteer),
        writers: capture.writers.filter((write) => write.frame > firstSteer),
        activeTurnId: state?.activeTurnId ?? null,
      };
    });
    expect(fold.activeTurnId).toBe(turnId);
    const upperPositions = fold.frames
      .map((frame) => frame.upperRowTop)
      .filter((top): top is number => top !== null);
    const steerPositions = fold.frames
      .map((frame) => frame.steerTop)
      .filter((top): top is number => top !== null);
    expect(upperPositions.length).toBeGreaterThan(2);
    expect(
      Math.max(...upperPositions) - Math.min(...upperPositions),
    ).toBeLessThanOrEqual(1);
    expect(steerPositions.at(-1)).toBeLessThan(steerPositions[0]);
    expect(fold.frames.at(-1)?.rowKeys).toEqual(fold.frames[0]?.rowKeys);
    expect(fold.frames.every((frame) => frame.end <= STRICT_BOTTOM_PX)).toBe(
      true,
    );
    // WebKit can round the native offset by one pixel at a fractional
    // edge. Neither writer may move it during the hold.
    const held = fold.frames.map((frame) => frame.top);
    expect(Math.max(...held) - Math.min(...held)).toBeLessThanOrEqual(1);
    expect(changingWritesPerFrame(fold.writers)).toEqual([]);

    const beforeNextTool = await page.evaluate(() => {
      const geometry = window.__chatScrollProbe.geometry();
      if (!geometry) throw new Error("missing transcript geometry");
      return {
        top: geometry.scrollTop,
        maxTop: geometry.scrollHeight - geometry.clientHeight,
        frameCount: window.__calmFoldCapture?.frames.length ?? 0,
      };
    });
    const command = "node garden/move-next.mjs";
    await activeTool(page, command);
    await expect(page.getByText(command, { exact: false })).toBeVisible();
    await page.waitForFunction(
      ({ startTop, startMaxTop, epsilon }) => {
        const geometry = window.__chatScrollProbe.geometry();
        if (!geometry) return false;
        const maxTop = geometry.scrollHeight - geometry.clientHeight;
        return (
          maxTop > startMaxTop &&
          geometry.scrollTop > startTop &&
          maxTop - geometry.scrollTop <= epsilon
        );
      },
      {
        startTop: beforeNextTool.top,
        startMaxTop: beforeNextTool.maxTop,
        epsilon: STRICT_BOTTOM_PX,
      },
      { polling: "raf" },
    );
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
    const glide = trace.frames.slice(beforeNextTool.frameCount);
    const positions = glide.map((frame) => frame.top);
    const overflow = afterNextTool.maxTop - beforeNextTool.maxTop;

    expect(
      positions.some(
        (top) => top > beforeNextTool.top && top < afterNextTool.top,
      ),
    ).toBe(true);
    expect(afterNextTool.activeTurnId).toBe(turnId);
    expect(afterNextTool.top).toBeGreaterThan(beforeNextTool.top);
    expect(
      Math.abs(afterNextTool.top - afterNextTool.maxTop),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(afterNextTool.top - beforeNextTool.top - overflow),
    ).toBeLessThanOrEqual(1);
    expect(
      positions.every(
        (top, index) => index === 0 || top >= positions[index - 1],
      ),
    ).toBe(true);
    expect(
      Math.max(0, ...changingWritesPerFrame(trace.writers)),
      trace.writers
        .map((w) => [w.frame, w.source, w.from, w.to].join(" "))
        .join("\n"),
    ).toBeLessThanOrEqual(1);
  });
}

test("a trusted 15 px wheel during the held exit takes ownership without a later corrective write", async ({
  page,
}) => {
  await openDetailed(page);
  await beginTurn(page);
  const command = await startVisibleTool(page);
  const scroller = page.getByTestId("chat-messages-scroll");
  const box = await scroller.boundingBox();
  if (!box) throw new Error("missing transcript viewport");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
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
      page.evaluate(() => window.__calmFoldCapture?.trustedInput ?? false),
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
  const inputOrder = await page.evaluate(
    () => window.__calmFoldCapture?.inputOrder ?? null,
  );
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
  expect(settledTop).toBe(afterInput);
  expect(laterWrites).toEqual([]);
  expect(
    Math.max(0, ...changingWritesPerFrame(trace.writers)),
  ).toBeLessThanOrEqual(1);
});
