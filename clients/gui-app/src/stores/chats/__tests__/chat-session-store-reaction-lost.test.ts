import { afterEach, describe, expect, it } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import { sendPlacement } from "@/stores/chats/chat-send-state";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import {
  CONTENT,
  dispatchReaction,
  OWNER_ID,
  openHarness,
  reconnectWith,
  SETTINGS,
  type Harness,
} from "./reaction-store-harness";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A person's reaction sent on a connection that died, which the host's next
 * snapshot does not show: it settles. Its pending action and row go, with the
 * turn it was waiting on, the queue place it held and the Stop it parked; the
 * person is told; the next typed send is placed as on any idle chat.
 */

const IDLE = {
  runStatus: "idle",
  turnInProgress: false,
  sendWouldQueue: false,
} as const;

const RUNNING_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: false,
  turnId: "turn-running",
  status: "running",
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  profileId: null,
  userMessageId: "someone-elses-message",
  startedAt: 5_000,
  updatedAt: 5_000,
  reasoningEffort: null,
  serviceTier: null,
};

const BUSY = {
  runStatus: "running",
  turnInProgress: true,
  sendWouldQueue: true,
  activeTurn: RUNNING_TURN,
} as const;

let harness: Harness;

afterEach(() => {
  harness.handle.dispose();
});

function state() {
  return harness.handle.store.getState();
}

function framesOf(kind: string): number {
  return harness.sent.filter((frame) => frame.kind === kind).length;
}

describe("a reaction the next connection's snapshot does not show", () => {
  it("on an idle chat, ends the turn and the Stop it held, says so once, and places the next typed send in the transcript", () => {
    harness = openHarness(IDLE);
    const reaction = dispatchReaction(harness);
    expect(state().pendingTurn?.messageId).toBe(reaction.messageId);
    state().stopTurn();
    expect(state().heldStop).not.toBeNull();

    reconnectWith(harness, IDLE);

    expect(state().pendingActions).toEqual({});
    expect(state().pendingUserMessages).toEqual([]);
    expect(state().pendingTurn).toBeNull();
    expect(state().heldStop).toBeNull();
    expect(framesOf("stop")).toBe(0);
    expect(state().failedSendRestoration).toBeNull();
    expect(
      state().errorNotices.filter(
        (notice) => notice.clientActionId === reaction.clientActionId,
      ),
    ).toMatchObject([
      {
        code: "PERSON_REACTION_NOT_CONFIRMED",
        message: "Couldn't send the reaction.",
      },
    ]);
    expect(sendPlacement(state())).toBe("transcript");
    harness.handle.store.getState().sendMessage({
      content: sendable(CONTENT),
      sender: { type: "user", userId: OWNER_ID },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: { content: CONTENT, browserAnnotations: [] },
    });
    expect(state().queue.items.some(isOptimisticQueuedItem)).toBe(false);
  });

  it("on a busy chat, takes the reaction's optimistic queue item away", () => {
    harness = openHarness(BUSY);
    dispatchReaction(harness);
    expect(state().queue.items.some(isOptimisticQueuedItem)).toBe(true);

    reconnectWith(harness, BUSY);

    expect(state().pendingActions).toEqual({});
    expect(state().queue.items.filter(isOptimisticQueuedItem)).toEqual([]);
    expect(state().pendingTurn).toBeNull();
  });
});
