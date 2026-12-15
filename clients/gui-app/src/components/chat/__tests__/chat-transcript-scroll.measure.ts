import { Session } from "node:inspector/promises";
import type { HeapProfiler } from "node:inspector";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import * as v8 from "node:v8";
import * as vm from "node:vm";
import { cleanup } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  assistantRecord,
  opening,
} from "@/components/epic-canvas/__tests__/chat-tile-courier-reactions-fixtures";
import { windowOf } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  touchTranscriptRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";
import {
  assistantModel,
  skeletonEntry,
  userModel,
} from "./chat-turn-minimap-test-fixtures";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

const counts = vi.hoisted(() => ({ builds: 0 }));
vi.mock("@/stores/chats/transcript-list-rows", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/chats/transcript-list-rows")
    >();
  return {
    ...actual,
    transcriptListRows(input: Parameters<typeof actual.transcriptListRows>[0]) {
      counts.builds++;
      return actual.transcriptListRows(input);
    },
  };
});

// On 8ff5f179c43 with allocation sampling, 30 reports caused 30 row
// rebuilds, 31,188,264 bytes/report and a median 158.48 ms/report.
const ROWS = 47_210;
const STEPS = 30;
const BLOCK = 150;
const humans = new Set(
  Array.from({ length: 5_500 }, (_, i) => Math.floor((i * ROWS) / 5_500)),
);
const skeleton = Array.from({ length: ROWS }, (_, i) =>
  humans.has(i)
    ? skeletonEntry(`u-${i}`, "user", "Question")
    : skeletonEntry(assistantRowId(`turn-a-${i}`), "assistant", null),
);
const question = opening();
const spans = Array.from({ length: STEPS }, (_, step) => {
  const fromOrdinal = ROWS - (STEPS - step) * BLOCK;
  const entries = skeleton.slice(fromOrdinal, fromOrdinal + BLOCK);
  return {
    fromOrdinal,
    rowIds: entries.map((entry) => entry.rowId),
    messages: entries.map((entry, offset) => {
      const i = fromOrdinal + offset;
      return entry.role === "user"
        ? { ...question, messageId: entry.rowId, timestamp: i }
        : assistantRecord(`a-${i}`, i, []);
    }),
  };
});
const messages = spans.flatMap(({ rowIds, fromOrdinal }) =>
  rowIds.map((id, i) =>
    humans.has(fromOrdinal + i)
      ? userModel(id, "Question")
      : assistantModel(id, "Reply"),
  ),
);

function loaded(): TranscriptWindow {
  return windowOf({
    rowCount: ROWS,
    spans,
    skeleton,
    skeletonComplete: true,
    invalidated: false,
  });
}

function stepBack(window: TranscriptWindow, step: number): TranscriptWindow {
  const toOrdinal = ROWS - step * BLOCK;
  return touchTranscriptRange(window, {
    fromOrdinal: toOrdinal - BLOCK,
    toOrdinal,
  });
}

function bytes(node: HeapProfiler.SamplingHeapProfileNode): number {
  return node.children.reduce(
    (sum, child) => sum + bytes(child),
    node.selfSize,
  );
}

// Drive the bot view at the point where the store publishes a viewport touch.
// No ranges arrive, and the already seated message models stay the same.
it("scrolls back through 4,500 loaded bodies in a 47,210-row chat", async () => {
  installOldHistoryEnvironment();
  const session = new Session();
  const times: number[] = [];
  let window = loaded();
  try {
    const view = mount({ ...scene(null, messages), transcriptWindow: window });
    await settle();
    expect(counts.builds).toBeGreaterThan(0);
    counts.builds = 0;
    session.connect();
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: 512,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let step = 0; step < STEPS; step++) {
      const at = performance.now();
      window = stepBack(window, step);
      view.update({ transcriptWindow: window });
      times.push(performance.now() - at);
    }
    const { profile } = await session.post("HeapProfiler.stopSampling");
    const bytesPerStep = Math.round(bytes(profile.head) / STEPS);
    times.sort((a, b) => a - b);
    const medianMs = (times[STEPS / 2 - 1] + times[STEPS / 2]) / 2;
    process.stdout.write(
      `Loaded scroll, ${STEPS} updates, ${counts.builds} row rebuilds, ${medianMs.toFixed(2)} ms median, ${times.at(-1)?.toFixed(2)} ms max, ${bytesPerStep} bytes/update\n`,
    );
    expect(counts.builds).toBe(0);
    expect(bytesPerStep).toBeLessThan(5_000_000);
    expect(medianMs).toBeLessThan(60);
    expect(window.clock).toBe(1 + STEPS);
    expect(
      window.records.messages.get(spans[0].messages[0].messageId)?.touchedAt,
    ).toBe(window.clock);
  } finally {
    session.disconnect();
    cleanup();
    cleanUpOldHistoryEnvironment();
  }
}, 60_000);

function scrolled(replaced: WeakRef<TranscriptWindow>[]): TranscriptWindow {
  let window = loaded();
  for (let i = 0; i < STEPS; i++) {
    if (i > 0) replaced.push(new WeakRef(window));
    window = stepBack(window, i);
  }
  return window;
}

// A shallow copy keeps the entire live ledger but severs any association
// with an older window. Average the heap difference over independent ledgers.
it("bounds the additional ledger retained after repeated touches", async () => {
  const exposed = vm.runInNewContext("typeof gc") === "function";
  if (!exposed) v8.setFlagsFromString("--expose_gc");
  const context = vm.createContext({});
  if (!exposed) v8.setFlagsFromString("--no-expose_gc");
  const heap = (): number => {
    for (let pass = 0; pass < 4; pass++) vm.runInContext("gc()", context);
    return v8.getHeapStatistics().used_heap_size;
  };
  const replaced: WeakRef<TranscriptWindow>[] = [];
  const copies = Array.from({ length: 12 }, () => scrolled(replaced));
  // WeakRefs keep their targets alive for the rest of the creating job.
  await setImmediate();
  const before = heap();
  const retainedTouches = replaced.filter(
    (ref) => ref.deref() !== undefined,
  ).length;
  for (let i = 0; i < copies.length; i++) copies[i] = { ...copies[i] };
  const after = heap();
  const extra = Math.round((before - after) / copies.length);
  process.stdout.write(`Extra retained bytes per live window: ${extra}\n`);
  expect(retainedTouches).toBe(0);
  expect(copies.every((w) => w.records.messages.size === BLOCK * STEPS)).toBe(
    true,
  );
  expect(extra).toBeLessThan(650_000);
}, 60_000);
