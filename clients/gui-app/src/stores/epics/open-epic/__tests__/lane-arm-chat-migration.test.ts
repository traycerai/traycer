/**
 * The chat migration's state through the lane arm: `chatMigrationResult`
 * frames on `epic.status.subscribe@1.3` into the store's `chatMigration`
 * slice, and the chat migration's Try again (`epic.retryChatMigration`) with
 * its pending state, across the status lane's bindings.
 */
import { describe, expect, it } from "vitest";
import type { RetryChatMigrationResponse } from "@traycer/protocol/host/epic/lane-unaries";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  EDITOR_OF_LIVE_TASK,
  openLaneRig,
  type LaneRig,
} from "../test-support/lane-arm-rig";

type ChatMigrationResultFrame = Extract<
  EpicStatusTransitionFrame,
  { readonly kind: "chatMigrationResult" }
>;

function result(
  overrides: Partial<ChatMigrationResultFrame>,
): ChatMigrationResultFrame {
  return {
    kind: "chatMigrationResult",
    authorityEpoch: "epoch-1",
    generation: "generation-1",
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
    hasBinaryPayload: false,
    ...overrides,
  };
}

const STARTED: RetryChatMigrationResponse = {
  generation: "generation-1",
  runId: 2,
  joined: false,
};

/** Each Try again the host was asked for, answered when the test says. */
interface HeldRetries {
  readonly calls: () => number;
  readonly answer: (
    index: number,
    outcome: RetryChatMigrationResponse | Error,
  ) => void;
}

function openRig(): { readonly rig: LaneRig; readonly retries: HeldRetries } {
  const settlers: Array<(outcome: RetryChatMigrationResponse | Error) => void> =
    [];
  const rig = openLaneRig({
    unaries: {
      ...absentLaneUnaries(),
      retryChatMigration: () =>
        new Promise<RetryChatMigrationResponse>((resolve, reject) => {
          settlers.push((outcome) => {
            if (outcome instanceof Error) reject(outcome);
            else resolve(outcome);
          });
        }),
    },
  });
  return {
    rig,
    retries: {
      calls: () => settlers.length,
      answer: (index, outcome) => {
        settlers[index](outcome);
      },
    },
  };
}

async function opened(rig: LaneRig): Promise<void> {
  rig.openLaneSockets();
  rig.deliverChatMigrationSnapshot("epoch-1", "generation-1");
  rig.deliverStateSnapshot("epoch-1", "cold", 1);
  await rig.handle.flush();
}

function chatMigrationOf(rig: LaneRig) {
  return rig.handle.store.getState().chatMigration;
}

