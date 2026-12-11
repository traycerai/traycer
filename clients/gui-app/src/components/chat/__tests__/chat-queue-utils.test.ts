import { describe, expect, it } from "vitest";
import type {
  ChatQueuedItem,
  ChatQueueState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  isWaitingPersonSend,
  queuedPromptMessageIds,
  queuePausedAfterError,
  queueWithoutPersistedPrompts,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";

const SETTINGS = {
  ultracode: false,
  harnessId: "grok" as const,
  model: "grok-4.7",
  permissionMode: "supervised" as const,
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic" as const,
  profileId: null,
};

const CONTENT = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph" as const,
      content: [{ type: "text" as const, text: "Fix the copy button" }],
    },
  ],
};

function promptItem(messageId: string): ChatQueuedItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${messageId}`,
    messageId,
    message: {
      kind: "user",
      content: CONTENT,
      browserAnnotations: [],
    },
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function commandItem(): ChatQueuedItem {
  return {
    kind: "managed-command",
    queueItemId: "queue-command",
    commandId: "command-1",
    hostId: null,
    description: "bun test",
    monitoring: true,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
  };
}

function queue(items: ReadonlyArray<ChatQueuedItem>): ChatQueueState {
  return { status: "running", items: [...items] };
}

describe("queuedPromptMessageIds", () => {
  it("names prompt rows and skips managed-command rows", () => {
    const ids = queuedPromptMessageIds([
      promptItem("message-initial"),
      commandItem(),
    ]);

    expect([...ids]).toEqual(["message-initial"]);
  });
});

describe("queueWithoutPersistedPrompts", () => {
  it("keeps a queued prompt that is not in the transcript yet", () => {
    const input = queue([promptItem("message-initial")]);

    const visible = queueWithoutPersistedPrompts(input, []);

    expect(visible).toBe(input);
  });

  it("drops a queued prompt once the transcript has that user message", () => {
    const followUp = promptItem("message-follow-up");
    const input = queue([promptItem("message-initial"), followUp]);

    const visible = queueWithoutPersistedPrompts(input, [
      { role: "user", messageId: "message-initial" },
    ]);

    expect(visible.items).toEqual([followUp]);
    expect(visible.status).toBe("running");
  });

  it("keeps a queued prompt that only matches an assistant row", () => {
    const input = queue([promptItem("message-waiting")]);

    const visible = queueWithoutPersistedPrompts(input, [
      { role: "assistant", messageId: "message-waiting" },
    ]);

    expect(visible).toBe(input);
  });

  it("leaves managed-command rows in place", () => {
    const command = commandItem();
    const input = queue([promptItem("message-sent"), command]);

    const visible = queueWithoutPersistedPrompts(input, [
      { role: "user", messageId: "message-sent" },
    ]);

    expect(visible.items).toEqual([command]);
  });

  it("keeps a paused prompt whose message is already in the transcript", () => {
    const failedStart = {
      ...promptItem("message-persisted"),
      status: "paused" as const,
    };
    const input: ChatQueueState = {
      status: "paused",
      items: [failedStart],
    };

    const visible = queueWithoutPersistedPrompts(input, [
      { role: "user", messageId: "message-persisted" },
    ]);

    expect(visible).toBe(input);
  });

  it("keeps a paused prompt beside a running queue and still hides the handoff", () => {
    const held = { ...promptItem("message-held"), status: "paused" as const };
    const handoff = promptItem("message-accepted");
    const input = queue([held, handoff]);

    const visible = queueWithoutPersistedPrompts(input, [
      { role: "user", messageId: "message-held" },
      { role: "user", messageId: "message-accepted" },
    ]);

    expect(visible.items).toEqual([held]);
    expect(visible.status).toBe("running");
  });
});

describe("queueWithoutPersistedPrompts keeps the queue's optional keys", () => {
  it("carries pausedReason through the rebuild that drops a handed-off prompt", () => {
    const held = { ...promptItem("message-held"), status: "paused" as const };
    const handoff = promptItem("message-accepted");
    const input: ChatQueueState = {
      status: "running",
      items: [held, handoff],
      pausedReason: "turn_error",
    };

    const visible = queueWithoutPersistedPrompts(input, [
      { role: "user", messageId: "message-held" },
      { role: "user", messageId: "message-accepted" },
    ]);

    expect(visible.items).toEqual([held]);
    expect(visible.pausedReason).toBe("turn_error");
  });
});

describe("queuePausedAfterError", () => {
  function paused(pausedReason: string | null): ChatQueueState {
    return { ...queue([]), status: "paused", pausedReason };
  }

  it("is true for a PAUSED queue carrying either reason that means a turn failed", () => {
    for (const pausedReason of ["turn_error", "routing"]) {
      expect(queuePausedAfterError(paused(pausedReason))).toBe(true);
    }
  });

  it.each(["running", "idle"] as const)(
    "is false for a %s queue that still carries a stale turn_error or routing reason",
    (status) => {
      for (const pausedReason of ["turn_error", "routing"]) {
        expect(
          queuePausedAfterError({ ...queue([]), status, pausedReason }),
        ).toBe(false);
      }
    },
  );

  it("is false for a paused queue with any other reason, a null reason and an absent one", () => {
    expect(queuePausedAfterError(paused("user"))).toBe(false);
    expect(queuePausedAfterError(paused("some_future_reason"))).toBe(false);
    expect(queuePausedAfterError(paused(null))).toBe(false);
    expect(queuePausedAfterError({ ...queue([]), status: "paused" })).toBe(
      false,
    );
  });
});

type PromptItem = Extract<ChatQueuedItem, { kind: "prompt" }>;

/** A person's pending prompt, changed as a case needs. */
function promptWith(
  messageId: string,
  changes: Partial<PromptItem>,
): PromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${messageId}`,
    messageId,
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
    ...changes,
  };
}

