import { Session } from "node:inspector/promises";
import type { HeapProfiler } from "node:inspector";
import { describe, expect, it } from "vitest";
import {
  chunkRowSkeleton,
  SKELETON_CHUNK_MAX_BYTES,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  unplacedRowKey,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { placeChatReaderAnchor } from "../chat-reader-anchor";
import {
  computeStableTranscriptListRows,
  didTranscriptListKeySequenceChange,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
  indexTranscriptRows,
} from "../chat-stable-rows";
import {
  assistantModel,
  skeletonEntry,
  userModel,
} from "./chat-turn-minimap-test-fixtures";

// c5726a9a913 with the separate parent and timeline indexes, including
// candidate validation and committed key/kind comparison under sampling:
// scroll 41.67 ms median, 26,267,375 bytes/derive.
// open 5.34 ms median, 4,515,685 bytes/derive.
const ROWS = 47_210;
const OPEN_ROWS = 9_442;
const TAIL = 20;
const STEPS = 30;
const BLOCK = 150;
type Rows = readonly TranscriptListRow[];

const humans = new Set(
  Array.from({ length: 5_500 }, (_, i) => Math.floor((i * ROWS) / 5_500)),
);
const entries = Array.from({ length: ROWS }, (_, i) =>
  humans.has(i)
    ? skeletonEntry(`u-${i}`, "user", "Question ".repeat(18))
    : skeletonEntry(`a-${i}`, "assistant", null),
);

function placeholder(ordinal: number): TranscriptListRow {
  const entry = entries[ordinal];
  return {
    kind: "placeholder",
    key: entry.rowId,
    ordinal,
    entry,
    provenance: "index",
  };
}

function body(ordinal: number): TranscriptListRow {
  const entry = entries[ordinal];
  const model =
    entry.role === "user"
      ? userModel(entry.rowId, "Question")
      : assistantModel(entry.rowId, "Reply");
  return { kind: "hydrated", key: entry.rowId, ordinal, model, part: null };
}

function scrollSteps(initial: Rows): Rows[] {
  const steps: Rows[] = [];
  let previous = initial;
  for (let step = 0; step < STEPS; step++) {
    const next = previous.slice();
    const end = ROWS - step * BLOCK;
    for (let i = end - BLOCK; i < end; i++) next[i] = body(i);
    steps.push(next);
    previous = next;
  }
  return steps;
}

// One render for the seated tail and one per delivered prefix. Only the keys
// are under test, so construct the input arrays outside the sampled section.
function openSteps(): Rows[] {
  const chunks = chunkRowSkeleton(
    entries.slice(0, OPEN_ROWS),
    SKELETON_CHUNK_MAX_BYTES,
  );
  const initial = Array.from(
    { length: OPEN_ROWS },
    (_, ordinal): TranscriptListRow =>
      ordinal >= OPEN_ROWS - TAIL
        ? body(ordinal)
        : {
            kind: "placeholder",
            key: unplacedRowKey(ordinal),
            ordinal,
            entry: null,
            provenance: "index",
          },
  );
  return [
    initial,
    ...chunks.map((chunk) =>
      initial.map((row, ordinal) =>
        row.kind === "placeholder" &&
        ordinal < chunk.fromOrdinal + chunk.entries.length
          ? placeholder(ordinal)
          : row,
      ),
    ),
  ];
}

function bytes(node: HeapProfiler.SamplingHeapProfileNode): number {
  return node.children.reduce(
    (sum, child) => sum + bytes(child),
    node.selfSize,
  );
}

async function measure(
  label: string,
  initial: Rows,
  steps: readonly Rows[],
): Promise<{ medianMs: number; bytesPerDerive: number }> {
  let indexed = indexTranscriptRows(initial, undefined);
  let previous = computeStableTranscriptListRows(
    indexed,
    EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
  );
  let committed = previous.result;
  const session = new Session();
  session.connect();
  const times: number[] = [];
  let total = 0;
  let structuralChanges = 0;
  let positions = 0;
  try {
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: 512,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (const rows of steps) {
      const at = performance.now();
      indexed = indexTranscriptRows(rows, indexed);
      const next = computeStableTranscriptListRows(indexed, previous);
      const placed =
        initial.length === 0
          ? []
          : placeChatReaderAnchor(
              {
                generation: 1,
                reading: null,
                rows: [
                  {
                    rowId: rows[rows.length - 1].key,
                    segmentId: null,
                    screenTop: 0,
                  },
                ],
              },
              { rows, listIndex: indexed.byKey },
              [],
              true,
            );
      const visible = placed.filter(({ key }) => indexed.byKey.has(key));
      if (didTranscriptListKeySequenceChange(committed, next.result))
        structuralChanges++;
      committed = next.result;
      const key = initial.length === 0 ? rows[0].key : visible[0].key;
      positions += indexed.byKey.get(key) ?? -1;
      previous = next;
      times.push(performance.now() - at);
    }
    const { profile } = await session.post("HeapProfiler.stopSampling");
    total = bytes(profile.head);
  } finally {
    session.disconnect();
  }
  expect(structuralChanges).toBe(steps.length - (initial.length === 0 ? 1 : 0));
  expect(positions).toBe(initial.length === 0 ? 0 : steps.length * (ROWS - 1));
  times.sort((a, b) => a - b);
  const medianMs =
    (times[Math.floor((times.length - 1) / 2)] +
      times[Math.floor(times.length / 2)]) /
    2;
  const bytesPerDerive = Math.round(total / steps.length);
  process.stdout.write(
    `${label}, ${steps.length} derives, ${medianMs.toFixed(2)} ms median, ${times.at(-1)?.toFixed(2)} ms max, ${bytesPerDerive} bytes/derive\n`,
  );
  return { medianMs, bytesPerDerive };
}

describe("transcript row index allocation and time", () => {
  it("scrolls back 150 rows per window through 47,210 rows", async () => {
    const initial = entries.map((_, i) => placeholder(i));
    const metrics = await measure("scroll", initial, scrollSteps(initial));
    expect(metrics.bytesPerDerive).toBeLessThan(1_500_000);
    expect(metrics.medianMs).toBeLessThan(12);
  }, 60_000);
  it("opens 9,442 rows from a warm tail and a cold index", async () => {
    const metrics = await measure("open", [], openSteps());
    expect(metrics.bytesPerDerive).toBeLessThan(2_500_000);
    expect(metrics.medianMs).toBeLessThan(4);
  }, 60_000);
});
