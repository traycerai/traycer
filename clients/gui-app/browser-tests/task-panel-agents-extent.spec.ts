import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

interface MeasurementBatch {
  readonly revision: number;
  readonly pane: "virtual" | "reference";
  readonly labels: number;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly durationMs: number;
  readonly frame: number;
}

interface ExtentFrame {
  readonly revision: number;
  readonly at: number;
  readonly virtualWidth: number;
  readonly referenceWidth: number;
}

interface FirstCloudFrame {
  readonly at: number;
  readonly paneWidth: number;
  readonly virtualWidth: number;
  readonly referenceWidth: number;
}

interface LongTaskDiagnostic {
  readonly startTime: number;
  readonly duration: number;
  readonly name: string;
}

interface LongTaskTrace {
  readonly available: boolean;
  readonly observer: PerformanceObserver | null;
  readonly entries: LongTaskDiagnostic[];
}

interface PendingScrollWitness {
  readonly measuredLabelsDuringPendingWindow: number;
  readonly scrollTopBeforeRevision: number;
  readonly targetIndexBeforeRevision: number;
  readonly labelsMeasuredAtScrollIn: number;
  readonly directionalScrollSteps: number;
  readonly scrollTopAfterPendingScrollIn: number | null;
  readonly widthDuringPendingScrollIn: number;
  readonly targetIntersectsAfterPendingScrollIn: boolean;
  readonly scrollTopImmediatelyAfterScrollOut: number;
  readonly scrollTopAfterScrollOut: number | null;
}

interface ExtentProbe {
  readonly ready: boolean;
  readonly cloudAgentCount: number;
  readonly firstFrameAt: () => number | null;
  readonly firstCloudFrame: (
    pane: "virtual" | "reference",
  ) => FirstCloudFrame | null;
  readonly distinctCloudLabelCount: () => number;
  readonly cloudTimeLabels: () => ReadonlyArray<string>;
  readonly measurementBatches: () => ReadonlyArray<MeasurementBatch>;
  readonly setAfterMeasurementBatch: (
    observer: ((batch: MeasurementBatch) => void) | null,
  ) => void;
  readonly framesForRevision: (revision: number) => ReadonlyArray<ExtentFrame>;
  readonly revisionStartedAt: (revision: number) => number | null;
  readonly revisionCommit: (revision: number) => {
    readonly at: number;
    readonly frame: number;
  } | null;
  readonly currentWidths: () => readonly [number, number];
  readonly currentUiFont: () => string;
  readonly fontChange: (family: string, size: number) => number;
  readonly useCloudLabels: (count: number, firstDaysAgo: number) => number;
  readonly scrollVirtualTo: (top: number, left: number) => void;
  readonly setPanelWidth: (width: number) => void;
  readonly setVirtualHidden: (hidden: boolean) => void;
}

declare global {
  interface Window {
    __taskPanelAgentsExtent?: ExtentProbe;
    __taskPanelLongTaskTrace?: LongTaskTrace;
    __taskPanelDiagnosticWindowErrors?: ReadonlyArray<{
      readonly at: number;
      readonly message: string;
    }>;
    __taskPanelPendingScrollWitness?: PendingScrollWitness | null;
    __taskPanelPendingScrollFailure?: string;
  }
}

test.use({ viewport: { width: 800, height: 800 }, deviceScaleFactor: 1 });
// The oracle mounts 3,594 reference rows, so its timing cases must not compete
// with another copy of the same fixture in a separate Playwright worker.
test.describe.configure({ mode: "default" });

interface ExtentSnapshot {
  readonly cloudAgentCount: number;
  readonly firstFrameAt: number | null;
  readonly firstCloudFrames: Readonly<
    Record<"virtual" | "reference", FirstCloudFrame | null>
  >;
  readonly distinctCloudLabelCount: number;
  readonly measurementBatches: ReadonlyArray<MeasurementBatch>;
  readonly frames: ReadonlyArray<ExtentFrame>;
  readonly revisionStartedAt: number | null;
  readonly widths: readonly [number, number];
  readonly uiFont: string;
}

function extentSnapshot(
  page: Page,
  revision: number | null,
): Promise<ExtentSnapshot> {
  return page.evaluate((selected) => {
    const probe = window.__taskPanelAgentsExtent;
    if (probe === undefined) throw new Error("Agents extent probe is missing");
    return {
      cloudAgentCount: probe.cloudAgentCount,
      firstFrameAt: probe.firstFrameAt(),
      firstCloudFrames: {
        virtual: probe.firstCloudFrame("virtual"),
        reference: probe.firstCloudFrame("reference"),
      },
      distinctCloudLabelCount: probe.distinctCloudLabelCount(),
      measurementBatches: probe.measurementBatches(),
      frames: selected === null ? [] : probe.framesForRevision(selected),
      revisionStartedAt:
        selected === null ? null : probe.revisionStartedAt(selected),
      widths: probe.currentWidths(),
      uiFont: probe.currentUiFont(),
    };
  }, revision);
}

async function waitForMatchingWidths(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const virtual = document.querySelector<HTMLElement>(
      '[data-extent-pane="virtual"]',
    );
    const reference = document.querySelector<HTMLElement>(
      '[data-extent-pane="reference"]',
    );
    return (
      virtual !== null &&
      reference !== null &&
      virtual.scrollWidth === reference.scrollWidth
    );
  });
}

async function observeLongTasks(page: Page): Promise<void> {
  const available = await page.evaluate(() => {
    if (!PerformanceObserver.supportedEntryTypes.includes("longtask"))
      return false;
    const entries: LongTaskDiagnostic[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        entries.push({
          startTime: entry.startTime,
          duration: entry.duration,
          name: entry.name,
        });
    });
    observer.observe({ type: "longtask", buffered: true });
    window.__taskPanelLongTaskTrace = { available: true, observer, entries };
    return true;
  });
  expect(available).toBe(true);
}

async function waitForRevisionMeasurements(
  page: Page,
  revision: number,
  expectedLabels: number,
): Promise<void> {
  await expect
    .poll(async () => {
      const probe = await extentSnapshot(page, null);
      return ["virtual", "reference"].map((pane) =>
        probe.measurementBatches
          .filter((batch) => batch.revision === revision && batch.pane === pane)
          .reduce((sum, batch) => sum + batch.labels, 0),
      );
    })
    .toEqual([expectedLabels, expectedLabels]);
}

function expectBatchSchedule(
  batches: readonly MeasurementBatch[],
  labels: number,
): void {
  const expected = Array.from({ length: Math.ceil(labels / 512) }, (_, index) =>
    Math.min(512, labels - index * 512),
  );
  expect(batches.map((batch) => batch.labels)).toEqual(expected);
  for (let index = 1; index < batches.length; index += 1) {
    expect(batches[index].frame).toBeGreaterThan(batches[index - 1].frame);
  }
}

async function requireOffscreenOracle(page: Page): Promise<number> {
  const result = await page.evaluate(() => {
    const reference = document.querySelector<HTMLElement>(
      '[data-extent-pane="reference"]',
    );
    const virtual = document.querySelector<HTMLElement>(
      '[data-extent-pane="virtual"]',
    );
    const target = "task-panel-extent-agent-0420";
    const row = reference?.querySelector<HTMLElement>(
      `[data-chat-id="${target}"]`,
    );
    const shell = row?.closest<HTMLElement>("[data-index]");
    const virtualRow = virtual?.querySelector<HTMLElement>(
      `[data-chat-id="${target}"]`,
    );
    if (
      reference === null ||
      virtual === null ||
      shell === null ||
      shell === undefined ||
      virtualRow === null ||
      virtualRow === undefined
    )
      throw new Error("the offscreen width witness is missing");
    const parent = shell.parentNode;
    if (parent === null) throw new Error("the reference witness is detached");
    const next = shell.nextSibling;
    const width = reference.scrollWidth;
    shell.remove();
    const withoutWitness = reference.scrollWidth;
    parent.insertBefore(shell, next);
    const port = virtual.getBoundingClientRect();
    const box = virtualRow.getBoundingClientRect();
    return {
      width,
      withoutWitness,
      clientWidth: virtual.clientWidth,
      witnessIndex: Number(shell.dataset.index),
      referenceRows: reference.querySelectorAll(
        '[data-testid="task-panel-cloud-agent-row"]',
      ).length,
      witnessOffscreen: box.bottom <= port.top || box.top >= port.bottom,
    };
  });
  expect(result.referenceRows).toBe(3_594);
  expect(result.witnessIndex).toBeGreaterThan(100);
  expect(result.width).toBeGreaterThan(result.clientWidth);
  expect(result.witnessOffscreen).toBe(true);
  expect(result.withoutWitness).toBeLessThan(result.width);
  return result.width;
}

async function requireVirtualWitness(
  page: Page,
  oracleWidth: number,
): Promise<void> {
  const state = await page.evaluate(() => {
    const port = document.querySelector<HTMLElement>(
      '[data-extent-pane="virtual"]',
    );
    const witness = port?.querySelector<HTMLElement>(
      '[data-chat-id="task-panel-extent-agent-0420"]',
    );
    if (port === null || witness === null || witness === undefined)
      throw new Error("the virtual width witness is missing");
    const portBox = port.getBoundingClientRect();
    const rowBox = witness.getBoundingClientRect();
    return {
      clientWidth: port.clientWidth,
      offscreen: rowBox.bottom <= portBox.top || rowBox.top >= portBox.bottom,
    };
  });
  expect(oracleWidth).toBeGreaterThan(state.clientWidth);
  expect(state.offscreen).toBe(true);
}

async function assertNoWidthLoss(page: Page, revision: number): Promise<void> {
  await expect
    .poll(async () => {
      return (await extentSnapshot(page, revision)).frames.length;
    })
    .toBeGreaterThan(0);
  const frames = (await extentSnapshot(page, revision)).frames;
  for (const frame of frames) {
    expect(
      frame.virtualWidth,
      `virtual scrollWidth at ${String(frame.at)}ms, revision ${String(revision)}`,
    ).toBeGreaterThanOrEqual(frame.referenceWidth);
  }
}

