import { afterEach, describe, expect, it } from "vitest";
import { heldPersonReactionIds } from "@/components/courier/courier-held-reactions";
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
