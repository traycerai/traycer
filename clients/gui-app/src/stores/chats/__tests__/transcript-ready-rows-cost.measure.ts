/**
 * Cost measurement for building the bots view's row list at 47,210 rows:
 * compares main's `transcriptRowsForView` filter against `transcriptReadyStretches`
 * (with remembered hidden-row memory) at rest and while streaming.
 *
 * Run via `vitest.measurements.config.ts`. Prints one summary table and makes
 * no timing assertions.
 */
import * as v8 from "node:v8";
import * as vm from "node:vm";
import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { courierHidesUnloadedRow } from "@/components/courier/courier-transcript-projection";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  transcriptReadyStretches,
  type TranscriptReadyView,
} from "@/stores/chats/transcript-ready-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

const ROW_COUNT = 47_210;
const LOADED_TAIL = 2_000;
const LOADED_FROM = ROW_COUNT - LOADED_TAIL;
const REMEMBERED_TARGET = 10_000;
const TIMED_RUNS = 50;
const ALLOC_RUNS = 10;

interface MainTranscriptRowView {
  readonly withheldRowIds: ReadonlySet<string>;
  readonly hidesUnloadedRow: (
    entry: RowSkeletonEntry | null,
    ordinal: number,
  ) => boolean;
}

/** Main's filter copied from be50b79f0c:clients/gui-app/src/stores/chats/transcript-list-rows.ts. */
function mainTranscriptRowsForView(
  rows: readonly TranscriptListRow[],
  view: MainTranscriptRowView | null,
): readonly TranscriptListRow[] {
  if (view === null) return rows;
  const classicEnd = rows[0]?.kind === "fold" ? rows[0].ordinalEnd : 0;
  const drawsNothing = (row: TranscriptListRow): boolean =>
    row.kind === "placeholder" &&
    row.ordinal >= classicEnd &&
    (view.withheldRowIds.has(row.key) ||
      view.hidesUnloadedRow(row.entry, row.ordinal));
  return rows.some(drawsNothing)
    ? rows.filter((row) => !drawsNothing(row))
    : rows;
}

function createGcRunner(): () => void {
  const exposedBefore = vm.runInNewContext("typeof gc") === "function";
  if (!exposedBefore) v8.setFlagsFromString("--expose-gc");
  const gcContext = vm.createContext({});
  if (!exposedBefore) v8.setFlagsFromString("--no-expose-gc");
  return () => {
    vm.runInContext("gc()", gcContext);
  };
}

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * fraction) - 1),
  );
  return sorted[rank];
}

interface SyntheticChat {
  readonly window: TranscriptWindow;
  readonly drawn: readonly ChatMessage[];
  readonly withheldRowIds: ReadonlySet<string>;
  readonly initialRemembered: ReadonlyMap<number, RowSkeletonEntry>;
}

function buildSyntheticChat(): SyntheticChat {
  const skeleton: RowSkeletonEntry[] = new Array<RowSkeletonEntry>(ROW_COUNT);
  const tailRowIds: string[] = [];
  const drawn: ChatMessage[] = [];
  const withheldRowIds = new Set<string>();
  const initialRemembered = new Map<number, RowSkeletonEntry>();

  for (let ordinal = 0; ordinal < ROW_COUNT; ordinal += 1) {
    const mod = ordinal % 10;
    const rowId = `r-${String(ordinal)}`;
    const base = skeletonEntry(rowId);
    let entry: RowSkeletonEntry;
    if (mod === 0) {
      entry =
        ordinal % 20 === 0
          ? { ...base, role: "user", createdAt: ordinal + 1 }
          : { ...base, role: "assistant", createdAt: ordinal + 1 };
    } else if (mod === 1) {
      entry = {
        ...base,
        role: "user",
        sentByAgent: true,
        createdAt: ordinal + 1,
      };
    } else {
      entry = { ...base, role: "assistant", createdAt: ordinal + 1 };
    }
    skeleton[ordinal] = entry;

    if (ordinal >= LOADED_FROM) {
      tailRowIds.push(rowId);
      if (mod === 0) {
        drawn.push(
          entry.role === "user"
            ? { ...model(rowId), role: "user", content: rowId }
            : model(rowId),
        );
      } else {
        withheldRowIds.add(rowId);
      }
    }
  }

  // Remember 10,000 earlier cold hidden bot-work rows immediately before the loaded tail.
  for (
    let ordinal = LOADED_FROM - 1;
    ordinal >= 0 && initialRemembered.size < REMEMBERED_TARGET;
    ordinal -= 1
  ) {
    if (ordinal % 10 >= 2) {
      initialRemembered.set(ordinal, skeleton[ordinal]);
    }
  }

  const window = windowOf({
    rowCount: ROW_COUNT,
    spans: [span(LOADED_FROM, tailRowIds)],
    skeleton,
    skeletonComplete: true,
    invalidated: false,
  });

  return { window, drawn, withheldRowIds, initialRemembered };
}

function streamingVariant(
  base: TranscriptWindow,
  step: number,
): TranscriptWindow {
  const lastOrdinal = base.rowCount - 1;
  const lastEntry = base.skeleton[lastOrdinal];
  if (lastEntry === undefined) throw new Error("missing last skeleton entry");
  const nextSkeleton = base.skeleton.slice();
  nextSkeleton[lastOrdinal] = {
    ...lastEntry,
    bodyDigest: `d-stream-${String(step)}`,
    byteLength: lastEntry.byteLength + (step + 1) * 64,
  };
  const nextSpans = base.spans.map((held, index) =>
    index === base.spans.length - 1 ? { ...held } : held,
  );
  return {
    ...base,
    skeleton: nextSkeleton,
    spans: nextSpans,
  };
}

