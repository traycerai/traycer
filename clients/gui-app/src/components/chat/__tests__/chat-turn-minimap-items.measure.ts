/**
 * A BUDGET, not a benchmark: what vitest can see of how `chatTurnMinimapItems`
 * scales across a long chat when new `TranscriptWindow` objects arrive during
 * scrolling and streaming.
 *
 * Each scenario builds a 47,210-row chat (~5,500 human turns) outside the
 * profiled section and measures per-derive wall time and V8 heap allocations
 * through a single rail cache.
 */
import { Session, type HeapProfiler } from "node:inspector";
import { describe, expect, it } from "vitest";
import { ROW_SKELETON_PREVIEW_MAX_CHARS } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  chatTurnMinimapItems,
  createChatTurnMinimapItemsCache,
} from "@/components/chat/chat-turn-minimap-logic";
import {
  assistantModel,
  skeletonEntry,
  userModel,
  windowWith,
} from "@/components/chat/__tests__/chat-turn-minimap-test-fixtures";

const TOTAL_ROWS = 47_210;
const HUMAN_TURNS = 5_500;
const FAR_SCROLL_DERIVES = 30;
const FAR_SCROLL_BLOCK_ROWS = 150;
const STREAMED_REPLY_DERIVES = 10;
const STREAMED_CHUNK_CHARS = 200;

// Measured baselines on a 47,210-row / 5,500-turn chat:
// - far scroll:     branch ~1.9 ms median, ~177 KiB/derive vs main ~168 ms median, ~29,350 KiB/derive
// - streamed reply: branch ~0.7 ms median, ~0.9 KiB/derive vs main ~160 ms median, ~29,195 KiB/derive
// Budgets sit roughly 3-4x above the incremental branch (with a small floor
// above V8's 512 B sampling interval for streamed reply) and orders of
// magnitude below main.
const FAR_SCROLL_MEDIAN_BUDGET_MS = 8;
const FAR_SCROLL_KIB_BUDGET = 600;
const STREAMED_REPLY_MEDIAN_BUDGET_MS = 5;
const STREAMED_REPLY_KIB_BUDGET = 16;

interface DeriveStep {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly window: TranscriptWindow;
}

interface ScenarioMetrics {
  readonly derives: number;
  readonly medianMs: number;
  readonly maxMs: number;
  readonly kibPerDerive: number;
}

const SAMPLE_CLAUSES: ReadonlyArray<string> = [
  "Check why the transcript rail rebuilds every item when a new range arrives",
  "keep the scroll position anchored while older turns hydrate in the background",
  "verify that collapsed whitespace   and   repeated spaces stay compact in previews",
  "compare the incremental turn memory against a fresh derive on every window",
  "confirm streaming tokens on the last assistant row allocate nothing for older turns",
  "inspect how placeholder entries transition to hydrated user models near the top",
];

function humanFullText(turn: number): string {
  // Deterministic lengths across 50-400 chars with newlines and space runs.
  const targetLength = 50 + ((turn * 73) % 351);
  let text = `Turn ${String(turn)}: `;
  let clauseIndex = turn % SAMPLE_CLAUSES.length;
  while (text.length < targetLength) {
    let separator = "   ";
    if (clauseIndex % 3 === 0) {
      separator = "\n\n  ";
    } else if (clauseIndex % 2 === 0) {
      separator = "\n";
    }
    text += `${SAMPLE_CLAUSES[clauseIndex]}${separator}`;
    clauseIndex = (clauseIndex + 1) % SAMPLE_CLAUSES.length;
  }
  return text.slice(0, targetLength);
}

interface SyntheticTranscript {
  readonly baseRows: ReadonlyArray<TranscriptListRow>;
  readonly humanFullTexts: ReadonlyMap<number, string>;
}

function buildSyntheticTranscript(): SyntheticTranscript {
  const humanRowIndices = new Set<number>();
  for (let turn = 0; turn < HUMAN_TURNS; turn += 1) {
    humanRowIndices.add(Math.floor((turn * TOTAL_ROWS) / HUMAN_TURNS));
  }

  const baseRows: TranscriptListRow[] = new Array<TranscriptListRow>(
    TOTAL_ROWS,
  );
  const humanFullTexts = new Map<number, string>();
  let turnNumber = 0;

  for (let rowIndex = 0; rowIndex < TOTAL_ROWS; rowIndex += 1) {
    if (humanRowIndices.has(rowIndex)) {
      const fullText = humanFullText(turnNumber);
      const preview = fullText.slice(0, ROW_SKELETON_PREVIEW_MAX_CHARS);
      const rowId = `u-${String(rowIndex)}`;
      humanFullTexts.set(rowIndex, fullText);
      baseRows[rowIndex] = {
        kind: "placeholder",
        key: rowId,
        ordinal: rowIndex,
        entry: skeletonEntry(rowId, "user", preview),
        provenance: "index",
      };
      turnNumber += 1;
    } else {
      const rowId = `a-${String(rowIndex)}`;
      baseRows[rowIndex] = {
        kind: "placeholder",
        key: rowId,
        ordinal: rowIndex,
        entry: skeletonEntry(rowId, "assistant", null),
        provenance: "index",
      };
    }
  }

  return { baseRows, humanFullTexts };
}

function hydrateRow(
  rowIndex: number,
  humanFullTexts: ReadonlyMap<number, string>,
): TranscriptListRow {
  const fullText = humanFullTexts.get(rowIndex);
  if (fullText !== undefined) {
    const rowId = `u-${String(rowIndex)}`;
    return {
      kind: "hydrated",
      key: rowId,
      ordinal: rowIndex,
      model: userModel(rowId, fullText),
      part: null,
    };
  }
  const rowId = `a-${String(rowIndex)}`;
  return {
    kind: "hydrated",
    key: rowId,
    ordinal: rowIndex,
    model: assistantModel(rowId, `Assistant reply for row ${String(rowIndex)}`),
    part: null,
  };
}