describe("the chat migration on the lane arm", () => {
  it("a status snapshot empties the result and its restatement sets it; within the snapshot only a newer seq of its generation replaces it", async () => {
    const { rig } = openRig();
    await opened(rig);
    expect(chatMigrationOf(rig).result).toBeNull();

    rig.deliverStatusTransition(
      result({ seq: 3, outcome: "waiting-for-next-open" }),
    );
    rig.deliverStatusTransition(result({ seq: 3, outcome: "done" }));
    rig.deliverStatusTransition(
      result({ generation: "generation-0", seq: 9, outcome: "done" }),
    );
    await rig.handle.flush();
    expect(chatMigrationOf(rig).result?.outcome).toBe("waiting-for-next-open");

    rig.deliverStatusTransition(
      result({ seq: 4, runId: 2, outcome: "updating" }),
    );
    await rig.handle.flush();
    expect(chatMigrationOf(rig).result?.outcome).toBe("updating");
    expect(chatMigrationOf(rig).lastFinished?.outcome).toBe(
      "waiting-for-next-open",
    );

    // A fresh snapshot on the same binding keeps the row's result.
    rig.deliverChatMigrationSnapshot("epoch-1", "generation-1");
    await rig.handle.flush();
    expect(chatMigrationOf(rig).result).toBeNull();
    expect(chatMigrationOf(rig).lastFinished?.outcome).toBe(
      "waiting-for-next-open",
    );
  });

  it("under a status snapshot with no migration generation no result applies", async () => {
    const { rig } = openRig();
    rig.openLaneSockets();
    rig.deliverStatusSnapshot("epoch-1", EDITOR_OF_LIVE_TASK);
    rig.deliverStateSnapshot("epoch-1", "cold", 1);
    rig.deliverStatusTransition(
      result({ seq: 1, outcome: "could-not-finish" }),
    );
    await rig.handle.flush();

    expect(chatMigrationOf(rig).result).toBeNull();
    expect(chatMigrationOf(rig).lastFinished).toBeNull();
  });

  it("Try again is pending until the host answers, whatever it answers, and the answer leaves the result as the lane says", async () => {
    const { rig, retries } = openRig();
    await opened(rig);
    rig.deliverStatusTransition(
      result({ seq: 1, outcome: "could-not-finish", reason: "storage" }),
    );
    await rig.handle.flush();

    rig.handle.store.getState().retryChatMigration();
    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    expect(retries.calls()).toBe(1);
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);

    retries.answer(0, STARTED);
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);
    expect(chatMigrationOf(rig).lastFinished?.reason).toBe("storage");

    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    retries.answer(1, new Error("the host does not serve this method"));
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);
  });

  it("a reconnect drops the row and a pending Try again, and the new subscription's restatement draws the row", async () => {
    const { rig } = openRig();
    await opened(rig);
    rig.deliverStatusTransition(
      result({ seq: 1, outcome: "waiting-for-next-open" }),
    );
    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);

    rig.reconnectStatusLane();
    await rig.handle.flush();
    expect(chatMigrationOf(rig).lastFinished).toBeNull();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);

    rig.deliverChatMigrationSnapshot("epoch-1", "generation-1");
    rig.deliverStatusTransition(
      result({ seq: 2, outcome: "waiting-for-next-open" }),
    );
    await rig.handle.flush();
    expect(chatMigrationOf(rig).lastFinished?.outcome).toBe(
      "waiting-for-next-open",
    );
  });

  it("the status socket dropping clears the reasons, the row and a pending Try again at once, before anything reopens", async () => {
    const { rig, retries } = openRig();
    await opened(rig);
    rig.deliverStatusTransition(
      result({
        seq: 1,
        outcome: "done",
        uncheckedChatIds: [
          { ownerUserId: "owner-1", chatId: "chat-1", reason: "no-evidence" },
        ],
        counts: { labelled: 1, unchecked: 1, setAside: 0, waiting: 0 },
      }),
    );
    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);

    rig.dropStatusLane();
    await rig.handle.flush();

    expect(chatMigrationOf(rig).result).toBeNull();
    expect(chatMigrationOf(rig).lastFinished).toBeNull();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);
    retries.answer(0, STARTED);
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);
  });

  it("a held status session that resumes keeps the reasons and the row with no frame between, takes its next result, and the press the hold ended ends no later press", async () => {
    const { rig, retries } = openRig();
    await opened(rig);
    rig.deliverStatusTransition(
      result({
        seq: 1,
        outcome: "done",
        uncheckedChatIds: [
          { ownerUserId: "owner-1", chatId: "chat-1", reason: "no-evidence" },
        ],
        counts: { labelled: 1, unchecked: 1, setAside: 0, waiting: 0 },
      }),
    );
    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);

    rig.holdStatusLane();
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);
    rig.resumeStatusLane();
    await rig.handle.flush();

    expect(chatMigrationOf(rig).result?.uncheckedChatIds).toEqual([
      { ownerUserId: "owner-1", chatId: "chat-1", reason: "no-evidence" },
    ]);
    expect(chatMigrationOf(rig).lastFinished?.counts.unchecked).toBe(1);
    rig.deliverStatusTransition(
      result({ seq: 2, outcome: "could-not-finish", reason: "storage" }),
    );
    await rig.handle.flush();
    expect(chatMigrationOf(rig).lastFinished?.reason).toBe("storage");

    // The press the hold ended may still be answered; that ends no later press.
    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    expect(retries.calls()).toBe(2);
    retries.answer(0, new Error("timed out"));
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);
    retries.answer(1, STARTED);
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);
  });

  it("a held status session that is then lost drops the reasons and the row", async () => {
    const { rig } = openRig();
    await opened(rig);
    rig.deliverStatusTransition(
      result({
        seq: 1,
        outcome: "waiting-for-next-open",
        kindlessAreUpdating: true,
      }),
    );
    rig.holdStatusLane();
    await rig.handle.flush();
    expect(chatMigrationOf(rig).lastFinished?.outcome).toBe(
      "waiting-for-next-open",
    );

    rig.dropStatusLane();
    await rig.handle.flush();

    expect(chatMigrationOf(rig).result).toBeNull();
    expect(chatMigrationOf(rig).lastFinished).toBeNull();
  });

  it("an in-band authority replacement drops the row and a pending Try again at once; the old answer ends nothing on the new binding", async () => {
    const { rig, retries } = openRig();
    await opened(rig);
    rig.deliverStatusTransition(
      result({ seq: 1, outcome: "could-not-finish", reason: "storage" }),
    );
    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);

    rig.deliverChatMigrationSnapshot("epoch-2", "generation-2");
    rig.deliverStateSnapshot("epoch-2", "authorityEpochChanged", 1);
    await rig.handle.flush();
    expect(chatMigrationOf(rig).lastFinished).toBeNull();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);

    rig.deliverStatusTransition(
      result({
        authorityEpoch: "epoch-2",
        generation: "generation-2",
        seq: 1,
        outcome: "done",
        counts: { labelled: 2, unchecked: 1, setAside: 0, waiting: 0 },
      }),
    );
    rig.handle.store.getState().retryChatMigration();
    await rig.handle.flush();
    expect(chatMigrationOf(rig).lastFinished?.counts.unchecked).toBe(1);
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);

    retries.answer(0, STARTED);
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(true);

    retries.answer(1, { ...STARTED, generation: "generation-2" });
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigrationRetryPending).toBe(false);
  });
});
