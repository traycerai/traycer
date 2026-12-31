import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextHandoffTransition } from "@/lib/chats/next-handoff-transition";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  CHAT_ID,
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  createWaitingSendHarness,
  plainContent,
  type SentMessage,
  type WaitingSendHarness,
} from "./waiting-send-harness";

/*
 * A person's send into a bot's chat through the real session store and the
 * rows the bot's conversation and queue panel draw for it, from the send to the
 * host's answer to the stored message.
 */

function idsOf(
  harness: WaitingSendHarness,
  messageId: string,
): ReadonlyArray<string> {
  return harness
    .rows()
    .filter((row) => row.id === messageId)
    .map((row) => row.id);
}

describe("this device's queue echo of a send queued while a turn runs", () => {
  let harness: WaitingSendHarness;
  beforeEach(() => {
    harness = createWaitingSendHarness();
    harness.open(true);
  });

  it("is one row of the queue panel, and none of the transcript, from the press until its accepted record is consumed", () => {
    const sent = harness.send("while it works", "auto");
    const expectQueuedOnce = (step: string): void => {
      expect(harness.queuedMessageIds(), step).toEqual([sent.messageId]);
      expect(idsOf(harness, sent.messageId), step).toHaveLength(0);
    };
    expectQueuedOnce("pressed");

    harness.ack(sent.clientActionId, "accepted");
    expectQueuedOnce("accepted");

    // The accepted record is consumed inside `act`, so the rows read next are
    // the ones drawn after the store's update, not the last ones rendered.
    act(() => {
      harness.state().ackAcceptedAction(sent.clientActionId);
    });
    expect(
      Object.hasOwn(harness.state().acceptedActions, sent.clientActionId),
    ).toBe(false);
    expectQueuedOnce("consumed");
  });

  it("is gone when the host rejects the send", () => {
    const sent = harness.send("while it works", "auto");
    expect(harness.queuedMessageIds()).toEqual([sent.messageId]);

    harness.ack(sent.clientActionId, "rejected");
    expect(harness.queuedMessageIds()).toEqual([]);
    expect(idsOf(harness, sent.messageId)).toHaveLength(0);
  });
});

describe("a send into the running turn", () => {
  let harness: WaitingSendHarness;
  let sent: SentMessage;
  beforeEach(() => {
    harness = createWaitingSendHarness();
    harness.open(true);
    sent = harness.send("while it works", "after_safe_point");
  });

  const expectInTranscriptOnce = (step: string): void => {
    expect(idsOf(harness, sent.messageId), step).toHaveLength(1);
    expect(harness.queuedMessageIds(), step).toEqual([]);
  };
  const expectInPanelOnce = (step: string): void => {
    expect(harness.queuedMessageIds(), step).toEqual([sent.messageId]);
    expect(idsOf(harness, sent.messageId), step).toHaveLength(0);
  };
  const acceptAndConsume = (): void => {
    harness.ack(sent.clientActionId, "accepted");
    expectInTranscriptOnce("accepted");
    act(() => {
      harness.state().ackAcceptedAction(sent.clientActionId);
    });
    expectInTranscriptOnce("consumed");
  };

  it("is one transcript row, and none of the queue panel, from the press to the stored message", () => {
    expectInTranscriptOnce("pressed");
    acceptAndConsume();

    for (const status of ["pending", "steer_requested", "steering"] as const) {
      harness.queueStatus(sent.messageId, 3000, status, "same_turn");
      expectInTranscriptOnce(status);
    }

    // The host takes it off its queue a frame before it stores it.
    harness.queueRemove(sent.messageId);
    expectInTranscriptOnce("draining");

    harness.accept(sent.messageId, 4000);
    expectInTranscriptOnce("stored");
    expect(harness.statusOf(sent.messageId) ?? null).toBeNull();
  });

  it.each(["pending", "fallback"] as const)(
    "moves to the queue panel when the host holds it as next_turn %s",
    (status) => {
      expectInTranscriptOnce("pressed");
      acceptAndConsume();
      harness.queueStatus(sent.messageId, 3000, "steer_requested", "same_turn");
      expectInTranscriptOnce("steer requested");

      harness.queueStatus(sent.messageId, 3000, status, "next_turn");
      expectInPanelOnce("turned down");

      harness.queueRemove(sent.messageId);
      expectInPanelOnce("draining");

      harness.accept(sent.messageId, 4000);
      expectInTranscriptOnce("stored");
    },
  );
});

describe("an opening the client sends itself, through the handoff's consumption", () => {
  const SCOPE: InitialChatHandoffScope = {
    hostId: HOST_ID,
    userId: OWNER_ID,
    epicId: EPIC_ID,
  };
  const IDS = {
    messageId: "message-opening",
    clientActionId: "action-opening",
  };

  beforeEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });
  afterEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  it("reads Sending, then Sent, stays Sent through the consume step, and ends as one stored row with no status", () => {
    const harness = createWaitingSendHarness();
    harness.open(false);

    const handoffs = useInitialChatHandoffStore.getState();
    handoffs.register({
      ...SCOPE,
      chatId: CHAT_ID,
      content: plainContent("Deploy it"),
      settings: {
        ultracode: false,
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: IDS.messageId,
      clientActionId: IDS.clientActionId,
      createdAt: 1000,
    });
    handoffs.markChatCreated(SCOPE, CHAT_ID);
    handoffs.markWaitingChat(SCOPE);

    // The driver's send: the seeded opening, then the handoff is `sending`.
    harness.sendSeeded("Deploy it", IDS);
    handoffs.markSending(SCOPE, CHAT_ID, IDS.clientActionId, IDS.messageId);
    expect(harness.statusOf(IDS.messageId)).toBe("Sending");

    harness.ack(IDS.clientActionId, "accepted");
    expect(harness.statusOf(IDS.messageId)).toBe("Sent");

    // The driver's next step reads the accepted record and consumes it.
    const state = harness.state();
    const step = nextHandoffTransition(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE),
      {
        nodeId: CHAT_ID,
        snapshotLoaded: true,
        canAct: true,
        acceptedActions: state.acceptedActions,
        messages: state.messages,
        failedSendRestoration: state.failedSendRestoration,
        restorationHeld: false,
        deliveryMessageId: null,
        openingSettled: false,
      },
    );
    expect(step).toEqual({
      kind: "consume",
      clientActionId: IDS.clientActionId,
    });
    act(() => {
      useInitialChatHandoffStore.getState().consume(SCOPE);
      state.ackAcceptedAction(IDS.clientActionId);
    });
    expect(
      Object.hasOwn(harness.state().acceptedActions, IDS.clientActionId),
    ).toBe(false);

    expect(idsOf(harness, IDS.messageId)).toHaveLength(1);
    expect(harness.statusOf(IDS.messageId)).toBe("Sent");

    harness.accept(IDS.messageId, 4000);
    expect(idsOf(harness, IDS.messageId)).toHaveLength(1);
    expect(harness.statusOf(IDS.messageId) ?? null).toBeNull();
  });
});