function startHeapSampling(session: Session): Promise<void> {
  return new Promise((resolve, reject) => {
    session.post(
      "HeapProfiler.startSampling",
      {
        samplingInterval: 512,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      },
      (err) => {
        if (err !== null) {
          reject(err);
          return;
        }
        resolve();
      },
    );
  });
}

function stopHeapSampling(
  session: Session,
): Promise<HeapProfiler.SamplingHeapProfile> {
  return new Promise((resolve, reject) => {
    session.post("HeapProfiler.stopSampling", (err, result) => {
      if (err !== null) {
        reject(err);
        return;
      }
      resolve(result.profile);
    });
  });
}

function sumNodeBytes(node: HeapProfiler.SamplingHeapProfileNode): number {
  let total = node.selfSize;
  for (const child of node.children) {
    total += sumNodeBytes(child);
  }
  return total;
}

function medianOf(values: ReadonlyArray<number>): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

async function measureScenario(
  scenario: string,
  initialStep: DeriveStep,
  steps: ReadonlyArray<DeriveStep>,
): Promise<ScenarioMetrics> {
  const cache = createChatTurnMinimapItemsCache();
  // Prime the rail cache with the initial window before measuring updates.
  chatTurnMinimapItems({
    rows: initialStep.rows,
    window: initialStep.window,
    teammateChat: false,
    cache,
  });

  const durationsMs = new Float64Array(steps.length);
  const session = new Session();
  session.connect();
  let totalBytes = 0;
  try {
    await startHeapSampling(session);
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const startedAt = performance.now();
      chatTurnMinimapItems({
        rows: step.rows,
        window: step.window,
        teammateChat: false,
        cache,
      });
      durationsMs[i] = performance.now() - startedAt;
    }
    const profile = await stopHeapSampling(session);
    totalBytes = sumNodeBytes(profile.head);
  } finally {
    session.disconnect();
  }

  const timings = Array.from(durationsMs);
  const medianMs = medianOf(timings);
  const maxMs = Math.max(...timings);
  const kibPerDerive = totalBytes / steps.length / 1024;
  process.stdout.write(
    `${scenario}, ${String(steps.length)}, ${medianMs.toFixed(2)} ms, ${maxMs.toFixed(2)} ms, ${kibPerDerive.toFixed(1)} KiB allocated per derive\n`,
  );

  return { derives: steps.length, medianMs, maxMs, kibPerDerive };
}

describe("chatTurnMinimapItems scale measurement", () => {
  const { baseRows, humanFullTexts } = buildSyntheticTranscript();

  it("far scroll: hydrates 150-row blocks walking back from the end across 30 windows", async () => {
    const initialStep: DeriveStep = {
      rows: baseRows,
      window: windowWith([]),
    };
    const steps: DeriveStep[] = [];
    let currentRows = baseRows.slice();

    for (let step = 0; step < FAR_SCROLL_DERIVES; step += 1) {
      const blockEnd = TOTAL_ROWS - step * FAR_SCROLL_BLOCK_ROWS;
      const blockStart = blockEnd - FAR_SCROLL_BLOCK_ROWS;
      const nextRows = currentRows.slice();
      for (let rowIndex = blockStart; rowIndex < blockEnd; rowIndex += 1) {
        nextRows[rowIndex] = hydrateRow(rowIndex, humanFullTexts);
      }
      steps.push({ rows: nextRows, window: windowWith([]) });
      currentRows = nextRows;
    }

    const metrics = await measureScenario("far scroll", initialStep, steps);

    expect(metrics.medianMs).toBeLessThan(FAR_SCROLL_MEDIAN_BUDGET_MS);
    expect(metrics.kibPerDerive).toBeLessThan(FAR_SCROLL_KIB_BUDGET);
  }, 60_000);

  it("streamed reply: grows only the last assistant row across 10 windows", async () => {
    const lastIndex = TOTAL_ROWS - 1;
    const lastRowId = `a-${String(lastIndex)}`;
    const chunk = "streamed assistant token chunk "
      .repeat(7)
      .slice(0, STREAMED_CHUNK_CHARS);

    const initialRows = baseRows.slice();
    let replyText = "Initial assistant reply.";
    initialRows[lastIndex] = {
      kind: "hydrated",
      key: lastRowId,
      ordinal: lastIndex,
      model: assistantModel(lastRowId, replyText),
      part: null,
    };
    const initialStep: DeriveStep = {
      rows: initialRows,
      window: windowWith([]),
    };

    const steps: DeriveStep[] = [];
    for (let step = 0; step < STREAMED_REPLY_DERIVES; step += 1) {
      replyText += chunk;
      const nextRows = initialRows.slice();
      nextRows[lastIndex] = {
        kind: "hydrated",
        key: lastRowId,
        ordinal: lastIndex,
        model: assistantModel(lastRowId, replyText),
        part: null,
      };
      steps.push({ rows: nextRows, window: windowWith([]) });
    }

    const metrics = await measureScenario("streamed reply", initialStep, steps);

    expect(metrics.medianMs).toBeLessThan(STREAMED_REPLY_MEDIAN_BUDGET_MS);
    expect(metrics.kibPerDerive).toBeLessThan(STREAMED_REPLY_KIB_BUDGET);
  }, 60_000);
});
