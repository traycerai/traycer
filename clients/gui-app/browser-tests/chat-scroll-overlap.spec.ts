import { expect, test, type Page } from "@playwright/test";
import {
  startOverlapWatch,
  stopOverlapWatch,
} from "./support/chat-scroll-overlap-oracle";
import { settle } from "./support/chat-scroll-oracle";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

/**
 * Overlapping rows and a collapsing content height in a long windowed chat.
 *
 * A placeholder row and the hydrated row that replaces it share a key and
 * differ in list item type. The list used to average the hydrated row's
 * height against the placeholder's measurement, in a type that had never
 * counted that key, so every hydration (and every evict-and-rehydrate cycle)
 * pulled that type's running average down by about a turn's height. Once it
 * reached zero the list placed rows it had not measured at negative sizes:
 * distant rows landed inside the viewport on top of each other, and the
 * content height fell below what was already measured.
 *
 * `?shape=longTail` is a 300-turn chat with a long tail of tall replies. Each
 * cell is a path the reader takes through it; the watch samples every frame.
 */

const SCROLL = '[data-testid="chat-messages-scroll"]';
/** Frames the view must hold still, once, for a path to be at rest. */
const REST_FRAMES = 40;
/** Frames a pick holds still before the next: the longest cell makes 37 of them. */
const PICK_REST_FRAMES = 12;
/** Evict-and-rehydrate cycles of the longest cell. */
const EVICT_CYCLES = 12;

