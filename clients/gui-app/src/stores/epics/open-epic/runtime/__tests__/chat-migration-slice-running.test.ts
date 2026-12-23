import { describe, expect, it } from "vitest";
import type { ChatMigrationFrame } from "@traycer-clients/shared/replica-runtime/replica-events";
import {
  applyChatMigrationChange,
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationSlice,
} from "../chat-migration-slice";

// The run under way (`running`), kept beside the result and the row's last
// finished result: it is what the row and the progress window read, so a
// snapshot's short gap before its restatement never closes one or blinks the
// other.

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

const SNAPSHOT = snapshot(EMPTY_CHAT_MIGRATION_SLICE, GENERATION);
const START = frame({
  seq: 5,
  runId: 3,
  outcome: "updating",
  kindlessAreUpdating: true,
});

describe("the chat migration slice's run under way", () => {
  it("a run starting sets running, and leaves the row's last finished result alone", () => {
    const failed = applyFrame(
      SNAPSHOT,
      frame({
        seq: 1,
        runId: 2,
        outcome: "could-not-finish",
        reason: "storage",
      }),
    );

    const running = applyFrame(failed, START);

    expect(running.running?.runId).toBe(3);
    expect(running.running?.outcome).toBe("updating");
    expect(running.lastFinished?.outcome).toBe("could-not-finish");
  });

  it("a finished frame clears running and becomes the row's last finished result", () => {
    const running = applyFrame(SNAPSHOT, START);

    const finished = applyFrame(
      running,
      frame({ seq: 6, runId: 3, outcome: "done" }),
    );

    expect(finished.running).toBeNull();
    expect(finished.lastFinished?.runId).toBe(3);
    expect(finished.lastFinished?.outcome).toBe("done");
  });

  it.each(["done", "waiting-for-next-open", "could-not-finish"] as const)(
    "a %s result clears it too",
    (outcome) => {
      const running = applyFrame(SNAPSHOT, START);

      expect(
        applyFrame(running, frame({ seq: 6, runId: 3, outcome })).running,
      ).toBeNull();
    },
  );

  it("a snapshot of the same generation keeps running while its result is empty", () => {
    const running = applyFrame(SNAPSHOT, START);

    const resnapshot = snapshot(running, GENERATION);

    expect(resnapshot.result).toBeNull();
    expect(resnapshot.seq).toBeNull();
    expect(resnapshot.running).toEqual(running.running);
    expect(resnapshot.running?.runId).toBe(3);
  });

  it("the restatement that follows a snapshot of the same run keeps the same run, whatever seq it carries", () => {
    const resnapshot = snapshot(applyFrame(SNAPSHOT, START), GENERATION);

    const restated = applyFrame(resnapshot, { ...START, seq: 1 });

    expect(restated.running?.runId).toBe(3);
    expect(restated.result?.outcome).toBe("updating");
  });

  it("a snapshot of another generation drops running", () => {
    const running = applyFrame(SNAPSHOT, START);

    const other = snapshot(running, "generation-2");

    expect(other.running).toBeNull();
    expect(other.generation).toBe("generation-2");
  });

  it("a snapshot that carries no migration state drops running", () => {
    const stateless = snapshot(applyFrame(SNAPSHOT, START), null);

    expect(stateless.running).toBeNull();
  });

  it("a slice built without the field reads as no run through a snapshot", () => {
    const bare: ChatMigrationSlice = {
      generation: GENERATION,
      seq: null,
      result: null,
      lastFinished: null,
    };

    expect(snapshot(bare, GENERATION).running).toBeNull();
  });

  it("a frame of another generation, or not newer than the result held, changes nothing", () => {
    const running = applyFrame(SNAPSHOT, START);

    expect(
      applyFrame(
        running,
        frame({ generation: "generation-2", seq: 9, outcome: "done" }),
      ),
    ).toBe(running);
    expect(
      applyFrame(running, frame({ seq: 5, runId: 3, outcome: "done" })),
    ).toBe(running);
  });

  it("a newer run replaces the one under way", () => {
    const first = applyFrame(SNAPSHOT, START);

    const second = applyFrame(first, { ...START, seq: 6, runId: 4 });

    expect(second.running?.runId).toBe(4);
  });
});