describe("isWaitingPersonSend", () => {
  function typedBy(
    messageId: string,
    changes: Partial<PromptItem>,
  ): ChatQueuedItem {
    return promptWith(messageId, changes);
  }

  it.each(["pending", "steer_requested", "steering", "fallback"] as const)(
    "is true for a person's typed message that is %s",
    (status) => {
      expect(isWaitingPersonSend(typedBy("m", { status }))).toBe(true);
    },
  );

  it("is true for a person's message waiting for a safe point in the running turn", () => {
    expect(
      isWaitingPersonSend(
        typedBy("m", {
          status: "steer_requested",
          delivery: "same_turn",
          targetTurnId: "turn-1",
        }),
      ),
    ).toBe(true);
  });

  it("is true for a fallback with a reason: it is still a person's waiting message", () => {
    expect(
      isWaitingPersonSend(
        typedBy("m", {
          status: "fallback",
          fallbackReason: "this agent cannot take a steer",
        }),
      ),
    ).toBe(true);
  });

  it.each(["paused", "injected"] as const)(
    "is false for a person's message that is %s",
    (status) => {
      expect(isWaitingPersonSend(typedBy("m", { status }))).toBe(false);
    },
  );

  it("is false for an agent's message", () => {
    expect(
      isWaitingPersonSend(
        typedBy("m", {
          sender: {
            type: "agent",
            harnessId: "claude",
            agentId: "agent-1",
            displayName: "Reviewer",
            reply: { expectsReply: false },
            inReplyTo: null,
          },
        }),
      ),
    ).toBe(false);
  });

  it("is false for a Slack message, which a person did not type here", () => {
    expect(
      isWaitingPersonSend(
        typedBy("m", {
          message: {
            kind: "slack",
            content: CONTENT,
            author: {
              displayName: "Sam",
              slackUserId: "U1",
              traycerUserId: null,
            },
            ts: "1.1",
            trigger: "mention",
            followUp: false,
            omitted: [],
          },
        }),
      ),
    ).toBe(false);
  });

  it("is false for an agent's message that carries the person's sender but not a typed payload", () => {
    expect(
      isWaitingPersonSend(
        typedBy("m", {
          message: {
            kind: "agent",
            content: CONTENT,
            fromAgentId: "agent-1",
            senderTitle: null,
            senderHarnessId: null,
            reply: { expectsReply: false },
          },
        }),
      ),
    ).toBe(false);
  });

  it("is false for a managed command", () => {
    expect(isWaitingPersonSend(commandItem())).toBe(false);
  });
});

describe("splitWaitingPersonSends", () => {
  function waitingItem(messageId: string, status: "pending" | "fallback") {
    return promptWith(messageId, { status });
  }

  const AGENT_ITEM: ChatQueuedItem = promptWith("message-from-agent", {
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Reviewer",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
  });
  const PAUSED_ITEM: ChatQueuedItem = promptWith("message-paused", {
    status: "paused",
  });
  const INJECTED_ITEM: ChatQueuedItem = promptWith("message-injected", {
    status: "injected",
  });

  it("hands the person's waiting messages to the transcript and keeps the rest in the panel", () => {
    const waiting = waitingItem("message-waiting", "pending");
    const fallback = waitingItem("message-fallback", "fallback");
    const input = queue([
      waiting,
      AGENT_ITEM,
      PAUSED_ITEM,
      commandItem(),
      INJECTED_ITEM,
      fallback,
    ]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.waiting).toEqual([waiting, fallback]);
    expect(split.panel.items).toEqual([
      AGENT_ITEM,
      PAUSED_ITEM,
      commandItem(),
      INJECTED_ITEM,
    ]);
    expect(split.panel.status).toBe(input.status);
  });

  it("keeps the whole queue, as the same object, in any other chat", () => {
    const input = queue([waitingItem("message-waiting", "pending")]);

    const split = splitWaitingPersonSends(input, false);

    expect(split.panel).toBe(input);
    expect(split.waiting).toEqual([]);
  });

  it("returns the same queue object when nothing is waiting", () => {
    const input = queue([AGENT_ITEM, PAUSED_ITEM, commandItem()]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel).toBe(input);
    expect(split.waiting).toEqual([]);
  });

  it("keeps the order the queue had", () => {
    const first = waitingItem("message-1", "pending");
    const second = waitingItem("message-2", "fallback");
    const third = waitingItem("message-3", "pending");

    const split = splitWaitingPersonSends(
      queue([first, AGENT_ITEM, second, third]),
      true,
    );

    expect(split.waiting.map((item) => item.messageId)).toEqual([
      "message-1",
      "message-2",
      "message-3",
    ]);
  });
});
