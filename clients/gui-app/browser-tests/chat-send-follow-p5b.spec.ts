import { expect, test, type Page } from "@playwright/test";
import { streamRuns } from "./support/chat-send-follow.ts";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

// A free reader reaches the strict bottom while the structural commit of a
// new reply row is still unsettled (the reply streams in bursts, so the
// "two frames of unchanged scrollHeight" settle may not come until the stream
// pauses). The reader must end up following, with no pill, at the bottom.
//
// P5d wheels after the first tool card and the start of the next text block.
// P5e wheels after the first growth of a single text block.

test.use({ viewport: { width: 900, height: 700 }, colorScheme: "light" });

type Variant = "P5d new-keys" | "P5e one-frame";

const RUNS: ReadonlyArray<{
  readonly variant: Variant;
  readonly runs: number;
}> = [
  { variant: "P5d new-keys", runs: 1 },
  { variant: "P5e one-frame", runs: 1 },
];

async function probe(page: Page): Promise<ChatFollowReading> {
  return page.evaluate(() => {
    if (window.__followDriver === undefined) throw new Error("no driver");
    return window.__followDriver.probe();
  });
}

async function startWatching(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frames: ChatFollowFrame[] = [];
    window.__followFrames = frames;
    window.__followStep = "start";
    window.__followWheelAcc = 0;
    document.addEventListener(
      "wheel",
      (event) => {
        window.__followWheelAcc = (window.__followWheelAcc ?? 0) + event.deltaY;
      },
      { capture: true, passive: true },
    );
    let running = true;
    window.__followStop = () => {
      running = false;
    };
    const t0 = performance.now();
    const tick = (): void => {
      if (!running) return;
      if (window.__followDriver !== undefined) {
        frames.push({
          ...window.__followDriver.probe(),
          t: Math.round(performance.now() - t0),
          step: window.__followStep ?? "",
          wheel: window.__followWheelAcc ?? 0,
        });
        window.__followWheelAcc = 0;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function mark(page: Page, step: string): Promise<void> {
  await page.evaluate((s) => {
    window.__followStep = s;
  }, step);
}

function raw(f: ChatFollowFrame, still: boolean): string {
  return `t=${String(f.t).padStart(5)} ${f.step.padEnd(8)} wheel=${String(f.wheel).padStart(4)} dist=${f.distance.toFixed(1).padStart(7)} top=${f.scrollTop.toFixed(0)} sh=${String(f.scrollHeight)} mode=${f.mode} pill=${String(f.pill)} sh-still-2f=${String(still)} last=${f.lastRowKey}`;
}

/** Change-point frames from the first frame of the reader's move on. */
function trace(frames: readonly ChatFollowFrame[]): string {
  const from = Math.max(0, frames.findIndex((f) => f.step === "reach") - 3);
  const rows: string[] = [];
  let prev: ChatFollowFrame | null = null;
  let prevStill = false;
  frames.forEach((f, i) => {
    const still =
      i >= 2 &&
      f.scrollHeight === frames[i - 1].scrollHeight &&
      f.scrollHeight === frames[i - 2].scrollHeight;
    const changed =
      prev === null ||
      f.scrollHeight !== prev.scrollHeight ||
      f.mode !== prev.mode ||
      f.pill !== prev.pill ||
      f.wheel !== 0 ||
      prev.wheel !== 0 ||
      f.distance > 1 !== prev.distance > 1 ||
      f.step !== prev.step ||
      still !== prevStill;
    if (i >= from && changed && rows.length < 70) rows.push(raw(f, still));
    prev = f;
    prevStill = still;
  });
  return rows.join("\n");
}

for (const { variant, runs } of RUNS) {
  for (let run = 1; run <= runs; run += 1) {
    test(`${variant}: a free reader reaching the bottom during a streaming reply follows it`, async ({
      page,
    }) => {
      await page.goto(fixture("chat-send-follow"));
      await page.waitForFunction(() => window.__followDriver?.ready === true);
      await page.evaluate(() => {
        window.__followDriver?.open("idle");
      });
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="chat-messages-scroll"]') !==
          null,
      );
      await page.evaluate(() => {
        const node = document.querySelector<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        node?.scrollTo({ top: node.scrollHeight });
      });
      await expect
        .poll(async () => {
          const r = await probe(page);
          return r.mode === "following-end" && r.distance <= 1;
        })
        .toBe(true);
      await nextFrames(page, 10);

      // A send, so a turn is running and its reply row is yet to appear.
      await page.getByRole("textbox").click();
      await page.keyboard.type("PROBE-PROMPT please continue PROBE-END");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => window.__followDriver?.lastMessageId() !== null,
      );
      const messageId = await page.evaluate(
        () => window.__followDriver?.lastMessageId() ?? null,
      );
      if (messageId === null) throw new Error("the composer sent nothing");
      await nextFrames(page, 20);
      await page.evaluate((id) => {
        window.__followDriver?.host.accept(id);
      }, messageId);
      await nextFrames(page, 20);
      await page.evaluate((id) => {
        window.__followDriver?.host.turnStarted(id);
      }, messageId);
      await nextFrames(page, 30);

      // The reader leaves the tail by about 300px.
      const box = await page.getByTestId("chat-messages-scroll").boundingBox();
      if (box === null) throw new Error("no scroller box");
      await page.mouse.move(box.x + box.width / 2, box.y + 150);
      await wheelsDelivered(page, [{ deltaX: 0, deltaY: -300 }], 0);
      await nextFrames(page, 30);
      const parked = await probe(page);
      expect(parked.mode, "the reader is free before the reply").toBe(
        "free-scrolling",
      );

      await startWatching(page);
      await mark(page, "park");
      await nextFrames(page, 3);
      const before = await probe(page);
      await mark(page, "stream");
      // The first part has four words, tool start and completion. The seventh
      // delta starts a new text block, even if one frame drew several deltas.
      const trigger = await page.evaluate((keys) => {
        const host = window.__followDriver?.host;
        if (!host) throw new Error("no driver");
        const delivered = host.deltasDelivered();
        if (keys) host.streamParts(40);
        else host.streamBursty(70, "p5-reply");
        return delivered + (keys ? 7 : 1);
      }, variant === "P5d new-keys");

      await page.waitForFunction(
        ({ height, delivered }) => {
          const driver = window.__followDriver;
          return (
            driver !== undefined &&
            driver.host.deltasDelivered() >= delivered &&
            driver.probe().scrollHeight > height
          );
        },
        { height: before.scrollHeight, delivered: trigger },
        { timeout: 4000 },
      );
      await nextFrames(page, 1);
      if (variant === "P5d new-keys") {
        // Lose a temporary inset between the latch seeing the wheel and
        // Chromium applying its default action. Only the wheel moves the view.
        await page.getByTestId("chat-messages-scroll").evaluate((node) => {
          const padding = node.style.paddingBottom;
          node.style.paddingBottom = "160px";
          document.addEventListener(
            "wheel",
            () => {
              const before = node.scrollHeight;
              node.style.paddingBottom = padding;
              node.dataset.rangeLost = String(before - node.scrollHeight);
            },
            { once: true, passive: false },
          );
        });
      }
      const start = await probe(page);
      expect(start.distance).toBeGreaterThan(1);
      await mark(page, "reach");
      // A series of small notches can fall behind the growing reply. Let
      // Chrome clamp one real wheel scroll to the end at delivery.
      await wheelsDelivered(
        page,
        [{ deltaX: 0, deltaY: start.scrollHeight }],
        0,
      );
      await page.waitForFunction(
        (from) =>
          window.__followFrames?.some(
            (f) => f.step === "reach" && f.scrollTop > from && f.distance <= 1,
          ) || !window.__followDriver?.host.streaming(),
        start.scrollTop,
      );
      const reachedAt = await page.evaluate(() => {
        window.__followStep = "after";
        return window.__followDriver?.host.deltasDelivered() ?? 0;
      });
      await streamRuns(page, 30);
      const delivered = await page.evaluate(() => {
        const host = window.__followDriver?.host;
        host?.stopReply();
        return host?.deltasDelivered() ?? 0;
      });
      await nextFrames(page, 45);
      const frames: ChatFollowFrame[] = await page.evaluate(() => {
        window.__followStop?.();
        return [...(window.__followFrames ?? [])];
      });
      if (variant === "P5d new-keys") {
        const lost = await page
          .getByTestId("chat-messages-scroll")
          .getAttribute("data-range-lost");
        expect(Number(lost)).toBeGreaterThan(0);
      }
      const reachIdx = frames.findIndex(
        (f) =>
          f.step === "reach" &&
          f.scrollTop > start.scrollTop &&
          f.distance <= 1,
      );
      const last = frames.at(-1);
      const text = `at rest: mode=${String(last?.mode)} pill=${String(last?.pill)} dist=${String(last?.distance)}\n${trace(frames)}`;
      expect(reachIdx, `wheel reached the bottom\n${text}`).toBeGreaterThan(-1);
      expect(
        delivered - reachedAt,
        `reply kept streaming after arrival\n${text}`,
      ).toBeGreaterThanOrEqual(30);
      // The mode can lag the physical arrival by a frame or two. Once the
      // reader attaches, every later frame must keep following.
      const settledIdx = frames.findIndex(
        (f, i) => i >= reachIdx && f.mode === "following-end",
      );
      expect(
        settledIdx,
        `window missed: never settled to following-end after the reach\n${text}`,
      ).toBeGreaterThan(-1);
      const regressed = frames
        .slice(settledIdx + 1)
        .filter((f) => f.mode !== "following-end");
      expect
        .soft(regressed.length, `stayed following once settled\n${text}`)
        .toBe(0);
      expect
        .soft(last?.mode, `following at rest\n${text}`)
        .toBe("following-end");
      expect.soft(last?.pill, `no pill at rest\n${text}`).toBe(false);
      expect
        .soft(last?.distance, `at the bottom at rest\n${text}`)
        .toBeLessThanOrEqual(1);
    });
  }
}
