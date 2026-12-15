import { expect, test, type Page } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import {
  open,
  pointAtTranscript,
  wheel,
} from "./support/chat-scroll-windowed-line";
import { fixture, nextFrames } from "./support/fixtures";

/**
 * Counts placeholder rows and top-edge loading waits across four phases of
 * scrolling back in the bots view, for three chat shapes under 300 ms range
 * latency.
 */

const RANGE_LATENCY_MS = 300;
const WHEEL_UP_PX = -700;
const WHEEL_DOWN_PX = 700;

interface ChatVariant {
  readonly name: string;
  readonly query: string;
}

const VARIANTS: readonly ChatVariant[] = [
  {
    name: "long",
    query: "&view=bots&dock=none&turns=600&tailBytes=65536",
  },
  {
    name: "medium",
    query: "&view=bots&dock=none&turns=160&tailBytes=65536",
  },
  {
    name: "short-with-big-turns",
    query: "&view=bots&dock=none&shape=longTail&turns=40&tailBytes=16384",
  },
];

interface SampleFrame {
  readonly t: number;
  readonly placeholders: number;
  readonly placeholderOrdinals: readonly number[];
  readonly edgeAboveLoadingInView: boolean;
  readonly scrollTop: number;
}

interface FrameSamplerHandle {
  readonly frames: SampleFrame[];
  readonly stop: () => void;
}

declare global {
  interface Window {
    __readyListFrames?: FrameSamplerHandle;
  }
}

/** Installs the per-frame sampler in the page (used both via `addInitScript`
 *  before navigation and directly before each later phase). */
function installSamplerInPage(): void {
  window.__readyListFrames?.stop();
  const frames: SampleFrame[] = [];
  let running = true;
  const start = performance.now();
  const sample = (): void => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    const placeholderNodes =
      node === null
        ? []
        : Array.from(
            node.querySelectorAll<HTMLElement>(
              '[data-testid="chat-transcript-placeholder-row"]',
            ),
          );
    const placeholderOrdinals: number[] = [];
    for (const element of placeholderNodes) {
      const ordinal = Number(element.dataset.ordinal);
      if (Number.isFinite(ordinal)) placeholderOrdinals.push(ordinal);
    }
    let edgeAboveLoadingInView = false;
    if (node !== null) {
      const edge = node.querySelector<HTMLElement>(
        '[data-testid="chat-transcript-edge-above"][data-state="loading"]',
      );
      if (edge !== null) {
        const view = node.getBoundingClientRect();
        const box = edge.getBoundingClientRect();
        edgeAboveLoadingInView = box.bottom > view.top && box.top < view.bottom;
      }
    }
    frames.push({
      t: performance.now() - start,
      placeholders: placeholderNodes.length,
      placeholderOrdinals,
      edgeAboveLoadingInView,
      scrollTop: node === null ? 0 : node.scrollTop,
    });
    if (running) requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  window.__readyListFrames = {
    frames,
    stop: () => {
      running = false;
    },
  };
}

async function startSampling(page: Page): Promise<void> {
  await page.evaluate(installSamplerInPage);
}

async function stopSampling(page: Page): Promise<readonly SampleFrame[]> {
  return page.evaluate(() => {
    const handle = window.__readyListFrames;
    if (handle === undefined) return [];
    handle.stop();
    window.__readyListFrames = undefined;
    return handle.frames;
  });
}

async function repeatWheel(
  page: Page,
  deltaY: number,
  count: number,
): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await wheel(page, [deltaY], 1);
  }
}

interface EdgeLoadingSpell {
  readonly durationMs: number;
  readonly scrollDeltaPx: number;
}

function measureEdgeSpells(
  frames: readonly SampleFrame[],
): readonly EdgeLoadingSpell[] {
  const spells: EdgeLoadingSpell[] = [];
  let index = 0;
  while (index < frames.length) {
    if (!frames[index].edgeAboveLoadingInView) {
      index += 1;
      continue;
    }
    const startIdx = index;
    let minScroll = frames[index].scrollTop;
    let maxScroll = frames[index].scrollTop;
    while (index < frames.length && frames[index].edgeAboveLoadingInView) {
      const top = frames[index].scrollTop;
      if (top < minScroll) minScroll = top;
      if (top > maxScroll) maxScroll = top;
      index += 1;
    }
    const endIdx = index - 1;
    const endTime = index < frames.length ? frames[index].t : frames[endIdx].t;
    spells.push({
      durationMs: Math.max(0, endTime - frames[startIdx].t),
      scrollDeltaPx: maxScroll - minScroll,
    });
  }
  return spells;
}

function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * fraction) - 1),
  );
  return Math.round(sorted[rank]);
}