describe("the runs this binding saw under way", () => {
  it("is empty before any frame", () => {
    expect([...(SNAPSHOT.seenRunning ?? [])]).toEqual([]);
  });

  it("an updating frame adds its run, once however often it is stated", () => {
    const first = applyFrame(SNAPSHOT, START);
    const again = applyFrame(first, { ...START, seq: 6 });

    expect([...(first.seenRunning ?? [])]).toEqual([3]);
    expect([...(again.seenRunning ?? [])]).toEqual([3]);
  });

  it("a result does not remove it", () => {
    const running = applyFrame(SNAPSHOT, START);

    const finished = applyFrame(
      running,
      frame({ seq: 6, runId: 3, outcome: "done" }),
    );

    expect([...(finished.seenRunning ?? [])]).toEqual([3]);
  });

  it("a run that arrives only as a result was not seen", () => {
    const finished = applyFrame(
      SNAPSHOT,
      frame({ seq: 6, runId: 3, outcome: "done" }),
    );

    expect([...(finished.seenRunning ?? [])]).toEqual([]);
  });

  it("another run's updating frame adds a second run beside the first", () => {
    const first = applyFrame(SNAPSHOT, START);

    const second = applyFrame(first, { ...START, seq: 6, runId: 4 });

    expect([...(second.seenRunning ?? [])].toSorted()).toEqual([3, 4]);
  });

  it("a snapshot of the same generation keeps them", () => {
    const running = applyFrame(SNAPSHOT, START);

    const resnapshot = snapshot(running, GENERATION);

    expect([...(resnapshot.seenRunning ?? [])]).toEqual([3]);
  });

  it("a snapshot of another generation drops them", () => {
    const running = applyFrame(SNAPSHOT, START);

    expect([...(snapshot(running, "generation-2").seenRunning ?? [])]).toEqual(
      [],
    );
    expect([...(snapshot(running, null).seenRunning ?? [])]).toEqual([]);
  });

  it("carries the host's progress with a result, and none when the host sends none", () => {
    const counted = applyFrame(SNAPSHOT, {
      ...START,
      progress: { done: 3, total: 12 },
    });
    const bare = applyFrame(SNAPSHOT, START);

    expect(counted.running?.progress).toEqual({ done: 3, total: 12 });
    expect(bare.running?.progress ?? null).toBeNull();
  });
});

describe("how many chats were updated when each run was first seen under way", () => {
  const counted = (
    done: number,
    seq: number,
    runId: number,
  ): ChatMigrationFrame =>
    ({
      ...START,
      seq,
      runId,
      progress: { done, total: 20 },
    }) satisfies ChatMigrationFrame;

  it("is empty before any frame", () => {
    expect([...(SNAPSHOT.doneWhenSeen ?? [])]).toEqual([]);
  });

  it("records the count of the run's first updating frame", () => {
    const first = applyFrame(SNAPSHOT, counted(12, 5, 3));

    expect([...(first.doneWhenSeen ?? [])]).toEqual([[3, 12]]);
  });

  it("keeps the first count when later updating frames of the run say more", () => {
    const first = applyFrame(SNAPSHOT, counted(12, 5, 3));

    const later = applyFrame(
      applyFrame(first, counted(15, 6, 3)),
      counted(19, 7, 3),
    );

    expect([...(later.doneWhenSeen ?? [])]).toEqual([[3, 12]]);
  });

  it("reads a first frame with no count as none updated", () => {
    const bare = applyFrame(SNAPSHOT, START);
    const nulled = applyFrame(SNAPSHOT, { ...START, progress: null });

    expect([...(bare.doneWhenSeen ?? [])]).toEqual([[3, 0]]);
    expect([...(nulled.doneWhenSeen ?? [])]).toEqual([[3, 0]]);
  });

  it("a result does not add or change one", () => {
    const running = applyFrame(SNAPSHOT, counted(12, 5, 3));

    const finished = applyFrame(
      running,
      frame({
        seq: 6,
        runId: 3,
        outcome: "done",
        progress: { done: 15, total: 20 },
      }),
    );
    const unseen = applyFrame(
      SNAPSHOT,
      frame({
        seq: 6,
        runId: 8,
        outcome: "done",
        progress: { done: 15, total: 20 },
      }),
    );

    expect([...(finished.doneWhenSeen ?? [])]).toEqual([[3, 12]]);
    expect([...(unseen.doneWhenSeen ?? [])]).toEqual([]);
  });

  it("each run has its own", () => {
    const first = applyFrame(SNAPSHOT, counted(12, 5, 3));

    const second = applyFrame(first, counted(15, 6, 4));

    expect([...(second.doneWhenSeen ?? [])].toSorted()).toEqual([
      [3, 12],
      [4, 15],
    ]);
  });

  it("a snapshot of the same generation keeps them", () => {
    const running = applyFrame(SNAPSHOT, counted(12, 5, 3));

    expect([...(snapshot(running, GENERATION).doneWhenSeen ?? [])]).toEqual([
      [3, 12],
    ]);
  });

  it("a snapshot of another generation drops them, and the run restated after it is first seen at its count then", () => {
    const running = applyFrame(SNAPSHOT, counted(12, 5, 3));

    const other = snapshot(running, "generation-2");
    expect([...(other.doneWhenSeen ?? [])]).toEqual([]);
    expect([...(snapshot(running, null).doneWhenSeen ?? [])]).toEqual([]);

    const restated = applyFrame(other, {
      ...counted(17, 1, 3),
      generation: "generation-2",
    });
    expect([...(restated.doneWhenSeen ?? [])]).toEqual([[3, 17]]);
  });
});