test.describe.configure({ mode: "default" });
test.setTimeout(240_000);

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&shape=longTail`,
  );
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.line() === "windowed",
    undefined,
    { polling: "raf", timeout: 60_000 },
  );
  await nextFrames(page, 30);
  await settle(page, 12);
}

async function pointAtTranscript(page: Page): Promise<void> {
  const box = await page.locator(SCROLL).boundingBox();
  if (box === null) throw new Error("no scroll node");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

async function wheelSteps(
  page: Page,
  deltaY: number,
  steps: number,
  framesPerStep: number,
): Promise<void> {
  await pointAtTranscript(page);
  for (let step = 0; step < steps; step += 1) {
    await page.mouse.wheel(0, deltaY);
    await nextFrames(page, framesPerStep);
  }
}

/** A hard flick from the tail to the top of the chat. */
async function flickToTop(page: Page): Promise<void> {
  await wheelSteps(page, -5000, 60, 1);
  await settle(page, REST_FRAMES);
}

/** The trackpad reading on from where the view rests. */
async function readDown(page: Page): Promise<void> {
  await wheelSteps(page, 40, 30, 1);
  await settle(page, REST_FRAMES);
}

async function scrollTopOf(page: Page): Promise<number> {
  return page.evaluate(
    () => window.__chatScrollProbe.geometry()?.scrollTop ?? 0,
  );
}

/** The tab unmounts in one commit and mounts again in a later one, and the
 *  list starts over on the new scroll node: resolves once that node is up. */
async function remountLater(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (node === null) throw new Error("no scroll node");
    node.setAttribute("data-before-remount", "");
    const probe = window.__chatScrollProbe;
    const remountLater: unknown = Reflect.get(probe, "remountLater");
    if (typeof remountLater !== "function") {
      throw new Error("no remountLater on the probe");
    }
    Reflect.apply(remountLater, probe, [true]);
  }, SCROLL);
  await page.waitForSelector(`${SCROLL}:not([data-before-remount])`);
  await nextFrames(page, 30);
}

/** Picks a turn and waits for the view to leave where it was and come to rest. */
async function pickAndRest(page: Page, turn: number): Promise<void> {
  const before = await scrollTopOf(page);
  await page.evaluate((index) => {
    window.__chatScrollProbe.pick(index);
  }, turn);
  await expect
    .poll(() => scrollTopOf(page), {
      message: `the pick of turn ${String(turn)} moves the view`,
    })
    .not.toBe(before);
  await settle(page, PICK_REST_FRAMES);
}

/** Runs `body` under the per-frame watch and asserts what a reader would see
 *  break, each claim on its own so one run reports all that fail. */
async function expectNoBrokenFrames(
  page: Page,
  body: () => Promise<void>,
): Promise<void> {
  await startOverlapWatch(page);
  let report;
  try {
    await body();
  } finally {
    report = await stopOverlapWatch(page);
  }
  expect(report.frames, "the watch sampled the list").toBeGreaterThan(0);
  expect
    .soft(
      report.negativeAverageFrames,
      `frames with a running size average at or below zero; first: ${String(report.firstNegativeAverage)}`,
    )
    .toBe(0);
  expect
    .soft(
      report.overlapFrames,
      `frames with rows overlapping or out of order in the viewport; first: ${String(report.firstOverlap)}`,
    )
    .toBe(0);
  expect
    .soft(
      report.shortContentFrames,
      `frames with the content height below the rows already measured; first: ${String(report.firstShortContent)}`,
    )
    .toBe(0);
}

async function checkStackedRows(
  page: Page,
  duration: "one round" | "one frame",
): Promise<void> {
  await open(page);
  await pickAndRest(page, 28);
  await startOverlapWatch(page);
  await startPaintedRowWatch(page);
  const stacked = await page.evaluate(
    async ({ selector, duration: hold }) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      if (scroller === null) throw new Error("no scroll node");
      const viewport = scroller.getBoundingClientRect();
      const rows = Array.from(
        scroller.querySelectorAll<HTMLElement>("[data-row-key]"),
        (row) => row.closest<HTMLElement>('[style*="position: absolute"]'),
      );
      const [first, second] = [...new Set(rows)].filter((row) => {
        if (row === null) return false;
        const rect = row.getBoundingClientRect();
        return (
          rect.height > 1 &&
          rect.top >= viewport.top &&
          rect.top < viewport.bottom
        );
      });
      if (!first || !second)
        throw new Error("need two visible list containers");

      // Stack the rows without resizing them. Leave them together through
      // one observer round, then separate them either before or after paint.
      return new Promise<boolean>((resolve) => {
        const top = second.style.top;
        let round = 0;
        const stop = window.__inEveryFrame(() => {
          round += 1;
          if (round === 1) {
            second.style.top = first.style.top;
            return;
          }
          stop();
          const overlap = second.offsetTop === first.offsetTop;
          const restore = (): void => {
            second.style.top = top;
            resolve(overlap);
          };
          if (hold === "one round") restore();
          else requestAnimationFrame(restore);
        });
      });
    },
    { selector: SCROLL, duration },
  );
  await nextFrames(page, 2);
  const report = await stopOverlapWatch(page);
  const painted = await stopPaintedRowWatch(page);
  expect(stacked, "the two visible containers shared a slot").toBe(true);
  expect(report.frames).toBeGreaterThan(0);
  const expected = duration === "one frame" ? 1 : 0;
  expect
    .soft(report.overlapFrames, report.firstOverlap ?? "list overlap count")
    .toBe(expected);
  expect.soft(painted).toHaveLength(expected);
  if (expected === 1) expect(report.firstOverlap).toContain("overlap");
}

test("both watches ignore rows separated before paint", async ({ page }) => {
  await checkStackedRows(page, "one round");
});

test("both watches detect two rows stacked for a single painted frame", async ({
  page,
}) => {
  await checkStackedRows(page, "one frame");
});

test("a flick from the tail to the top keeps every row apart", async ({
  page,
}) => {
  await open(page);
  await expectNoBrokenFrames(page, async () => {
    await flickToTop(page);
    await readDown(page);
  });
});

test("a remount at the top keeps every row apart", async ({ page }) => {
  await open(page);
  await expectNoBrokenFrames(page, async () => {
    await flickToTop(page);
    await remountLater(page);
    await settle(page, REST_FRAMES);
    await readDown(page);
  });
});

test("picking the same turns across evict-and-rehydrate cycles keeps every row apart", async ({
  page,
}) => {
  await open(page);
  await expectNoBrokenFrames(page, async () => {
    for (let cycle = 0; cycle < EVICT_CYCLES; cycle += 1) {
      for (const turn of [40, 120, 200]) {
        await pickAndRest(page, turn);
      }
      await page.evaluate(() => {
        window.__chatScrollProbe.evictCold();
      });
      await nextFrames(page, 6);
    }
    await pickAndRest(page, 0);
    await readDown(page);
  });
});

declare global {
  interface Window {
    __stopPaintedRowOverlap: (() => string[]) | undefined;
  }
}

async function startPaintedRowWatch(page: Page): Promise<void> {
  await installFrameReader(page);
  await page.evaluate((selector) => {
    const containerOf = (
      scroller: HTMLElement,
      rowNode: HTMLElement,
    ): HTMLElement | null => {
      let node: HTMLElement | null = rowNode;
      while (node !== null && node !== scroller) {
        if (node.style.position === "absolute" && node.style.top !== "") {
          return node;
        }
        node = node.parentElement;
      }
      return null;
    };
    const paintedOverlaps: string[] = [];
    const stop = window.__inEveryFrame((frame, finalLayout) => {
      if (!finalLayout) return;
      const scroller = document.querySelector<HTMLElement>(selector);
      if (scroller === null || scroller.clientHeight === 0) return;
      const scrollerTop = scroller.getBoundingClientRect().top;
      const seenContainers = new Set<HTMLElement>();
      const visible: Array<{
        readonly key: string;
        readonly top: number;
        readonly height: number;
      }> = [];
      for (const rowNode of scroller.querySelectorAll<HTMLElement>(
        "[data-row-key], [data-testid='chat-transcript-placeholder-row']",
      )) {
        const container = containerOf(scroller, rowNode);
        if (
          container === null ||
          seenContainers.has(container) ||
          container.offsetHeight <= 0 ||
          container.offsetTop <= -1e6
        ) {
          continue;
        }
        seenContainers.add(container);
        const rect = container.getBoundingClientRect();
        const viewportTop = rect.top - scrollerTop;
        if (
          viewportTop < scroller.clientHeight &&
          viewportTop + container.offsetHeight > 0
        ) {
          visible.push({
            key:
              rowNode.getAttribute("data-row-key") ??
              `placeholder:${String(rowNode.getAttribute("data-ordinal"))}`,
            top: container.offsetTop,
            height: container.offsetHeight,
          });
        }
      }
      for (let i = 0; i < visible.length; i += 1) {
        for (let j = i + 1; j < visible.length; j += 1) {
          const a = visible[i];
          const b = visible[j];
          const overlap =
            Math.min(a.top + a.height, b.top + b.height) -
            Math.max(a.top, b.top);
          if (overlap > 1) {
            paintedOverlaps.push(
              `frame ${String(frame)} overlap ${overlap.toFixed(0)}px ${a.key}[top=${String(a.top)} h=${String(a.height)}] and ${b.key}[top=${String(b.top)} h=${String(b.height)}] scrollTop=${scroller.scrollTop.toFixed(0)}`,
            );
            return;
          }
        }
      }
    });
    window.__stopPaintedRowOverlap = () => {
      stop();
      return paintedOverlaps;
    };
  }, SCROLL);
}

async function stopPaintedRowWatch(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const stop = window.__stopPaintedRowOverlap;
    if (stop === undefined) {
      throw new Error("painted overlap watcher was not installed");
    }
    return stop();
  });
}

test("growing a row above the view during an upward wheel scroll parks stale spare containers", async ({
  page,
}) => {
  await open(page);
  // Visit turn 39 first so its rows stay mounted in the spare container pool
  // when the reader jumps up to turn 28 and reads partway down that turn.
  await pickAndRest(page, 39);
  await pickAndRest(page, 28);
  await pointAtTranscript(page);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: 360 }], 1);
  await settle(page, PICK_REST_FRAMES);

  const spareTopAtRest = await page.evaluate((selector) => {
    const scroller = document.querySelector<HTMLElement>(selector);
    if (scroller === null) return -1;
    let furthest = -1;
    for (const rowNode of scroller.querySelectorAll<HTMLElement>(
      "[data-row-key], [data-testid='chat-transcript-placeholder-row']",
    )) {
      let node: HTMLElement | null = rowNode;
      while (node !== null && node !== scroller) {
        if (node.style.position === "absolute" && node.style.top !== "") {
          if (node.offsetHeight > 0 && node.offsetTop > furthest) {
            furthest = node.offsetTop;
          }
          break;
        }
        node = node.parentElement;
      }
    }
    return furthest;
  }, SCROLL);
  const scrollTopAtRest = await scrollTopOf(page);
  expect(
    spareTopAtRest - scrollTopAtRest,
    "a spare container from turn 39 remains mounted below the view",
  ).toBeGreaterThan(4000);

  await startPaintedRowWatch(page);
  await expectNoBrokenFrames(page, async () => {
    await pointAtTranscript(page);
    await wheelsDelivered(
      page,
      [
        { deltaX: 0, deltaY: -60 },
        { deltaX: 0, deltaY: -60 },
      ],
      1,
    );
    const grew = await page.evaluate(
      ({ selector, targetTop }) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller === null) return false;
        let aboveRow: HTMLElement | null = null;
        for (const rowNode of scroller.querySelectorAll<HTMLElement>(
          "[data-row-key], [data-testid='chat-transcript-placeholder-row']",
        )) {
          let container: HTMLElement | null = rowNode;
          while (container !== null && container !== scroller) {
            if (
              container.style.position === "absolute" &&
              container.style.top !== ""
            ) {
              break;
            }
            container = container.parentElement;
          }
          if (
            container === null ||
            container === scroller ||
            container.offsetHeight <= 0 ||
            container.offsetTop <= -1e6
          ) {
            continue;
          }
          if (
            container.offsetTop + container.offsetHeight <=
            scroller.scrollTop
          ) {
            aboveRow = rowNode;
            break;
          }
        }
        const delta = Math.round(targetTop - scroller.scrollTop - 200);
        if (aboveRow === null || delta <= 1000) return false;
        aboveRow.style.height = `${String(aboveRow.offsetHeight + delta)}px`;
        return true;
      },
      { selector: SCROLL, targetTop: spareTopAtRest },
    );
    expect(grew, "a mounted row above the viewport grew").toBe(true);
    await settle(page, REST_FRAMES);
  });

  expect(await stopPaintedRowWatch(page)).toEqual([]);
});