function reportPhase(phase: string, frames: readonly SampleFrame[]): void {
  const framesWithPlaceholders = frames.filter(
    (frame) => frame.placeholders > 0,
  );
  const distinctOrdinals = new Set<number>();
  for (const frame of framesWithPlaceholders) {
    for (const ordinal of frame.placeholderOrdinals) {
      distinctOrdinals.add(ordinal);
    }
  }
  const spells = measureEdgeSpells(frames);
  const durations = spells.map((spell) => spell.durationMs);
  const movements = spells.map((spell) => spell.scrollDeltaPx);

  test.info().annotations.push(
    {
      type: `${phase}: frames`,
      description: String(frames.length),
    },
    {
      type: `${phase}: placeholder rows seen`,
      description: `${String(distinctOrdinals.size)} distinct ordinals across ${String(framesWithPlaceholders.length)}/${String(frames.length)} frames`,
    },
    {
      type: `${phase}: edge-above loading in view (ms) n/median/p95/max`,
      description: `${String(spells.length)}/${String(percentile(durations, 0.5))}/${String(percentile(durations, 0.95))}/${String(percentile(durations, 1))}`,
    },
    {
      type: `${phase}: scroll movement during a spell (px) median/max`,
      description: `${String(percentile(movements, 0.5))}/${String(percentile(movements, 1))}`,
    },
  );

  expect
    .soft(
      framesWithPlaceholders.map((frame) => Math.round(frame.t)),
      `${phase}: frames with placeholder rows`,
    )
    .toEqual([]);
}

for (const { name, query } of VARIANTS) {
  test(`${name}: bots view never draws placeholder rows while opening, scrolling back, and after eviction`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.addInitScript(installSamplerInPage);
    await open(page, query);
    await page.evaluate(
      (ms) => window.__chatScrollProbe.setHydrationLatency(ms),
      RANGE_LATENCY_MS,
    );
    await nextFrames(page, 30);
    const openedView = await settle(page, 30);
    const openFrames = await stopSampling(page);
    reportPhase("open", openFrames);

    expect(openedView.mode, "mounted following the tail").toBe("following-end");
    await expect(
      page.locator('[data-testid="chat-transcript-edge-below"]'),
    ).toHaveCount(0);

    await pointAtTranscript(page);

    await startSampling(page);
    await repeatWheel(page, WHEEL_UP_PX, 5);
    await settle(page, 30);
    reportPhase("scroll-5", await stopSampling(page));

    await startSampling(page);
    await repeatWheel(page, WHEEL_UP_PX, 30);
    await settle(page, 30);
    reportPhase("scroll-30", await stopSampling(page));

    await startSampling(page);
    await page.evaluate(() => window.__chatScrollProbe.evictCold());
    await repeatWheel(page, WHEEL_UP_PX, 10);
    await repeatWheel(page, WHEEL_DOWN_PX, 10);
    await settle(page, 30);
    reportPhase("evicted", await stopSampling(page));

    expect(pageErrors, "no uncaught page errors").toEqual([]);
  });
}

const COLD_OPEN_LATENCY_MS = 1_250;
const COLD_OPEN_QUERY =
  "&view=bots&dock=none&turns=600&tailBytes=65536&proofSession=1";

for (const width of [900, 390]) {
  test(`cold open at ${String(width)}px reaches message-0 when scrolling to the very top`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.setViewportSize({ width, height: 700 });
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed${COLD_OPEN_QUERY}`,
    );
    await page.waitForFunction(
      () =>
        "__chatScrollProbe" in window &&
        window.__chatScrollProbe.line() === "windowed",
      undefined,
      { polling: "raf" },
    );
    await page.evaluate(
      (ms) => window.__chatScrollProbe.setHydrationLatency(ms),
      COLD_OPEN_LATENCY_MS,
    );
    await nextFrames(page, 30);
    await settle(page, 12);

    await pointAtTranscript(page);
    await wheel(page, [WHEEL_UP_PX], 1);

    const firstMessage = page.locator('[data-row-key="message-0"]');
    const deadline = Date.now() + 75_000;
    while (Date.now() < deadline) {
      if ((await firstMessage.count()) > 0) break;
      await page.evaluate(() => {
        const node = document.querySelector<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        if (node !== null) node.scrollTop = 0;
      });
      await wheel(page, [WHEEL_UP_PX], 1);
      await expect(
        page.locator('[data-testid="chat-transcript-placeholder-row"]'),
      ).toHaveCount(0);
      await expect(
        page.locator(
          '[data-testid="chat-transcript-edge-above"][data-state="failed"]',
        ),
      ).toHaveCount(0);
      await page
        .waitForFunction(
          () => {
            if (document.querySelector('[data-row-key="message-0"]') !== null)
              return true;
            const node = document.querySelector<HTMLElement>(
              '[data-testid="chat-messages-scroll"]',
            );
            return node !== null && node.scrollTop > 0;
          },
          undefined,
          { timeout: 5_000, polling: "raf" },
        )
        .catch(() => undefined);
    }

    await page.evaluate(() => {
      const node = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      if (node !== null) node.scrollTop = 0;
    });
    await nextFrames(page, 10);

    await expect(firstMessage).toBeVisible();
    await expect(
      page.locator('[data-testid="chat-transcript-placeholder-row"]'),
    ).toHaveCount(0);
    expect(pageErrors, "no uncaught page errors").toEqual([]);
  });
}