async function scrollRowByDirection(page: Page, chatId: string): Promise<void> {
  await page.evaluate(async (selectedChatId) => {
    const reference = document.querySelector<HTMLElement>(
      '[data-extent-pane="reference"]',
    );
    const virtual = document.querySelector<HTMLElement>(
      '[data-extent-pane="virtual"]',
    );
    if (reference === null || virtual === null)
      throw new Error("Agents extent panes are missing");
    const referenceRow = reference.querySelector<HTMLElement>(
      `[data-chat-id="${CSS.escape(selectedChatId)}"]`,
    );
    const targetShell = referenceRow?.closest<HTMLElement>("[data-index]");
    const targetIndex = Number(targetShell?.dataset.index);
    if (
      referenceRow === null ||
      targetShell === null ||
      !Number.isFinite(targetIndex)
    )
      throw new Error(`Reference row ${selectedChatId} has no virtual index`);

    const observations: Array<{
      readonly scrollTop: number;
      readonly scrollHeight: number;
      readonly minimumIndex: number;
      readonly maximumIndex: number;
      readonly targetMounted: boolean;
      readonly targetIntersects: boolean;
    }> = [];
    const writes: Array<{
      readonly from: number;
      readonly requested: number;
      readonly observed: number;
      readonly direction: -1 | 1;
    }> = [];
    const settleViewport = async () => {
      let previous = "";
      let stableFrames = 0;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const viewport = virtual.getBoundingClientRect();
        const viewportTop = viewport.top + virtual.clientTop;
        const viewportBottom = viewportTop + virtual.clientHeight;
        const visibleIndexes = Array.from(
          virtual.querySelectorAll<HTMLElement>("[data-index]"),
        )
          .filter((shell) => {
            const bounds = shell.getBoundingClientRect();
            return bounds.bottom > viewportTop && bounds.top < viewportBottom;
          })
          .map((shell) => Number(shell.dataset.index))
          .filter(Number.isFinite);
        if (visibleIndexes.length === 0)
          throw new Error(
            "No indexed Agents rows intersect the virtual viewport",
          );
        const target = virtual.querySelector<HTMLElement>(
          `[data-chat-id="${CSS.escape(selectedChatId)}"]`,
        );
        const targetBounds = target?.getBoundingClientRect();
        const state = {
          scrollTop: virtual.scrollTop,
          scrollHeight: virtual.scrollHeight,
          clientHeight: virtual.clientHeight,
          minimumIndex: Math.min(...visibleIndexes),
          maximumIndex: Math.max(...visibleIndexes),
          targetMounted: target !== null,
          targetIntersects:
            targetBounds !== undefined &&
            targetBounds.bottom > viewportTop &&
            targetBounds.top < viewportBottom,
        };
        const signature = JSON.stringify(state);
        if (signature === previous) stableFrames += 1;
        else stableFrames = 0;
        if (stableFrames >= 2) {
          observations.push({
            scrollTop: state.scrollTop,
            scrollHeight: state.scrollHeight,
            minimumIndex: state.minimumIndex,
            maximumIndex: state.maximumIndex,
            targetMounted: state.targetMounted,
            targetIntersects: state.targetIntersects,
          });
          if (observations.length > 256) observations.shift();
          return state;
        }
        previous = signature;
      }
      throw new Error(
        `Virtual viewport did not settle while seeking ${selectedChatId}: ` +
          JSON.stringify(observations.slice(-12)),
      );
    };

    for (let attempt = 0; attempt < 128; attempt += 1) {
      const state = await settleViewport();
      if (state.targetIntersects) return;
      const viewport = virtual.getBoundingClientRect();
      const viewportTop = viewport.top + virtual.clientTop;
      const target = virtual.querySelector<HTMLElement>(
        `[data-chat-id="${CSS.escape(selectedChatId)}"]`,
      );
      if (target !== null) {
        const bounds = target.getBoundingClientRect();
        const from = virtual.scrollTop;
        const requested = from + bounds.top - viewportTop;
        virtual.scrollTop = requested;
        writes.push({
          from,
          requested,
          observed: virtual.scrollTop,
          direction: requested < from ? -1 : 1,
        });
        continue;
      }
      const direction: -1 | 1 = targetIndex < state.minimumIndex ? -1 : 1;
      const distance = virtual.clientHeight * 2;
      const from = virtual.scrollTop;
      const requested = Math.max(
        0,
        Math.min(
          virtual.scrollHeight - virtual.clientHeight,
          from + direction * distance,
        ),
      );
      virtual.scrollTop = requested;
      writes.push({ from, requested, observed: virtual.scrollTop, direction });
    }
    const finalState = await settleViewport();
    throw new Error(
      `Could not bring ${selectedChatId} (data-index ${String(targetIndex)}) into view: ` +
        JSON.stringify({ finalState, writes, observations }),
    );
  }, chatId);
}

async function scrollRowOutOfVirtualRange(
  page: Page,
  chatId: string,
): Promise<void> {
  await page.evaluate(async (selectedChatId) => {
    const virtual = document.querySelector<HTMLElement>(
      '[data-extent-pane="virtual"]',
    );
    const reference = document.querySelector<HTMLElement>(
      '[data-extent-pane="reference"]',
    );
    const referenceRow = reference?.querySelector<HTMLElement>(
      `[data-chat-id="${CSS.escape(selectedChatId)}"]`,
    );
    const referenceShell = referenceRow?.closest<HTMLElement>("[data-index]");
    const targetIndex = Number(referenceShell?.dataset.index);
    if (virtual === null || reference === null || !Number.isFinite(targetIndex))
      throw new Error(
        `Pending-scroll row ${selectedChatId} has no index or scrollport`,
      );

    const steps: Array<{
      readonly from: number;
      readonly requested: number;
      readonly observed: number;
      readonly minimumIndex: number;
      readonly maximumIndex: number;
      readonly scrollHeight: number;
      readonly targetMounted: boolean;
    }> = [];
    for (let step = 0; step < 16; step += 1) {
      let previous = "";
      let stableFrames = 0;
      let settled = false;
      let state = {
        scrollTop: virtual.scrollTop,
        scrollHeight: virtual.scrollHeight,
        clientHeight: virtual.clientHeight,
        minimumIndex: 0,
        maximumIndex: 0,
        targetMounted: true,
      };
      for (let frame = 0; frame < 120; frame += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const viewport = virtual.getBoundingClientRect();
        const viewportTop = viewport.top + virtual.clientTop;
        const viewportBottom = viewportTop + virtual.clientHeight;
        const visibleIndexes = Array.from(
          virtual.querySelectorAll<HTMLElement>("[data-index]"),
        )
          .filter((shell) => {
            const bounds = shell.getBoundingClientRect();
            return bounds.bottom > viewportTop && bounds.top < viewportBottom;
          })
          .map((shell) => Number(shell.dataset.index))
          .filter(Number.isFinite);
        if (visibleIndexes.length === 0)
          throw new Error(
            "No indexed Agents rows intersect while scrolling away",
          );
        state = {
          scrollTop: virtual.scrollTop,
          scrollHeight: virtual.scrollHeight,
          clientHeight: virtual.clientHeight,
          minimumIndex: Math.min(...visibleIndexes),
          maximumIndex: Math.max(...visibleIndexes),
          targetMounted:
            virtual.querySelector(
              `[data-chat-id="${CSS.escape(selectedChatId)}"]`,
            ) !== null,
        };
        const signature = JSON.stringify(state);
        if (signature === previous) stableFrames += 1;
        else stableFrames = 0;
        if (stableFrames >= 2) {
          settled = true;
          break;
        }
        previous = signature;
      }
      if (!settled)
        throw new Error(
          `Virtual viewport did not settle while unmounting ${selectedChatId}: ` +
            JSON.stringify({ state, steps: steps.slice(-8) }),
        );
      if (!state.targetMounted) return;
      const direction =
        targetIndex < (state.minimumIndex + state.maximumIndex) / 2 ? 1 : -1;
      const from = virtual.scrollTop;
      const requested = Math.max(
        0,
        Math.min(
          virtual.scrollHeight - virtual.clientHeight,
          from + direction * virtual.clientHeight * 0.75,
        ),
      );
      virtual.scrollTop = requested;
      steps.push({
        from,
        requested,
        observed: virtual.scrollTop,
        minimumIndex: state.minimumIndex,
        maximumIndex: state.maximumIndex,
        scrollHeight: state.scrollHeight,
        targetMounted: state.targetMounted,
      });
    }
    throw new Error(
      `Could not unmount ${selectedChatId} (data-index ${String(targetIndex)}): ` +
        JSON.stringify({ finalScrollTop: virtual.scrollTop, steps }),
    );
  }, chatId);
}

async function scrollToBottom(
  page: Page,
  lastCloudAgentId: string,
): Promise<void> {
  await page.evaluate(async (chatId) => {
    const virtual = document.querySelector<HTMLElement>(
      '[data-extent-pane="virtual"]',
    );
    if (virtual === null)
      throw new Error("Virtual Agents scrollport is missing");
    const observations: Array<{
      readonly scrollTop: number;
      readonly maxScrollTop: number;
      readonly scrollHeight: number;
      readonly lastRowIntersects: boolean;
    }> = [];
    for (let attempt = 0; attempt < 24; attempt += 1) {
      virtual.scrollTop = virtual.scrollHeight;
      let previous = "";
      let stableFrames = 0;
      let state = {
        scrollTop: virtual.scrollTop,
        maxScrollTop: Math.max(0, virtual.scrollHeight - virtual.clientHeight),
        scrollHeight: virtual.scrollHeight,
        lastRowIntersects: false,
      };
      for (let frame = 0; frame < 120; frame += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const viewport = virtual.getBoundingClientRect();
        const viewportTop = viewport.top + virtual.clientTop;
        const viewportBottom = viewportTop + virtual.clientHeight;
        const lastRow = virtual.querySelector<HTMLElement>(
          `[data-chat-id="${CSS.escape(chatId)}"]`,
        );
        const lastRowBounds = lastRow?.getBoundingClientRect();
        state = {
          scrollTop: virtual.scrollTop,
          maxScrollTop: Math.max(
            0,
            virtual.scrollHeight - virtual.clientHeight,
          ),
          scrollHeight: virtual.scrollHeight,
          lastRowIntersects:
            lastRowBounds !== undefined &&
            lastRowBounds.bottom > viewportTop &&
            lastRowBounds.top < viewportBottom,
        };
        observations.push(state);
        if (observations.length > 48) observations.shift();
        const signature = JSON.stringify(state);
        if (signature === previous) stableFrames += 1;
        else stableFrames = 0;
        if (stableFrames >= 2) break;
        previous = signature;
      }
      if (
        Math.abs(state.scrollTop - state.maxScrollTop) <= 1 &&
        state.lastRowIntersects
      )
        return;
    }
    throw new Error(
      `Could not settle at the end of the Agents list: ${JSON.stringify(observations.slice(-24))}`,
    );
  }, lastCloudAgentId);
}

