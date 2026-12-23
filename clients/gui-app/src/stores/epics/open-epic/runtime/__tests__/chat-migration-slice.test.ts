import { describe, expect, it } from "vitest";
import type { ChatMigrationFrame } from "@traycer-clients/shared/replica-runtime/replica-events";
import {
  applyChatMigrationChange,
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationSlice,
} from "../chat-migration-slice";

const GENERATION = "generation-1";

function frame(overrides: Partial<ChatMigrationFrame>): ChatMigrationFrame {
  return {
    generation: GENERATION,
    seq: 1,
    runId: 1,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    ...overrides,
  };
}

function snapshot(
  slice: ChatMigrationSlice,
  generation: string | null,
): ChatMigrationSlice {
  return applyChatMigrationChange(slice, { kind: "snapshot", generation });
}

function applyFrame(
  slice: ChatMigrationSlice,
  result: ChatMigrationFrame,
): ChatMigrationSlice {
  return applyChatMigrationChange(slice, { kind: "result", frame: result });
}

function applied(
  slice: ChatMigrationSlice,
  frames: readonly ChatMigrationFrame[],
): ChatMigrationSlice {
  return frames.reduce(applyFrame, slice);
}

const SNAPSHOT = snapshot(EMPTY_CHAT_MIGRATION_SLICE, GENERATION);

describe("the chat migration slice", () => {
  it("takes no frame before a snapshot, under a snapshot with no migration state, or of another generation", () => {
    const result = frame({});

    expect(applyFrame(EMPTY_CHAT_MIGRATION_SLICE, result)).toBe(
      EMPTY_CHAT_MIGRATION_SLICE,
    );
    const stateless = snapshot(EMPTY_CHAT_MIGRATION_SLICE, null);
    expect(applyFrame(stateless, result)).toBe(stateless);
    expect(applyFrame(SNAPSHOT, frame({ generation: "generation-2" }))).toBe(
      SNAPSHOT,
    );
  });

  it("a run's result replaces its start, and a start delayed past the result is dropped", () => {
    const start = frame({
      seq: 5,
      runId: 3,
      outcome: "updating",
      kindlessAreUpdating: true,
    });
    const done = frame({ seq: 6, runId: 3, outcome: "done" });

    const slice = applied(SNAPSHOT, [start, done, start]);

    expect(slice.seq).toBe(6);
    expect(slice.result?.outcome).toBe("done");
    expect(slice.result?.kindlessAreUpdating).toBe(false);
  });

  it("an equal seq does not replace the result it names", () => {
    const first = frame({ seq: 2, outcome: "waiting-for-next-open" });

    const slice = applied(SNAPSHOT, [first, frame({ seq: 2 })]);

    expect(slice.result?.outcome).toBe("waiting-for-next-open");
  });

  it("a run starting keeps the last finished result for the row, and the next finished one replaces it", () => {
    const failed = frame({
      seq: 1,
      runId: 1,
      outcome: "could-not-finish",
      reason: "storage",
    });
    const retrying = frame({ seq: 2, runId: 2, outcome: "updating" });

    const running = applied(SNAPSHOT, [failed, retrying]);
    expect(running.result?.outcome).toBe("updating");
    expect(running.lastFinished?.reason).toBe("storage");

    const finished = applyFrame(
      running,
      frame({ seq: 3, runId: 2, outcome: "done" }),
    );
    expect(finished.lastFinished?.outcome).toBe("done");
  });

  it("a snapshot on the same binding empties the result, keeps the row's result through an updating restatement, and the empty payload replaces it", () => {
    const waiting = applied(SNAPSHOT, [
      frame({ seq: 4, outcome: "waiting-for-next-open" }),
    ]);

    const resnapshot = snapshot(waiting, GENERATION);
    expect(resnapshot.result).toBeNull();
    expect(resnapshot.seq).toBeNull();

    // The restatement's seq is the host's current one, whatever this slice held.
    const restatedRunning = applyFrame(
      resnapshot,
      frame({ seq: 1, runId: 2, outcome: "updating" }),
    );
    expect(restatedRunning.lastFinished?.outcome).toBe("waiting-for-next-open");

    const restatedEmpty = applyFrame(
      snapshot(restatedRunning, GENERATION),
      frame({ seq: 1, runId: 0 }),
    );
    expect(restatedEmpty.lastFinished).toEqual(restatedEmpty.result);
    expect(restatedEmpty.lastFinished?.runId).toBe(0);
  });
});