interface MeasurementRow {
  readonly label: string;
  readonly stepMedianMs: number;
  readonly stepP95Ms: number;
  readonly totalMedianMs: number;
  readonly totalP95Ms: number;
  readonly allocBytesPerBuild: number;
}

describe("transcriptReadyStretches vs main transcriptRowsForView cost", () => {
  it("measures step time, total time, and approximate allocation across 47,210 rows", () => {
    const chat = buildSyntheticChat();
    const runGc = createGcRunner();
    const mainView: MainTranscriptRowView = {
      withheldRowIds: chat.withheldRowIds,
      hidesUnloadedRow: (entry) =>
        entry !== null && courierHidesUnloadedRow(entry),
    };
    const readyView: TranscriptReadyView = {
      withheldRowIds: chat.withheldRowIds,
      hidesIndexedRow: courierHidesUnloadedRow,
      hasFreshBody: () => true,
      hidesByOwnBody: () => true,
    };

    // Seed our path's remembered map with one build so subsequent builds start warm.
    const seedList = transcriptListRows({
      window: chat.window,
      rendered: chat.drawn,
      splitLongTurns: false,
      oldHistory: null,
    });
    const seededMemory = transcriptReadyStretches({
      rows: seedList,
      view: readyView,
      rowCount: chat.window.rowCount,
      skeleton: chat.window.skeleton,
      remembered: chat.initialRemembered,
    }).hiddenByBody;

    const streamingWindows = Array.from(
      { length: TIMED_RUNS + ALLOC_RUNS + 2 },
      (_, step) => streamingVariant(chat.window, step),
    );

    const measure = (input: {
      readonly label: string;
      readonly windows: readonly TranscriptWindow[];
      readonly mode: "main" | "ours";
    }): MeasurementRow => {
      const { label, windows, mode } = input;
      const stepSamples: number[] = [];
      const totalSamples: number[] = [];
      let remembered = seededMemory;
      let lastCount = 0;

      const runOne = (
        window: TranscriptWindow,
      ): {
        readonly stepMs: number;
        readonly totalMs: number;
        readonly count: number;
      } => {
        const totalStart = performance.now();
        const list = transcriptListRows({
          window,
          rendered: chat.drawn,
          splitLongTurns: false,
          oldHistory: null,
        });
        const stepStart = performance.now();
        let count: number;
        if (mode === "main") {
          const shown = mainTranscriptRowsForView(list, mainView);
          count = shown.length;
        } else {
          const ready = transcriptReadyStretches({
            rows: list,
            view: readyView,
            rowCount: window.rowCount,
            skeleton: window.skeleton,
            remembered,
          });
          remembered = ready.hiddenByBody;
          count = ready.stretches[ready.stretches.length - 1].rows.length;
        }
        const end = performance.now();
        return {
          stepMs: end - stepStart,
          totalMs: end - totalStart,
          count,
        };
      };

      // Warm up once before collecting timed samples.
      runOne(windows[0]);

      for (let i = 0; i < TIMED_RUNS; i += 1) {
        const result = runOne(windows[i % windows.length]);
        stepSamples.push(result.stepMs);
        totalSamples.push(result.totalMs);
        lastCount = result.count;
      }
      expect(lastCount).toBeGreaterThan(0);

      // Approximate bytes allocated per build: force GC, run 10 builds without
      // GC between them, and divide the heapUsed delta by 10.
      runGc();
      const heapBefore = process.memoryUsage().heapUsed;
      for (let i = 0; i < ALLOC_RUNS; i += 1) {
        const result = runOne(windows[(TIMED_RUNS + i) % windows.length]);
        lastCount = result.count;
      }
      const heapAfter = process.memoryUsage().heapUsed;
      expect(lastCount).toBeGreaterThan(0);

      return {
        label,
        stepMedianMs: percentile(stepSamples, 0.5),
        stepP95Ms: percentile(stepSamples, 0.95),
        totalMedianMs: percentile(totalSamples, 0.5),
        totalP95Ms: percentile(totalSamples, 0.95),
        allocBytesPerBuild: Math.max(
          0,
          Math.round((heapAfter - heapBefore) / ALLOC_RUNS),
        ),
      };
    };

    const atRestWindows = [chat.window];
    const results: readonly MeasurementRow[] = [
      measure({
        label: "main (at rest)",
        windows: atRestWindows,
        mode: "main",
      }),
      measure({
        label: "ours (at rest)",
        windows: atRestWindows,
        mode: "ours",
      }),
      measure({
        label: "main (streaming)",
        windows: streamingWindows,
        mode: "main",
      }),
      measure({
        label: "ours (streaming)",
        windows: streamingWindows,
        mode: "ours",
      }),
    ];

    const header = [
      "case".padEnd(18),
      "step med".padStart(10),
      "step p95".padStart(10),
      "total med".padStart(11),
      "total p95".padStart(11),
      "approx alloc/build".padStart(20),
    ].join(" | ");
    const lines = [
      header,
      "-".repeat(header.length),
      ...results.map((row) =>
        [
          row.label.padEnd(18),
          `${row.stepMedianMs.toFixed(2)} ms`.padStart(10),
          `${row.stepP95Ms.toFixed(2)} ms`.padStart(10),
          `${row.totalMedianMs.toFixed(2)} ms`.padStart(11),
          `${row.totalP95Ms.toFixed(2)} ms`.padStart(11),
          `${(row.allocBytesPerBuild / 1024).toFixed(1)} KiB`.padStart(20),
        ].join(" | "),
      ),
    ];
    process.stdout.write(`\n${lines.join("\n")}\n`);
  });
});