async function waitForVirtualCoverage(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.locator('[data-extent-pane="virtual"]').evaluate((element) => {
        const port = element.getBoundingClientRect();
        const top = port.top + element.clientTop;
        const bottom = top + element.clientHeight;
        const visible = Array.from(
          element.querySelectorAll<HTMLElement>("[data-index]"),
        )
          .map((row) => row.getBoundingClientRect())
          .filter((row) => row.top < bottom && row.bottom > top);
        visible.sort((a, b) => a.top - b.top);
        let coveredThrough = top;
        for (const row of visible) {
          if (row.top > coveredThrough + 1) return false;
          coveredThrough = Math.max(coveredThrough, row.bottom);
          if (coveredThrough >= bottom - 1) return true;
        }
        return false;
      }),
    )
    .toBe(true);
}

async function measureFullListLabels(page: Page) {
  const labelBenchmarks: Array<{
    readonly requestedLabels: number;
    readonly distinctLabels: number;
    readonly revision: number;
    readonly virtualPasses: ReadonlyArray<MeasurementBatch>;
    readonly referencePasses: ReadonlyArray<MeasurementBatch>;
    readonly longTasks: ReadonlyArray<LongTaskDiagnostic>;
    readonly totalLongTaskWorkMs: number;
    readonly probeWorkAttribution: string;
    readonly fullWidthMs: number;
    readonly firstFullWidthFrame: ExtentFrame;
    readonly sampledFrames: number;
  }> = [];
  for (const benchmark of [
    { labels: 512, firstDaysAgo: 15_000 },
    { labels: 2_048, firstDaysAgo: 500 },
    { labels: 2_560, firstDaysAgo: 18_000 },
    { labels: 3_594, firstDaysAgo: 8_000 },
  ]) {
    const benchmarkRevision = await page.evaluate((request) => {
      const current = window.__taskPanelAgentsExtent;
      if (current === undefined)
        throw new Error("Agents extent probe is missing");
      return current.useCloudLabels(request.labels, request.firstDaysAgo);
    }, benchmark);
    await waitForRevisionMeasurements(
      page,
      benchmarkRevision,
      benchmark.labels,
    );
    await waitForMatchingWidths(page);
    await assertNoWidthLoss(page, benchmarkRevision);
    const result = await page.evaluate((selected) => {
      const current = window.__taskPanelAgentsExtent;
      if (current === undefined)
        throw new Error("Agents extent probe is missing");
      const batches = current
        .measurementBatches()
        .filter((batch) => batch.revision === selected);
      const frames = current.framesForRevision(selected);
      const startedAt = current.revisionStartedAt(selected);
      const lastBatchFinishedAt = Math.max(
        ...batches.map((batch) => batch.finishedAt),
      );
      const firstFullWidthFrame = frames.find(
        (frame) =>
          frame.at >= lastBatchFinishedAt &&
          frame.virtualWidth === frame.referenceWidth,
      );
      if (startedAt === null || firstFullWidthFrame === undefined)
        throw new Error("the measured extent did not reach full-list width");
      const trace = window.__taskPanelLongTaskTrace;
      trace?.entries.push(
        ...(trace.observer?.takeRecords().map((entry) => ({
          startTime: entry.startTime,
          duration: entry.duration,
          name: entry.name,
        })) ?? []),
      );
      const longTasks = (trace?.entries ?? []).filter(
        (entry) =>
          entry.startTime < firstFullWidthFrame.at &&
          entry.startTime + entry.duration > startedAt,
      );
      const totalLongTaskWorkMs = longTasks.reduce(
        (sum, entry) =>
          sum +
          Math.max(
            0,
            Math.min(entry.startTime + entry.duration, firstFullWidthFrame.at) -
              Math.max(entry.startTime, startedAt),
          ),
        0,
      );
      return {
        distinctLabels: current.distinctCloudLabelCount(),
        virtualPasses: batches.filter((batch) => batch.pane === "virtual"),
        referencePasses: batches.filter((batch) => batch.pane === "reference"),
        longTasks,
        totalLongTaskWorkMs,
        lastBatchFinishedAt,
        publicationLatencyMs: firstFullWidthFrame.at - lastBatchFinishedAt,
        fullWidthMs: firstFullWidthFrame.at - startedAt,
        firstFullWidthFrame,
        sampledFrames: frames.length,
      };
    }, benchmarkRevision);
    expect(result.distinctLabels).toBe(benchmark.labels);
    expectBatchSchedule(result.virtualPasses, benchmark.labels);
    expectBatchSchedule(result.referencePasses, benchmark.labels);
    labelBenchmarks.push({
      requestedLabels: benchmark.labels,
      revision: benchmarkRevision,
      probeWorkAttribution:
        "Span timing covers label append/read/removal only; bestKeys and React witness publication are not separately attributable. Reported Long Tasks cover the containing JS tasks.",
      ...result,
    });
  }
  console.warn(
    "Task panel label measurement benchmark",
    JSON.stringify(labelBenchmarks, null, 2),
  );

  return labelBenchmarks;
}

async function checkInitialCloudFrame(page: Page, probe: ExtentSnapshot) {
  const virtualRows = page.locator(
    '[data-extent-pane="virtual"] [data-testid="task-panel-cloud-agent-row"]',
  );
  const virtualMounted = await virtualRows.count();
  expect(virtualMounted).toBeLessThan(400);
  expect(virtualMounted).toBeGreaterThan(0);

  const initialWidths = probe.widths;
  expect(initialWidths[0]).toBe(initialWidths[1]);
  const initialLabels = await page.evaluate(
    () => window.__taskPanelAgentsExtent?.distinctCloudLabelCount() ?? 0,
  );
  expect(initialLabels).toBeGreaterThan(0);
  expect(initialLabels).toBeLessThan(256);
  const initialMeasurements = await page.evaluate(
    () => window.__taskPanelAgentsExtent?.measurementBatches() ?? [],
  );
  const firstFrameAt = await page.evaluate(
    () => window.__taskPanelAgentsExtent?.firstFrameAt() ?? null,
  );
  if (firstFrameAt === null)
    throw new Error("the fixture did not sample a frame");
  const firstCloudFrames = await page.evaluate(() => {
    const probe = window.__taskPanelAgentsExtent;
    return {
      virtual: probe?.firstCloudFrame("virtual") ?? null,
      reference: probe?.firstCloudFrame("reference") ?? null,
    };
  });
  if (firstCloudFrames.virtual === null || firstCloudFrames.reference === null)
    throw new Error("the fixture did not sample both cloud-content panes");
  const virtualCloudFrame = firstCloudFrames.virtual;
  const referenceCloudFrame = firstCloudFrames.reference;
  const initialVirtualPass = initialMeasurements
    .filter(
      (batch) =>
        batch.revision === 0 &&
        batch.pane === "virtual" &&
        batch.finishedAt < virtualCloudFrame.at,
    )
    .at(-1);
  const initialReferencePass = initialMeasurements
    .filter(
      (batch) =>
        batch.revision === 0 &&
        batch.pane === "reference" &&
        batch.finishedAt < referenceCloudFrame.at,
    )
    .at(-1);
  if (initialVirtualPass === undefined || initialReferencePass === undefined)
    throw new Error(
      "the initial cloud-label measurement pass was not captured",
    );
  console.warn("Initial cloud label measurement", {
    distinctLabels: initialLabels,
    virtual: initialVirtualPass,
    reference: initialReferencePass,
    revisionZeroBatches: initialMeasurements.filter(
      (batch) => batch.revision === 0,
    ),
    firstFrameAt,
    firstCloudFrames,
  });
  expect(initialVirtualPass.finishedAt).toBeLessThan(
    firstCloudFrames.virtual.at,
  );
  expect(initialReferencePass.finishedAt).toBeLessThan(
    firstCloudFrames.reference.at,
  );
  expect(firstCloudFrames.virtual.paneWidth).toBe(
    firstCloudFrames.reference.paneWidth,
  );
  expect(firstCloudFrames.virtual.virtualWidth).toBe(
    firstCloudFrames.virtual.referenceWidth,
  );
  expect(firstCloudFrames.reference.virtualWidth).toBe(
    firstCloudFrames.reference.referenceWidth,
  );

  return {
    initialLabels,
    initialVirtualPass,
    initialReferencePass,
    firstFrameAt,
    firstCloudFrames,
  };
}

