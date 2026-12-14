import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dropHeldPersonReactions,
  heldPersonReactionIds,
} from "@/components/courier/courier-held-reactions";
import {
  CHAT_ID,
  CONTENT,
  dispatchReaction,
  EPIC_ID,
  emitQueue,
  openHarness,
  OWNER_ID,
  queuedPrompt,
  REACTION_CONTENT,
  type Harness,
} from "@/stores/chats/__tests__/reaction-store-harness";

/**
 * The viewer's reactions the host holds in a paused queue, which the tile
 * cancels: a reaction is never held, whatever parked it.
 */

let harness: Harness;

afterEach(() => {
  harness.handle.dispose();
});

function held(): ReadonlyArray<string> {
  return heldPersonReactionIds(harness.handle.store.getState(), OWNER_ID);
}

function reaction(
  messageId: string,
  userId: string,
  status: "pending" | "paused",
) {
  return queuedPrompt({ messageId, content: REACTION_CONTENT, userId, status });
}

describe("heldPersonReactionIds", () => {
  it("names the viewer's reaction whose queue item is paused", () => {
    harness = openHarness({});

    emitQueue(harness, "running", [reaction("r-1", OWNER_ID, "paused")]);

    expect(held()).toEqual(["queue-r-1"]);
  });

  it("names the viewer's reaction in a queue that is paused as a whole", () => {
    harness = openHarness({});

    emitQueue(harness, "paused", [reaction("r-1", OWNER_ID, "pending")]);

    expect(held()).toEqual(["queue-r-1"]);
  });

  it("names none that waits to be delivered, another person's, or a typed message", () => {
    harness = openHarness({});

    emitQueue(harness, "running", [
      reaction("waiting", OWNER_ID, "pending"),
      reaction("theirs", "someone-else", "paused"),
      queuedPrompt({
        messageId: "typed",
        content: CONTENT,
        userId: OWNER_ID,
        status: "paused",
      }),
    ]);

    expect(held()).toEqual([]);
  });

  it("names none the client has only placed locally, until the host places it", () => {
    harness = openHarness({ runStatus: "running", sendWouldQueue: true });
    dispatchReaction(harness);
    const placed = harness.handle.store.getState().queue;
    expect(placed.items).toHaveLength(1);
    harness.handle.store.setState({ queue: { ...placed, status: "paused" } });

    expect(held()).toEqual([]);
  });

  it("names none a cancel is already on its way for, or the host has accepted", () => {
    harness = openHarness({});
    emitQueue(harness, "running", [reaction("r-1", OWNER_ID, "paused")]);
    const cancel = harness.handle.store.getState().queueCancel("queue-r-1");
    expect(cancel).not.toBeNull();
    expect(held()).toEqual([]);

    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: cancel ?? "",
      action: "queueCancel",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });

    expect(held()).toEqual([]);
  });
});

describe("dropHeldPersonReactions", () => {
  function heldQueue(): void {
    emitQueue(harness, "running", [reaction("r-1", OWNER_ID, "paused")]);
  }

  function drop(
    sent: Map<string, number>,
    cancel: (queueItemId: string) => string | null,
    epochBump: number,
  ): void {
    const state = harness.handle.store.getState();
    dropHeldPersonReactions(
      { ...state, connectionEpoch: state.connectionEpoch + epochBump },
      OWNER_ID,
      sent,
      cancel,
    );
  }

  it("cancels a held reaction once on a connection, though the same paused queue comes again and the cancel was refused", () => {
    harness = openHarness({});
    heldQueue();
    const cancel = vi.fn(() => "cancel-1");
    const sent = new Map<string, number>();

    drop(sent, cancel, 0);
    heldQueue();
    drop(sent, cancel, 0);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith("queue-r-1");
  });

  it("cancels it once more on a new connection", () => {
    harness = openHarness({});
    heldQueue();
    const cancel = vi.fn(() => "cancel-1");
    const sent = new Map<string, number>();

    drop(sent, cancel, 0);
    drop(sent, cancel, 1);
    drop(sent, cancel, 1);

    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("tries again when a cancel could not be sent", () => {
    harness = openHarness({});
    heldQueue();
    const cancel = vi.fn((): string | null => null);
    const sent = new Map<string, number>();

    drop(sent, cancel, 0);
    drop(sent, cancel, 0);

    expect(cancel).toHaveBeenCalledTimes(2);
    expect(sent.size).toBe(0);
  });

  it("forgets an item that has left the queue, and cancels it again if it comes back held", () => {
    harness = openHarness({});
    heldQueue();
    const cancel = vi.fn(() => "cancel-1");
    const sent = new Map<string, number>();
    drop(sent, cancel, 0);
    expect(sent.size).toBe(1);

    emitQueue(harness, "idle", []);
    drop(sent, cancel, 0);
    expect(sent.size).toBe(0);

    heldQueue();
    drop(sent, cancel, 0);

    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("does not cancel again once a cancel that was pending has been refused", () => {
    harness = openHarness({});
    heldQueue();
    const store = harness.handle.store;
    const cancel = vi.fn((queueItemId: string) =>
      store.getState().queueCancel(queueItemId),
    );
    const sent = new Map<string, number>();

    drop(sent, cancel, 0);
    const pending = harness.sent.findLast(
      (frame) => frame.kind === "queueCancel",
    );
    if (pending?.kind !== "queueCancel") throw new Error("expected a cancel");
    // A call while that cancel is on its way: the item is no longer held.
    drop(sent, cancel, 0);
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: pending.clientActionId,
      action: "queueCancel",
      status: "rejected",
      reason: "Not allowed.",
      code: "ACTION_REJECTED",
      backgroundStopTaskIds: [],
      token: null,
    });
    expect(heldPersonReactionIds(store.getState(), OWNER_ID)).toEqual([
      "queue-r-1",
    ]);
    drop(sent, cancel, 0);

    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