test("virtual Agents extent equals the full list and retains width through label batches", async ({
  page,
}, testInfo: TestInfo) => {
  await page.goto(fixture("task-panel-agents-extent"));
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  const probe = await extentSnapshot(page, null);
  for (const pane of ["virtual", "reference"] as const) {
    const extentPane = page.locator(`[data-extent-pane="${pane}"]`);
    await expect(
      extentPane.getByTestId("task-panel-agents-filter"),
    ).toHaveCount(1);
    await expect(
      extentPane.getByTestId("task-panel-agents-bot-picker"),
    ).toHaveCount(1);
    await expect(
      extentPane.getByTestId("task-panel-agents-working"),
    ).toHaveCount(1);
    await expect(
      extentPane.getByTestId("task-panel-agents-group-heading"),
    ).toHaveCount(2);
  }
  await expect
    .poll(() =>
      page
        .locator(
          '[data-extent-pane="reference"] [data-testid="task-panel-cloud-agent-row"]',
        )
        .count(),
    )
    .toBe(probe.cloudAgentCount);
  await nextFrames(page, 2);

  const {
    initialLabels,
    initialVirtualPass,
    initialReferencePass,
    firstFrameAt,
    firstCloudFrames,
  } = await checkInitialCloudFrame(page, probe);

  const cappedDeepAgentId = "task-panel-extent-agent-0420";
  await scrollRowByDirection(page, cappedDeepAgentId);
  for (const pane of ["virtual", "reference"] as const) {
    const deepAgent = page.locator(
      `[data-extent-pane="${pane}"] [data-chat-id="${cappedDeepAgentId}"][data-depth]`,
    );
    await expect(deepAgent).toHaveAttribute("data-depth", "4");
    await expect(deepAgent.getByTestId("task-panel-agent-guide")).toHaveCount(
      4,
    );
  }

  const lastCloudRow = page.locator(
    '[data-extent-pane="virtual"] [data-chat-id="task-panel-extent-agent-3593"]',
  );
  const virtualScrollport = page.locator('[data-extent-pane="virtual"]');
  await scrollToBottom(page, "task-panel-extent-agent-3593");
  await expect(lastCloudRow).toHaveCount(1);
  await nextFrames(page, 2);
  const scrolledWidths = (await extentSnapshot(page, null)).widths;
  expect(scrolledWidths[0]).toBe(scrolledWidths[1]);

  await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    current.setPanelWidth(200);
  });
  await nextFrames(page, 3);
  await waitForMatchingWidths(page);
  await expect(virtualScrollport).toHaveCSS("width", "200px");
  const narrowWidths = (await extentSnapshot(page, null)).widths;
  expect(narrowWidths[0]).toBe(narrowWidths[1]);

  const witnessRevision = await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    return current.fontChange("Avenir Next", 16);
  });
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("16px");
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__taskPanelAgentsExtent?.currentUiFont() ?? "",
      ),
    )
    .toContain("Avenir Next");
  await nextFrames(page, 2);
  await waitForMatchingWidths(page);
  await assertNoWidthLoss(page, witnessRevision);
  const changedFontRevision = await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    return current.fontChange("Arial", 15);
  });
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("15px");
  await nextFrames(page, 2);
  await waitForMatchingWidths(page);
  await assertNoWidthLoss(page, changedFontRevision);

  await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    current.setVirtualHidden(true);
  });
  await expect
    .poll(() =>
      page
        .locator('[data-extent-pane="virtual"]')
        .evaluate((element) => getComputedStyle(element).display),
    )
    .toBe("none");
  await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    current.fontChange("Avenir Next", 16);
  });
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("16px");
  await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    current.setVirtualHidden(false);
  });
  await expect
    .poll(() =>
      page
        .locator('[data-extent-pane="virtual"]')
        .evaluate((element) => getComputedStyle(element).display),
    )
    .not.toBe("none");
  await nextFrames(page, 3);
  await waitForMatchingWidths(page);

  await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    current.setPanelWidth(220);
  });
  await nextFrames(page, 3);
  await waitForMatchingWidths(page);
  await expect(virtualScrollport).toHaveCSS("width", "220px");
  await page.evaluate(() => {
    const current = window.__taskPanelAgentsExtent;
    if (current === undefined)
      throw new Error("Agents extent probe is missing");
    current.setPanelWidth(360);
  });
  await nextFrames(page, 3);
  await waitForMatchingWidths(page);
  const referenceCloudRows = page.locator(
    '[data-extent-pane="reference"] [data-testid="task-panel-cloud-agent-row"]',
  );
  await expect
    .poll(() => referenceCloudRows.count())
    .toBe(probe.cloudAgentCount);
  const restoredOracleWidths = (await extentSnapshot(page, null)).widths;
  expect(restoredOracleWidths[0]).toBe(restoredOracleWidths[1]);

  await observeLongTasks(page);

  const labelBenchmarks = await measureFullListLabels(page);

  await page.setViewportSize({ width: 800, height: 2_260 });
  await page.goto(
    `${fixture("task-panel-agents-extent")}?widthOracle=1&oraclePaneWidth=100`,
  );
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  await expect
    .poll(() => referenceCloudRows.count())
    .toBe(probe.cloudAgentCount);
  await waitForMatchingWidths(page);
  await virtualScrollport.evaluate((element) => {
    element.style.height = "2160px";
  });

  const cloudTargetId = "task-panel-extent-agent-0030";
  await scrollRowByDirection(page, cloudTargetId);
  const pendingTarget = page.locator(
    `[data-extent-pane="virtual"] [data-chat-id="${cloudTargetId}"]`,
  );
  await scrollRowOutOfVirtualRange(page, cloudTargetId);
  await expect(pendingTarget).toHaveCount(0);
  const pendingStart = await horizontalGeometry(page);
  expect(pendingStart.reference.client).toBe(100);
  expect(pendingStart.virtual.client).toBe(100);
  expect(pendingStart.reference.width).toBeGreaterThan(
    pendingStart.reference.client,
  );
  expect(pendingStart.virtual.width).toBe(pendingStart.reference.width);
  const widthBeforePending = pendingStart.reference.width;
  const targetPositionBeforeRevision = await page.evaluate((chatId) => {
    const scrollport = document.querySelector<HTMLElement>(
      '[data-extent-pane="virtual"]',
    );
    const reference = document.querySelector<HTMLElement>(
      '[data-extent-pane="reference"]',
    );
    const target = reference?.querySelector<HTMLElement>(
      `[data-chat-id="${CSS.escape(chatId)}"]`,
    );
    const shell = target?.closest<HTMLElement>("[data-index]");
    if (
      scrollport === null ||
      reference === null ||
      target === null ||
      shell === null ||
      shell === undefined
    )
      throw new Error(
        "The pending-scroll target is missing before label generation",
      );
    return {
      scrollTop: scrollport.scrollTop,
      targetIndex: Number(shell.dataset.index),
    };
  }, cloudTargetId);
  const scrollingRevision = await page.evaluate(
    (position) => {
      const { chatId, scrollTopBeforeRevision, targetIndexBeforeRevision } =
        position;
      const current = window.__taskPanelAgentsExtent;
      if (current === undefined)
        throw new Error("Agents extent probe is missing");
      const revision = current.useCloudLabels(3_594, 30_000);
      current.setAfterMeasurementBatch((batch) => {
        if (
          batch.revision !== revision ||
          batch.pane !== "virtual" ||
          batch.labels !== 512
        )
          return;
        current.setAfterMeasurementBatch(null);
        void (async () => {
          const scrollport = document.querySelector<HTMLElement>(
            '[data-extent-pane="virtual"]',
          );
          const reference = document.querySelector<HTMLElement>(
            '[data-extent-pane="reference"]',
          );
          if (scrollport === null || reference === null)
            throw new Error("The pending-scroll panes are missing");
          const rowSelector = `[data-chat-id="${CSS.escape(chatId)}"]`;
          const referenceRow =
            reference.querySelector<HTMLElement>(rowSelector);
          if (referenceRow === null)
            throw new Error("The pending-scroll reference row is missing");

          const coverageAtScrollIn = () =>
            current
              .measurementBatches()
              .filter(
                (entry) =>
                  entry.revision === revision && entry.pane === "virtual",
              )
              .reduce((sum, entry) => sum + entry.labels, 0);
          const readViewport = () => {
            const bounds = scrollport.getBoundingClientRect();
            const viewportTop = bounds.top + scrollport.clientTop;
            const viewportBottom = viewportTop + scrollport.clientHeight;
            const intersectingIndexes = Array.from(
              scrollport.querySelectorAll<HTMLElement>("[data-index]"),
            )
              .filter((shell) => {
                const rect = shell.getBoundingClientRect();
                return rect.bottom > viewportTop && rect.top < viewportBottom;
              })
              .map((shell) => Number(shell.dataset.index))
              .filter(Number.isFinite);
            if (intersectingIndexes.length === 0)
              throw new Error(
                "No indexed row intersects during pending-scroll seek",
              );
            const target = scrollport.querySelector<HTMLElement>(rowSelector);
            const targetBounds = target?.getBoundingClientRect();
            return {
              scrollTop: scrollport.scrollTop,
              scrollHeight: scrollport.scrollHeight,
              minimumIndex: Math.min(...intersectingIndexes),
              maximumIndex: Math.max(...intersectingIndexes),
              targetMounted: target !== null,
              targetIntersects:
                targetBounds !== undefined &&
                targetBounds.bottom > viewportTop &&
                targetBounds.top < viewportBottom,
            };
          };

          let directionalScrollSteps = 0;
          let state = readViewport();
          for (
            let attempt = 0;
            attempt < 32 && !state.targetIntersects;
            attempt += 1
          ) {
            let requested: number;
            if (state.targetMounted) {
              const target = scrollport.querySelector<HTMLElement>(rowSelector);
              if (target === null)
                throw new Error("Mounted pending-scroll row disappeared");
              const bounds = target.getBoundingClientRect();
              const viewport = scrollport.getBoundingClientRect();
              requested =
                scrollport.scrollTop +
                bounds.top -
                (viewport.top + scrollport.clientTop);
            } else {
              const direction: -1 | 1 =
                targetIndexBeforeRevision < state.minimumIndex ? -1 : 1;
              requested =
                scrollport.scrollTop +
                direction * scrollport.clientHeight * 0.75;
            }
            scrollport.scrollTop = Math.max(
              0,
              Math.min(
                scrollport.scrollHeight - scrollport.clientHeight,
                requested,
              ),
            );
            directionalScrollSteps += 1;
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            );
            state = readViewport();
          }
          const coverageDuringPendingWindow = coverageAtScrollIn();
          if (!state.targetIntersects)
            throw new Error(
              "Pending-scroll target did not intersect within bounded seek",
            );
          if (coverageDuringPendingWindow >= 3_594)
            throw new Error(
              `Pending-scroll target was reached after all labels were measured; ` +
                JSON.stringify({ directionalScrollSteps, state }),
            );
          const scrollTopAfterPendingScrollIn = scrollport.scrollTop;
          const widthDuringPendingScrollIn = scrollport.scrollWidth;
          current.scrollVirtualTo(scrollTopBeforeRevision, 40);
          const scrollTopImmediatelyAfterScrollOut = scrollport.scrollTop;
          let scrolledOut = readViewport();
          let previousState = "";
          let stableFrames = 0;
          for (let frame = 0; frame < 90; frame += 1) {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            );
            scrolledOut = readViewport();
            const signature = JSON.stringify(scrolledOut);
            if (signature === previousState) stableFrames += 1;
            else stableFrames = 0;
            if (!scrolledOut.targetMounted && stableFrames >= 2) break;
            previousState = signature;
          }
          if (scrolledOut.targetMounted)
            throw new Error(
              "Pending-scroll target remained mounted after scroll out",
            );
          window.__taskPanelPendingScrollWitness = {
            measuredLabelsDuringPendingWindow: coverageDuringPendingWindow,
            scrollTopBeforeRevision,
            targetIndexBeforeRevision,
            labelsMeasuredAtScrollIn: coverageDuringPendingWindow,
            directionalScrollSteps,
            scrollTopAfterPendingScrollIn,
            widthDuringPendingScrollIn,
            targetIntersectsAfterPendingScrollIn: state.targetIntersects,
            scrollTopImmediatelyAfterScrollOut,
            scrollTopAfterScrollOut: scrolledOut.scrollTop,
          };
        })().catch((error: unknown) => {
          window.__taskPanelPendingScrollFailure =
            error instanceof Error ? error.message : String(error);
        });
      });
      return revision;
    },
    {
      chatId: cloudTargetId,
      scrollTopBeforeRevision: targetPositionBeforeRevision.scrollTop,
      targetIndexBeforeRevision: targetPositionBeforeRevision.targetIndex,
    },
  );
  await page.waitForFunction(
    () =>
      window.__taskPanelPendingScrollFailure !== undefined ||
      (window.__taskPanelPendingScrollWitness !== undefined &&
        window.__taskPanelPendingScrollWitness !== null),
    undefined,
    { polling: "raf", timeout: 10_000 },
  );
  const pendingScrollFailure = await page.evaluate(
    () => window.__taskPanelPendingScrollFailure,
  );
  if (pendingScrollFailure !== undefined)
    throw new Error(
      `Pending-scroll regression failed: ${pendingScrollFailure}`,
    );
  const pendingScrollWitness = await page.evaluate(
    () => window.__taskPanelPendingScrollWitness,
  );
  if (pendingScrollWitness === undefined || pendingScrollWitness === null)
    throw new Error("The first-batch scroll witness did not run");
  expect(
    pendingScrollWitness.measuredLabelsDuringPendingWindow,
  ).toBeGreaterThanOrEqual(512);
  expect(pendingScrollWitness.measuredLabelsDuringPendingWindow).toBeLessThan(
    3_594,
  );
  expect(pendingScrollWitness.directionalScrollSteps).toBeGreaterThan(0);
  expect(pendingScrollWitness.targetIndexBeforeRevision).toBeGreaterThan(25);
  expect(pendingScrollWitness.scrollTopBeforeRevision).toBeGreaterThan(0);
  expect(pendingScrollWitness.targetIntersectsAfterPendingScrollIn).toBe(true);
  expect(pendingScrollWitness.scrollTopAfterPendingScrollIn).toBeGreaterThan(0);
  expect(
    pendingScrollWitness.widthDuringPendingScrollIn,
  ).toBeGreaterThanOrEqual(widthBeforePending);
  expect(pendingScrollWitness.scrollTopImmediatelyAfterScrollOut).toBe(
    pendingScrollWitness.scrollTopBeforeRevision,
  );
  expect(pendingScrollWitness.scrollTopAfterScrollOut).not.toBe(
    pendingScrollWitness.scrollTopAfterPendingScrollIn,
  );
  await expect(
    page.locator(
      `[data-extent-pane="virtual"] [data-chat-id="${cloudTargetId}"]`,
    ),
  ).toHaveCount(0);
  await page.waitForFunction(
    (selectedRevision) => {
      const current = window.__taskPanelAgentsExtent;
      if (current === undefined)
        throw new Error("Agents extent probe is missing");
      const batches = current
        .measurementBatches()
        .filter(
          (batch) =>
            batch.revision === selectedRevision && batch.pane === "virtual",
        );
      return batches.reduce((sum, batch) => sum + batch.labels, 0) >= 3_594;
    },
    scrollingRevision,
    { polling: "raf", timeout: 20_000 },
  );
  await waitForMatchingWidths(page);
  const pendingSnapshot = await extentSnapshot(page, scrollingRevision);
  const lastBatchFinishedAt = Math.max(
    ...pendingSnapshot.measurementBatches
      .filter(
        (batch) =>
          batch.revision === scrollingRevision && batch.pane === "virtual",
      )
      .map((batch) => batch.finishedAt),
  );
  const pendingFrames = pendingSnapshot.frames.filter(
    (frame) => frame.at < lastBatchFinishedAt,
  );
  expect(pendingFrames.length).toBeGreaterThan(0);
  for (const frame of pendingFrames)
    expect(frame.virtualWidth).toBeGreaterThanOrEqual(widthBeforePending);

  const report = {
    cloudAgentRows: probe.cloudAgentCount,
    initialDistinctCloudLabels: initialLabels,
    initialSinglePassMs: {
      virtual: initialVirtualPass.durationMs,
      fullList: initialReferencePass.durationMs,
    },
    beforeFirstCloudFrame: {
      virtualFinishedAt: initialVirtualPass.finishedAt,
      fullListFinishedAt: initialReferencePass.finishedAt,
      firstFrameAt,
      firstCloudFrames,
    },
    labelBenchmarks,
    scrollDuringBatch: {
      revision: scrollingRevision,
      exercised: pendingScrollWitness.measuredLabelsDuringPendingWindow < 3_594,
      clientWidth: pendingStart.virtual.client,
      widthBeforePending,
      widthDuringPendingScrollIn:
        pendingScrollWitness.widthDuringPendingScrollIn,
      minimumPendingWidth: Math.min(
        ...pendingFrames.map((frame) => frame.virtualWidth),
      ),
      directionalScrollSteps: pendingScrollWitness.directionalScrollSteps,
      labelsMeasuredDuringPendingWindow:
        pendingScrollWitness.measuredLabelsDuringPendingWindow,
      measurements: (
        await extentSnapshot(page, null)
      ).measurementBatches.filter(
        (batch) => batch.revision === scrollingRevision,
      ),
    },
  };
  await testInfo.attach("task-panel-agents-extent-measurements.json", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json",
  });
  console.warn("Task panel Agents extent measurements", report);
  const twoThousandLabelResult = labelBenchmarks.find(
    (benchmark) => benchmark.requestedLabels === 2_048,
  );
  if (twoThousandLabelResult === undefined)
    throw new Error("The 2,048-label benchmark result is missing");
  console.warn(
    "Task panel 2,048-label probe spans",
    JSON.stringify({
      virtual: twoThousandLabelResult.virtualPasses,
      reference: twoThousandLabelResult.referencePasses,
    }),
  );
});

async function horizontalGeometry(page: Page) {
  return page.evaluate(() => {
    const read = (name: "virtual" | "reference") => {
      const pane = document.querySelector<HTMLElement>(
        `[data-extent-pane="${name}"]`,
      );
      if (pane === null) throw new Error(`${name} pane is missing`);
      return {
        width: pane.scrollWidth,
        client: pane.clientWidth,
        left: pane.scrollLeft,
        max: pane.scrollWidth - pane.clientWidth,
      };
    };
    return { virtual: read("virtual"), reference: read("reference") };
  });
}

test("horizontal scroll survives font and width changes with real overflow", async ({
  page,
}) => {
  await page.goto(`${fixture("task-panel-agents-extent")}?cloudCount=32`);
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  const virtual = page.locator('[data-extent-pane="virtual"]');
  const referenceRows = page.locator(
    '[data-extent-pane="reference"] [data-testid="task-panel-cloud-agent-row"]',
  );
  await expect(referenceRows).toHaveCount(32);
  await page.addStyleTag({
    content:
      '@font-face { font-family: "Extent Wide Mono"; src: local("Courier New"), local("Liberation Mono"), local("DejaVu Sans Mono"); size-adjust: 200%; }',
  });
  const faces = await page.evaluate(
    async () => (await document.fonts.load('20px "Extent Wide Mono"')).length,
  );
  expect(faces).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.__taskPanelAgentsExtent?.setPanelWidth(200);
    window.__taskPanelAgentsExtent?.fontChange("Extent Wide Mono", 20);
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.__taskPanelAgentsExtent?.currentUiFont()),
    )
    .toContain("Extent Wide Mono");
  await expect(referenceRows).toHaveCount(32);
  await waitForMatchingWidths(page);
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>(
      "[data-extent-pane]",
    ))
      element.scrollLeft = 10;
  });
  const start = await horizontalGeometry(page);
  expect(start.reference.width).toBeGreaterThan(start.reference.client);
  expect(start.virtual.left).toBeGreaterThan(0);
  expect(start.virtual.left).toBe(start.reference.left);
  const revision = await page.evaluate(() =>
    window.__taskPanelAgentsExtent?.fontChange("Extent Wide Mono", 19),
  );
  if (revision === undefined) throw new Error("Agents extent probe is missing");
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("19px");
  await expect(referenceRows).toHaveCount(32);
  await waitForMatchingWidths(page);
  await assertNoWidthLoss(page, revision);
  const beforeWiden = await horizontalGeometry(page);
  expect(beforeWiden.virtual.left).toBe(start.virtual.left);
  expect(beforeWiden.reference.left).toBe(start.reference.left);
  await page.evaluate(() => window.__taskPanelAgentsExtent?.setPanelWidth(220));
  await expect(virtual).toHaveCSS("width", "220px");
  await expect(referenceRows).toHaveCount(32);
  await waitForMatchingWidths(page);
  const afterWiden = await horizontalGeometry(page);
  const expected = Math.min(start.virtual.left, afterWiden.reference.max);
  expect(afterWiden.virtual.width).toBe(afterWiden.reference.width);
  expect(afterWiden.reference.left).toBe(expected);
  expect(afterWiden.virtual.left).toBe(expected);
  console.warn("Horizontal scroll geometry", {
    start,
    beforeWiden,
    afterWiden,
  });
});

test("a tall virtual Agents window keeps its top row through a bottom font change", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      message.text().includes("Maximum update depth")
    )
      errors.push(message.text());
  });
  await page.setViewportSize({ width: 800, height: 2_260 });
  await page.goto(`${fixture("task-panel-agents-extent")}?mode=virtual-only`);
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  await expect(page.locator('[data-extent-pane="reference"]')).toHaveCount(0);
  const virtual = page.locator('[data-extent-pane="virtual"]');
  await expect(
    virtual.getByTestId("task-panel-cloud-agent-row").first(),
  ).toBeVisible();
  await virtual.evaluate((element) => {
    element.style.height = "2160px";
  });
  await waitForVirtualCoverage(page);
  await page.addStyleTag({
    content:
      '@font-face { font-family: "Extent Wide Sans"; src: local("Arial"), local("Liberation Sans"), local("DejaVu Sans"); size-adjust: 300%; }',
  });
  const faces = await page.evaluate(
    async () => (await document.fonts.load('20px "Extent Wide Sans"')).length,
  );
  expect(faces).toBeGreaterThan(0);
  await page.evaluate(() =>
    window.__taskPanelAgentsExtent?.fontChange("Extent Wide Sans", 20),
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.__taskPanelAgentsExtent?.currentUiFont()),
    )
    .toContain("Extent Wide Sans");
  await waitForVirtualCoverage(page);
  expect(errors).toEqual([]);
  await scrollToBottom(page, "task-panel-extent-agent-3593");
  await page.evaluate(() =>
    window.__taskPanelAgentsExtent?.fontChange("Arial", 15),
  );
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("15px");
  await scrollToBottom(page, "task-panel-extent-agent-3593");
  await waitForVirtualCoverage(page);
  const beforeBottomFontChange = await virtual.evaluate((element) => {
    const top = element.getBoundingClientRect().top + element.clientTop;
    const row = Array.from(
      element.querySelectorAll<HTMLElement>("[data-row-key]"),
    )
      .filter((shell) => shell.getBoundingClientRect().bottom > top)
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      )
      .at(0);
    if (row === undefined || row.dataset.rowKey === undefined)
      throw new Error("No row intersects the viewport top");
    const bounds = row.getBoundingClientRect();
    return { key: row.dataset.rowKey, offset: bounds.top - top };
  });
  await page.evaluate(() =>
    window.__taskPanelAgentsExtent?.fontChange("Extent Wide Sans", 20),
  );
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("20px");
  // This is the virtual pane's anchor invariant during a font change.
  await expect
    .poll(() =>
      virtual.evaluate((element, before) => {
        const top = element.getBoundingClientRect().top + element.clientTop;
        const row = Array.from(
          element.querySelectorAll<HTMLElement>("[data-row-key]"),
        )
          .filter((shell) => shell.getBoundingClientRect().bottom > top)
          .sort(
            (a, b) =>
              a.getBoundingClientRect().top - b.getBoundingClientRect().top,
          )
          .at(0);
        return (
          element.scrollTop > 0 &&
          row !== undefined &&
          row.dataset.rowKey === before.key &&
          Math.abs(row.getBoundingClientRect().top - top - before.offset) <= 1
        );
      }, beforeBottomFontChange),
    )
    .toBe(true);
  await waitForVirtualCoverage(page);
  expect(errors).toEqual([]);
  await expect(virtual).toBeVisible();
});

test("the virtual Agents list has no ResizeObserver warnings at the desktop minimum", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const errors: Array<{ readonly at: number; readonly message: string }> = [];
    window.__taskPanelDiagnosticWindowErrors = errors;
    window.addEventListener("error", (event) => {
      if (event.message.includes("ResizeObserver loop"))
        errors.push({ at: performance.now(), message: event.message });
    });
  });
  await page.goto(`${fixture("task-panel-agents-extent")}?mode=virtual-only`);
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  await expect(page.locator('[data-extent-pane="reference"]')).toHaveCount(0);
  await expect(
    page
      .locator(
        '[data-extent-pane="virtual"] [data-testid="task-panel-cloud-agent-row"]',
      )
      .first(),
  ).toBeVisible();
  await page.evaluate(() => window.__taskPanelAgentsExtent?.setPanelWidth(200));
  const scrollport = page.locator('[data-extent-pane="virtual"]');
  await expect(scrollport).toHaveCSS("width", "200px");
  await page.evaluate(() =>
    window.__taskPanelAgentsExtent?.fontChange("Avenir Next", 16),
  );
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("16px");
  await page.evaluate(() => window.__taskPanelAgentsExtent?.setPanelWidth(220));
  await expect(scrollport).toHaveCSS("width", "220px");
  await nextFrames(page, 3);
  const errors = await page.evaluate(
    () => window.__taskPanelDiagnosticWindowErrors ?? [],
  );
  expect(errors).toEqual([]);
});

test("real label measurement timings at benchmark sizes", async ({
  page,
}, testInfo) => {
  await page.goto(`${fixture("task-panel-agents-extent")}?widthOracle=1`);
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  const probe = await extentSnapshot(page, null);
  await expect
    .poll(() =>
      page
        .locator(
          '[data-extent-pane="reference"] [data-testid="task-panel-cloud-agent-row"]',
        )
        .count(),
    )
    .toBe(probe.cloudAgentCount);
  await observeLongTasks(page);

  const measurements: Array<{
    readonly requestedLabels: number;
    readonly distinctLabels: number;
    readonly revision: number;
    readonly newDistinctLabels: number;
    readonly virtualPasses: ReadonlyArray<MeasurementBatch>;
    readonly referencePasses: ReadonlyArray<MeasurementBatch>;
    readonly lastBatchFinishedAt: number;
    readonly firstFullWidthAfterLastBatch: ExtentFrame;
    readonly publicationLatencyMs: number;
    readonly elapsedToFullWidthMs: number;
    readonly measuredSpanWorkMs: number;
    readonly longTaskObservationAvailable: boolean;
    readonly longTasks: ReadonlyArray<LongTaskDiagnostic>;
    readonly totalLongTaskWorkMs: number;
    readonly firstFullWidthFrame: ExtentFrame;
  }> = [];
  for (const benchmark of [
    { labels: 3_072, firstDaysAgo: 9_000 },
    { labels: 3_200, firstDaysAgo: 13_000 },
  ]) {
    const { revision, newDistinctLabels } = await page.evaluate((request) => {
      const current = window.__taskPanelAgentsExtent;
      if (current === undefined)
        throw new Error("Agents extent probe is missing");
      const previousLabels = new Set(current.cloudTimeLabels());
      const selectedRevision = current.useCloudLabels(
        request.labels,
        request.firstDaysAgo,
      );
      const newLabels = current
        .cloudTimeLabels()
        .filter((label) => !previousLabels.has(label));
      return {
        revision: selectedRevision,
        newDistinctLabels: newLabels.length,
      };
    }, benchmark);
    expect(
      newDistinctLabels,
      "benchmark labels must not overlap prior ranges",
    ).toBe(benchmark.labels);
    const collectProgress = (): Promise<{
      readonly batches: ReadonlyArray<MeasurementBatch>;
      readonly paneCoverage: readonly [number, number];
      readonly distinctLabels: number;
      readonly floorWidths: readonly [string | null, string | null];
    }> =>
      page.evaluate((selectedRevision) => {
        const current = window.__taskPanelAgentsExtent;
        if (current === undefined)
          throw new Error("Agents extent probe is missing");
        const batches = current
          .measurementBatches()
          .filter((batch) => batch.revision === selectedRevision);
        const paneCoverage: readonly [number, number] = [
          batches
            .filter((batch) => batch.pane === "virtual")
            .reduce((sum, batch) => sum + batch.labels, 0),
          batches
            .filter((batch) => batch.pane === "reference")
            .reduce((sum, batch) => sum + batch.labels, 0),
        ];
        const floorWidth = (pane: "virtual" | "reference"): string | null => {
          const region = document.querySelector<HTMLElement>(
            `[data-extent-pane="${pane}"] [data-testid="task-panel-agents"]`,
          );
          return (
            region?.querySelector<HTMLDivElement>(
              ':scope > div[aria-hidden="true"]',
            )?.style.width ?? null
          );
        };
        const floorWidths: readonly [string | null, string | null] = [
          floorWidth("virtual"),
          floorWidth("reference"),
        ];
        return {
          batches,
          paneCoverage,
          distinctLabels: current.distinctCloudLabelCount(),
          floorWidths,
        };
      }, revision);
    const waitForRevisionCoverage = async (): Promise<void> => {
      await page.waitForFunction(
        ({ selectedRevision, requiredLabels }) => {
          const batches =
            window.__taskPanelAgentsExtent
              ?.measurementBatches()
              .filter((batch) => batch.revision === selectedRevision) ?? [];
          return ["virtual", "reference"].every(
            (pane) =>
              batches
                .filter((batch) => batch.pane === pane)
                .reduce((sum, batch) => sum + batch.labels, 0) >=
              requiredLabels,
          );
        },
        { selectedRevision: revision, requiredLabels: newDistinctLabels },
        { polling: "raf", timeout: 15_000 },
      );
    };
    try {
      await waitForRevisionCoverage();
      await requireOffscreenOracle(page);
      await page.waitForFunction(
        () => {
          const virtual = document.querySelector<HTMLElement>(
            '[data-extent-pane="virtual"]',
          );
          const reference = document.querySelector<HTMLElement>(
            '[data-extent-pane="reference"]',
          );
          return (
            virtual !== null &&
            reference !== null &&
            virtual.scrollWidth === reference.scrollWidth
          );
        },
        undefined,
        { polling: "raf", timeout: 15_000 },
      );
    } catch (error) {
      const progress = await collectProgress();
      const failure = {
        requestedLabels: benchmark.labels,
        newDistinctLabels,
        revision,
        timeoutMs: 15_000,
        progress,
        error: error instanceof Error ? error.message : String(error),
      };
      console.warn(
        "Bounded label benchmark stalled",
        JSON.stringify(failure, null, 2),
      );
      await testInfo.attach(
        `task-panel-benchmark-${benchmark.labels}-stalled.json`,
        {
          body: JSON.stringify(failure, null, 2),
          contentType: "application/json",
        },
      );
      throw new Error(
        `Benchmark stalled at ${String(benchmark.labels)} labels: ${JSON.stringify(failure)}`,
      );
    }
    await assertNoWidthLoss(page, revision);
    const result = await page.evaluate(
      ({ selectedRevision, requiredLabels }) => {
        const current = window.__taskPanelAgentsExtent;
        if (current === undefined)
          throw new Error("Agents extent probe is missing");
        const batches = current
          .measurementBatches()
          .filter((batch) => batch.revision === selectedRevision);
        const startedAt = current.revisionStartedAt(selectedRevision);
        if (startedAt === null)
          throw new Error("Benchmark revision start time is missing");
        const requiredPasses = (
          pane: "virtual" | "reference",
        ): ReadonlyArray<MeasurementBatch> => {
          let coveredLabels = 0;
          const required: MeasurementBatch[] = [];
          for (const batch of batches
            .filter((entry) => entry.pane === pane)
            .toSorted((left, right) => left.finishedAt - right.finishedAt)) {
            required.push(batch);
            coveredLabels += batch.labels;
            if (coveredLabels >= requiredLabels) return required;
          }
          throw new Error(
            `${pane} measurement did not cover all requested labels`,
          );
        };
        const virtualPasses = requiredPasses("virtual");
        const referencePasses = requiredPasses("reference");
        const finalBatchFinish = (
          passes: ReadonlyArray<MeasurementBatch>,
        ): number => {
          const lastPass = passes.at(-1);
          if (lastPass === undefined)
            throw new Error("Required measurement pass list is empty");
          return lastPass.finishedAt;
        };
        const lastBatchFinishedAt = Math.max(
          finalBatchFinish(virtualPasses),
          finalBatchFinish(referencePasses),
        );
        const frames = current.framesForRevision(selectedRevision);
        const firstFullWidthAfterLastBatch = frames.find(
          (frame) =>
            frame.at >= lastBatchFinishedAt &&
            frame.virtualWidth === frame.referenceWidth,
        );
        if (firstFullWidthAfterLastBatch === undefined)
          throw new Error(
            "No full-list width frame followed the final measurement batch",
          );
        const trace = window.__taskPanelLongTaskTrace;
        trace?.entries.push(
          ...(trace.observer?.takeRecords().map((entry) => ({
            startTime: entry.startTime,
            duration: entry.duration,
            name: entry.name,
          })) ?? []),
        );
        const longTasks = (trace?.entries ?? []).filter(
          (entry) =>
            entry.startTime < firstFullWidthAfterLastBatch.at &&
            entry.startTime + entry.duration > startedAt,
        );
        const totalLongTaskWorkMs = longTasks.reduce(
          (sum, entry) =>
            sum +
            Math.max(
              0,
              Math.min(
                entry.startTime + entry.duration,
                firstFullWidthAfterLastBatch.at,
              ) - Math.max(entry.startTime, startedAt),
            ),
          0,
        );
        return {
          distinctLabels: current.distinctCloudLabelCount(),
          virtualPasses: batches.filter((batch) => batch.pane === "virtual"),
          referencePasses: batches.filter(
            (batch) => batch.pane === "reference",
          ),
          lastBatchFinishedAt,
          firstFullWidthAfterLastBatch,
          publicationLatencyMs:
            firstFullWidthAfterLastBatch.at - lastBatchFinishedAt,
          elapsedToFullWidthMs: firstFullWidthAfterLastBatch.at - startedAt,
          measuredSpanWorkMs: [...virtualPasses, ...referencePasses].reduce(
            (sum, batch) => sum + batch.durationMs,
            0,
          ),
          longTaskObservationAvailable: trace?.available ?? false,
          longTasks,
          totalLongTaskWorkMs,
          firstFullWidthFrame: firstFullWidthAfterLastBatch,
        };
      },
      { selectedRevision: revision, requiredLabels: newDistinctLabels },
    );
    measurements.push({
      requestedLabels: benchmark.labels,
      revision,
      newDistinctLabels,
      ...result,
    });
    const completed = measurements.at(-1);
    if (completed === undefined)
      throw new Error("Completed benchmark result is missing");
    console.warn(
      `Label benchmark completed at ${String(benchmark.labels)} distinct labels`,
      JSON.stringify(completed, null, 2),
    );
    await testInfo.attach(`task-panel-benchmark-${benchmark.labels}.json`, {
      body: JSON.stringify(completed, null, 2),
      contentType: "application/json",
    });
  }
  console.warn(
    "Real label measurement timings",
    JSON.stringify(measurements, null, 2),
  );
  await testInfo.attach("task-panel-real-label-measurement-timings.json", {
    body: JSON.stringify(measurements, null, 2),
    contentType: "application/json",
  });
});

test("512 labels finish before paint and 513 yield between batches", async ({
  page,
}) => {
  await page.goto(`${fixture("task-panel-agents-extent")}?widthOracle=1`);
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  await expect
    .poll(
      () =>
        page
          .locator(
            '[data-extent-pane="reference"] [data-testid="task-panel-cloud-agent-row"]',
          )
          .count(),
      { timeout: 30_000 },
    )
    .toBe(3_594);
  for (const request of [
    { labels: 512, firstDaysAgo: 30_000 },
    { labels: 513, firstDaysAgo: 40_000 },
  ]) {
    const revision = await page.evaluate((value) => {
      const probe = window.__taskPanelAgentsExtent;
      if (probe === undefined)
        throw new Error("Agents extent probe is missing");
      return probe.useCloudLabels(value.labels, value.firstDaysAgo);
    }, request);
    await waitForRevisionMeasurements(page, revision, request.labels);
    const oracleWidth = await requireOffscreenOracle(page);
    await waitForMatchingWidths(page);
    const measured = await page.evaluate((selected) => {
      const probe = window.__taskPanelAgentsExtent;
      if (probe === undefined)
        throw new Error("Agents extent probe is missing");
      const commit = probe.revisionCommit(selected);
      const batches = probe
        .measurementBatches()
        .filter(
          (batch) => batch.revision === selected && batch.pane === "virtual",
        );
      const firstPaint = probe
        .framesForRevision(selected)
        .find((frame) => commit !== null && frame.at >= commit.at);
      if (commit === null || firstPaint === undefined)
        throw new Error("Revision commit or first frame is missing");
      return { commit, batches, firstPaint };
    }, revision);
    expectBatchSchedule(measured.batches, request.labels);
    if (request.labels === 512) {
      expect(measured.batches[0]?.frame).toBe(measured.commit.frame);
      expect(measured.batches[0]?.finishedAt).toBeLessThan(
        measured.firstPaint.at,
      );
      expect(measured.firstPaint.virtualWidth).toBe(oracleWidth);
    } else {
      expect(measured.batches[0]?.frame).toBeGreaterThan(measured.commit.frame);
      expect(measured.batches[1]?.frame).toBe(
        (measured.batches[0]?.frame ?? -1) + 1,
      );
    }
    await assertNoWidthLoss(page, revision);
  }
});

test("virtual-only 3594-label update preserves its separately measured full-list extent", async ({
  page,
}, testInfo) => {
  await page.goto(`${fixture("task-panel-agents-extent")}?widthOracle=1`);
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  const fullListRevision = await page.evaluate(() => {
    const probe = window.__taskPanelAgentsExtent;
    if (probe === undefined) throw new Error("Agents extent probe is missing");
    return probe.useCloudLabels(3_594, 16_000);
  });
  await waitForRevisionMeasurements(page, fullListRevision, 3_594);
  await waitForMatchingWidths(page);
  const oracleWidth = await requireOffscreenOracle(page);
  const fullListWidths = await extentSnapshot(page, fullListRevision);
  expect(fullListWidths.widths).toEqual([oracleWidth, oracleWidth]);

  await page.goto(
    `${fixture("task-panel-agents-extent")}?mode=virtual-only&widthOracle=1&oracleWidth=${String(oracleWidth)}`,
  );
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  await expect(page.locator('[data-extent-pane="reference"]')).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const batches =
          window.__taskPanelAgentsExtent
            ?.measurementBatches()
            .filter(
              (batch) => batch.revision === 0 && batch.pane === "virtual",
            ) ?? [];
        return batches.reduce((sum, batch) => sum + batch.labels, 0);
      }),
    )
    .toBeGreaterThanOrEqual(150);
  await nextFrames(page, 2);

  await observeLongTasks(page);

  const { revision, newDistinctLabels, widthAtRevisionStart } =
    await page.evaluate(() => {
      const probe = window.__taskPanelAgentsExtent;
      if (probe === undefined)
        throw new Error("Agents extent probe is missing");
      const previousLabels = new Set(probe.cloudTimeLabels());
      const widthAtRevisionStart = probe.currentWidths()[0];
      const selectedRevision = probe.useCloudLabels(3_594, 16_000);
      return {
        revision: selectedRevision,
        widthAtRevisionStart,
        newDistinctLabels: probe
          .cloudTimeLabels()
          .filter((label) => !previousLabels.has(label)).length,
      };
    });
  expect(newDistinctLabels).toBe(3_594);
  await page.waitForFunction(
    ({ selectedRevision, requiredLabels, expectedWidth }) => {
      const probe = window.__taskPanelAgentsExtent;
      if (probe === undefined) return false;
      const batches = probe
        .measurementBatches()
        .filter(
          (batch) =>
            batch.revision === selectedRevision && batch.pane === "virtual",
        );
      if (
        batches.reduce((sum, batch) => sum + batch.labels, 0) < requiredLabels
      )
        return false;
      const lastBatchFinishedAt = Math.max(
        ...batches.map((batch) => batch.finishedAt),
      );
      return probe
        .framesForRevision(selectedRevision)
        .some(
          (frame) =>
            frame.at >= lastBatchFinishedAt &&
            frame.virtualWidth === expectedWidth,
        );
    },
    {
      selectedRevision: revision,
      requiredLabels: newDistinctLabels,
      expectedWidth: oracleWidth,
    },
    { polling: "raf", timeout: 15_000 },
  );

  const result = await page.evaluate(
    ({ selectedRevision, expectedWidth, startingWidth }) => {
      const probe = window.__taskPanelAgentsExtent;
      if (probe === undefined)
        throw new Error("Agents extent probe is missing");
      const startedAt = probe.revisionStartedAt(selectedRevision);
      if (startedAt === null) throw new Error("Revision start time is missing");
      const batches = probe
        .measurementBatches()
        .filter((batch) => batch.revision === selectedRevision);
      const frames = probe.framesForRevision(selectedRevision);
      const lastBatchFinishedAt = Math.max(
        ...batches.map((batch) => batch.finishedAt),
      );
      const firstFullExtentFrame = frames.find(
        (frame) =>
          frame.at >= lastBatchFinishedAt &&
          frame.virtualWidth === expectedWidth,
      );
      if (firstFullExtentFrame === undefined)
        throw new Error(
          "No full-extent frame followed the final measurement batch",
        );
      const trace = window.__taskPanelLongTaskTrace;
      trace?.entries.push(
        ...(trace.observer?.takeRecords().map((entry) => ({
          startTime: entry.startTime,
          duration: entry.duration,
          name: entry.name,
        })) ?? []),
      );
      const overlappingLongTasks = (trace?.entries ?? []).filter(
        (entry) =>
          entry.startTime < firstFullExtentFrame.at &&
          entry.startTime + entry.duration > startedAt,
      );
      const overlappingLongTaskMs = overlappingLongTasks.reduce(
        (sum, entry) =>
          sum +
          Math.max(
            0,
            Math.min(
              entry.startTime + entry.duration,
              firstFullExtentFrame.at,
            ) - Math.max(entry.startTime, startedAt),
          ),
        0,
      );
      const batchLongTaskIntervals = batches.map((batch) => ({
        batch,
        longTasks: overlappingLongTasks
          .filter(
            (entry) =>
              entry.startTime < batch.finishedAt &&
              entry.startTime + entry.duration > batch.startedAt,
          )
          .map((entry) => ({
            startTime: entry.startTime,
            endTime: entry.startTime + entry.duration,
            duration: entry.duration,
            overlapMs: Math.max(
              0,
              Math.min(entry.startTime + entry.duration, batch.finishedAt) -
                Math.max(entry.startTime, batch.startedAt),
            ),
          })),
      }));
      let previousWidth = startingWidth;
      for (const frame of frames.filter(
        (entry) => entry.at < lastBatchFinishedAt,
      )) {
        if (frame.virtualWidth < previousWidth)
          throw new Error(
            `Virtual scrollWidth shrank from ${String(previousWidth)} to ${String(frame.virtualWidth)}`,
          );
        previousWidth = frame.virtualWidth;
      }
      return {
        distinctLabels: probe.distinctCloudLabelCount(),
        oracleWidth: expectedWidth,
        finalWidth: firstFullExtentFrame.virtualWidth,
        batches,
        lastBatchFinishedAt,
        revisionStartedAt: startedAt,
        firstFullExtentFrame,
        publicationLatencyMs: firstFullExtentFrame.at - lastBatchFinishedAt,
        elapsedToFullExtentMs: firstFullExtentFrame.at - startedAt,
        measuredSpanWorkMs: batches.reduce(
          (sum, batch) => sum + batch.durationMs,
          0,
        ),
        longTaskObservationAvailable: trace?.available ?? false,
        overlappingLongTasks,
        overlappingLongTaskMs,
        batchLongTaskIntervals,
        sampledFrames: frames.length,
      };
    },
    {
      selectedRevision: revision,
      expectedWidth: oracleWidth,
      startingWidth: widthAtRevisionStart,
    },
  );
  expect(result.distinctLabels).toBe(3_594);
  await requireVirtualWitness(page, oracleWidth);
  expect(result.finalWidth).toBe(oracleWidth);
  expect(result.batches.map((batch) => batch.labels)).toEqual([
    ...Array.from({ length: 7 }, () => 512),
    10,
  ]);
  expect(result.longTaskObservationAvailable).toBe(true);
  console.warn(
    "Virtual-only 3594-label extent benchmark",
    JSON.stringify(result, null, 2),
  );
  await testInfo.attach("task-panel-virtual-only-3594-label-benchmark.json", {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json",
  });
});

test("virtual-only 2048 and 2560 label generations report isolated measurement cost", async ({
  page,
}, testInfo) => {
  const requests = [
    { labels: 2_048, firstDaysAgo: 20_000 },
    { labels: 2_560, firstDaysAgo: 25_000 },
  ] as const;
  await page.goto(`${fixture("task-panel-agents-extent")}?widthOracle=1`);
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  const datasetOracleWidths = new Map<number, number>();
  for (const request of requests) {
    const fullListRevision = await page.evaluate((selected) => {
      const probe = window.__taskPanelAgentsExtent;
      if (probe === undefined)
        throw new Error("Agents extent probe is missing");
      if (probe.cloudAgentCount !== 3_594)
        throw new Error("The full-list oracle must use the 3,594-agent model");
      return probe.useCloudLabels(selected.labels, selected.firstDaysAgo);
    }, request);
    await waitForRevisionMeasurements(page, fullListRevision, request.labels);
    await waitForMatchingWidths(page);
    const oracleWidth = await requireOffscreenOracle(page);
    datasetOracleWidths.set(request.labels, oracleWidth);
  }
  const virtualOnlyOracleWidth = Math.max(...datasetOracleWidths.values());

  await page.goto(
    `${fixture("task-panel-agents-extent")}?mode=virtual-only&widthOracle=1&oracleWidth=${String(virtualOnlyOracleWidth)}`,
  );
  await page.waitForFunction(
    () => window.__taskPanelAgentsExtent?.ready === true,
  );
  await expect(page.locator('[data-extent-pane="reference"]')).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const batches =
          window.__taskPanelAgentsExtent
            ?.measurementBatches()
            .filter(
              (batch) => batch.revision === 0 && batch.pane === "virtual",
            ) ?? [];
        return batches.reduce((sum, batch) => sum + batch.labels, 0);
      }),
    )
    .toBeGreaterThanOrEqual(150);
  await nextFrames(page, 2);
  await observeLongTasks(page);

  const results: Array<{
    readonly requestedLabels: number;
    readonly newDistinctLabels: number;
    readonly revision: number;
    readonly revisionStartedAt: number;
    readonly batches: ReadonlyArray<MeasurementBatch>;
    readonly oracleWidth: number;
    readonly finalVirtualWidth: number;
    readonly firstStableWidthFrame: ExtentFrame;
    readonly pendingGenerationNoShrink: boolean;
    readonly widthDecreases: ReadonlyArray<{
      readonly at: number;
      readonly from: number;
      readonly to: number;
    }>;
    readonly decreasesOnlyAfterFinalBatch: boolean;
    readonly publicationLatencyMs: number;
    readonly elapsedToStableWidthMs: number;
    readonly spanTimingScope: string;
    readonly longTaskObservationAvailable: boolean;
    readonly longTasks: ReadonlyArray<
      LongTaskDiagnostic & {
        readonly endTime: number;
      }
    >;
    readonly batchLongTaskIntervals: ReadonlyArray<{
      readonly batch: MeasurementBatch;
      readonly longTasks: ReadonlyArray<{
        readonly startTime: number;
        readonly endTime: number;
        readonly duration: number;
        readonly overlapMs: number;
      }>;
    }>;
    readonly batchLongTaskOverlapMs: number;
  }> = [];
  for (const request of requests) {
    const update = await page.evaluate((selected) => {
      const probe = window.__taskPanelAgentsExtent;
      if (probe === undefined)
        throw new Error("Agents extent probe is missing");
      const previousLabels = new Set(probe.cloudTimeLabels());
      const widthAtRevisionStart = probe.currentWidths()[0];
      const revision = probe.useCloudLabels(
        selected.labels,
        selected.firstDaysAgo,
      );
      return {
        revision,
        widthAtRevisionStart,
        newDistinctLabels: probe
          .cloudTimeLabels()
          .filter((label) => !previousLabels.has(label)).length,
      };
    }, request);
    expect(update.newDistinctLabels).toBe(request.labels);
    await page.waitForFunction(
      ({ revision, labels }) => {
        const probe = window.__taskPanelAgentsExtent;
        if (probe === undefined) return false;
        const batches = probe
          .measurementBatches()
          .filter(
            (batch) => batch.revision === revision && batch.pane === "virtual",
          );
        if (batches.reduce((sum, batch) => sum + batch.labels, 0) < labels)
          return false;
        const lastBatchFinishedAt = Math.max(
          ...batches.map((batch) => batch.finishedAt),
        );
        const frames = probe
          .framesForRevision(revision)
          .filter((frame) => frame.at >= lastBatchFinishedAt);
        return frames.some(
          (frame, index) =>
            index > 0 && frame.virtualWidth === frames[index - 1]?.virtualWidth,
        );
      },
      { revision: update.revision, labels: request.labels },
      { polling: "raf", timeout: 15_000 },
    );
    const result = await page.evaluate(
      ({ revision, labels, expectedWidth, widthAtRevisionStart }) => {
        const probe = window.__taskPanelAgentsExtent;
        if (probe === undefined)
          throw new Error("Agents extent probe is missing");
        const revisionStartedAt = probe.revisionStartedAt(revision);
        if (revisionStartedAt === null)
          throw new Error("Revision start time is missing");
        const batches = probe
          .measurementBatches()
          .filter(
            (batch) => batch.revision === revision && batch.pane === "virtual",
          );
        if (batches.reduce((sum, batch) => sum + batch.labels, 0) !== labels)
          throw new Error(
            `Virtual measurement batches did not cover ${String(labels)} labels`,
          );
        const finalBatch = batches.at(-1);
        if (finalBatch === undefined)
          throw new Error("Virtual measurement batch is missing");
        const framesAfterBatch = probe
          .framesForRevision(revision)
          .filter((frame) => frame.at >= finalBatch.finishedAt);
        const stableFrameIndex = framesAfterBatch.findIndex(
          (frame, index) =>
            index > 0 &&
            frame.virtualWidth === framesAfterBatch[index - 1]?.virtualWidth,
        );
        const firstStableWidthFrame =
          stableFrameIndex < 0
            ? undefined
            : framesAfterBatch.at(stableFrameIndex);
        if (firstStableWidthFrame === undefined)
          throw new Error(
            "No stable virtual-width frames followed the measurement pass",
          );
        const allFrames = probe.framesForRevision(revision);
        const widthDecreases = allFrames.flatMap((frame, index) => {
          const previous = index === 0 ? undefined : allFrames.at(index - 1);
          return previous !== undefined &&
            frame.virtualWidth < previous.virtualWidth
            ? [
                {
                  at: frame.at,
                  from: previous.virtualWidth,
                  to: frame.virtualWidth,
                },
              ]
            : [];
        });
        const incompleteFrames = allFrames.filter(
          (frame) => frame.at < finalBatch.finishedAt,
        );
        const pendingGenerationNoShrink = incompleteFrames.every(
          (frame) => frame.virtualWidth >= widthAtRevisionStart,
        );
        const decreasesOnlyAfterFinalBatch = widthDecreases.every(
          (decrease) => decrease.at >= finalBatch.finishedAt,
        );
        const oracleWidth = expectedWidth;
        const trace = window.__taskPanelLongTaskTrace;
        trace?.entries.push(
          ...(trace.observer?.takeRecords().map((entry) => ({
            startTime: entry.startTime,
            duration: entry.duration,
            name: entry.name,
          })) ?? []),
        );
        const longTasks = (trace?.entries ?? [])
          .filter(
            (entry) =>
              entry.startTime < firstStableWidthFrame.at &&
              entry.startTime + entry.duration > revisionStartedAt,
          )
          .map((entry) => ({
            ...entry,
            endTime: entry.startTime + entry.duration,
          }));
        const batchLongTaskIntervals = batches.map((batch) => ({
          batch,
          longTasks: longTasks
            .filter(
              (entry) =>
                entry.startTime < batch.finishedAt &&
                entry.endTime > batch.startedAt,
            )
            .map((entry) => ({
              startTime: entry.startTime,
              endTime: entry.endTime,
              duration: entry.duration,
              overlapMs: Math.max(
                0,
                Math.min(entry.endTime, batch.finishedAt) -
                  Math.max(entry.startTime, batch.startedAt),
              ),
            })),
        }));
        const batchLongTaskOverlapMs = batchLongTaskIntervals.reduce(
          (total, batch) =>
            total +
            batch.longTasks.reduce(
              (overlap, entry) => overlap + entry.overlapMs,
              0,
            ),
          0,
        );
        return {
          requestedLabels: labels,
          newDistinctLabels: probe.distinctCloudLabelCount(),
          revision,
          revisionStartedAt,
          batches,
          oracleWidth,
          finalVirtualWidth: firstStableWidthFrame.virtualWidth,
          firstStableWidthFrame,
          pendingGenerationNoShrink,
          widthDecreases,
          decreasesOnlyAfterFinalBatch,
          publicationLatencyMs:
            firstStableWidthFrame.at - finalBatch.finishedAt,
          elapsedToStableWidthMs: firstStableWidthFrame.at - revisionStartedAt,
          spanTimingScope:
            "The fixture timer covers measurement-layer append through final span removal; bestKeys and React witness publication are not separately attributable. Overlapping Long Tasks capture their containing JS task.",
          longTaskObservationAvailable: trace?.available ?? false,
          longTasks,
          batchLongTaskIntervals,
          batchLongTaskOverlapMs,
        };
      },
      {
        revision: update.revision,
        labels: request.labels,
        expectedWidth: datasetOracleWidths.get(request.labels) ?? 0,
        widthAtRevisionStart: update.widthAtRevisionStart,
      },
    );
    results.push(result);
    console.warn(
      `Virtual-only ${String(request.labels)}-label measurement`,
      result,
    );
    await testInfo.attach(
      `task-panel-virtual-only-${String(request.labels)}-measurement.json`,
      {
        body: JSON.stringify(result, null, 2),
        contentType: "application/json",
      },
    );
    expectBatchSchedule(result.batches, request.labels);
    expect(result.longTaskObservationAvailable).toBe(true);
    expect(result.pendingGenerationNoShrink).toBe(true);
    await requireVirtualWitness(page, result.oracleWidth);
    expect(result.finalVirtualWidth).toBe(result.oracleWidth);
    expect(result.decreasesOnlyAfterFinalBatch).toBe(true);
  }
  console.warn("Virtual-only label measurement results", results);
});
