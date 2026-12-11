import { describe, expect, it } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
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

  const NOTICE_ITEM: ChatQueuedItem = promptWith("message-notice", {
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      displayName: "Traycer",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    delivery: "same_turn",
    targetTurnId: "turn-1",
  });
  const SAME_TURN_AGENT_ITEM: ChatQueuedItem = promptWith("message-same-turn", {
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-2",
      displayName: "Test runner",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    delivery: "same_turn",
    targetTurnId: "turn-1",
  });
  const PAUSED_AGENT_ITEM: ChatQueuedItem = promptWith("message-agent-paused", {
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-3",
      displayName: "Release helper",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    status: "paused",
  });

  it("hands the person's waiting messages to the transcript and keeps the rest in the panel, an agent's waiting message in neither", () => {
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

  it("returns the same queue object when it removes nothing: a command and a person's paused message", () => {
    const input = queue([PAUSED_ITEM, commandItem(), INJECTED_ITEM]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel).toBe(input);
    expect(split.waiting).toEqual([]);
  });

  it.each([
    ["an agent's next-turn message", AGENT_ITEM],
    ["an agent's same-turn message", SAME_TURN_AGENT_ITEM],
    ["Traycer's own notice", NOTICE_ITEM],
  ])(
    "leaves %s, waiting to run, in neither the transcript's list nor the panel",
    (_name, item) => {
      const split = splitWaitingPersonSends(queue([item]), true);

      expect(split.waiting).toEqual([]);
      expect(split.panel.items).toEqual([]);
    },
  );

  it("takes an agent's message out of a queue of other rows and keeps their order and the queue's status", () => {
    const input = queue([PAUSED_ITEM, AGENT_ITEM, commandItem(), NOTICE_ITEM]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([PAUSED_ITEM, commandItem()]);
    expect(split.panel.status).toBe("running");
    expect(split.waiting).toEqual([]);
  });

  it.each([
    ["an agent's next-turn message", AGENT_ITEM],
    ["an agent's same-turn message", SAME_TURN_AGENT_ITEM],
    ["Traycer's own notice", NOTICE_ITEM],
  ])(
    "keeps %s in the panel, as the same queue object, in the Detailed view and any other chat",
    (_name, item) => {
      const input = queue([item, waitingItem("message-waiting", "pending")]);

      const split = splitWaitingPersonSends(input, false);

      expect(split.panel).toBe(input);
      expect(split.panel.items).toContain(item);
      expect(split.waiting).toEqual([]);
    },
  );

  it("keeps an agent's paused message in the panel, where its Resume is", () => {
    const input = queue([PAUSED_AGENT_ITEM, AGENT_ITEM]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([PAUSED_AGENT_ITEM]);
  });

  it("keeps an agent's message held for sign-in in the panel, where its Cancel is", () => {
    const parked: ChatQueuedItem = {
      ...PAUSED_AGENT_ITEM,
      signInParked: true,
    };

    const split = splitWaitingPersonSends(queue([parked]), true);

    expect(split.panel.items).toEqual([parked]);
  });

  it("keeps an agent's message in the panel while the queue is paused, since its row is the only way to resume or stop it", () => {
    const input: ChatQueueState = {
      status: "paused",
      pausedReason: "stopped",
      items: [AGENT_ITEM, commandItem()],
    };

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel).toBe(input);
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

describe("splitWaitingPersonSends: a person's reaction", () => {
  function reactionItem(
    messageId: string,
    status: "pending" | "paused" | "fallback",
  ): ChatQueuedItem {
    return promptWith(messageId, {
      status,
      message: {
        kind: "user",
        content: personReactionContent({
          onMessageId: "record-1",
          onBlockId: "block-1",
          emoji: "👍",
        }),
        browserAnnotations: [],
      },
    });
  }

  it("goes to the transcript, not the panel, while it waits for the turn", () => {
    const reaction = reactionItem("reaction-waiting", "pending");
    const typed = promptWith("typed-paused", { status: "paused" });

    const split = splitWaitingPersonSends(queue([reaction, typed]), true);

    expect(split.waiting).toEqual([reaction]);
    expect(split.panel.items).toEqual([typed]);
  });

  it("goes to the transcript even when the queue is paused", () => {
    const paused = reactionItem("reaction-paused", "paused");

    const split = splitWaitingPersonSends(queue([paused]), true);

    expect(split.waiting).toEqual([paused]);
    expect(split.panel.items).toEqual([]);
  });

  it("leaves a queued agent prompt with reaction content in the panel", () => {
    // Paused, so the panel keeps it: an agent's delivery that runs is in
    // neither list, reaction content or not.
    const fromAgent = promptWith("reaction-from-agent", {
      status: "paused",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Reviewer",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      message: {
        kind: "user",
        content: personReactionContent({
          onMessageId: "record-1",
          onBlockId: "block-1",
          emoji: "👍",
        }),
        browserAnnotations: [],
      },
    });
    const input = queue([fromAgent]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.waiting).toEqual([]);
    expect(split.panel).toBe(input);
  });

  it("leaves a paused typed prompt in the panel, as before", () => {
    const typed = promptWith("typed-paused", { status: "paused" });
    const input = queue([typed]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.waiting).toEqual([]);
    expect(split.panel).toBe(input);
  });

  it("keeps the whole queue in the panel in any other chat", () => {
    const input = queue([reactionItem("reaction-paused", "paused")]);

    const split = splitWaitingPersonSends(input, false);

    expect(split.panel).toBe(input);
    expect(split.waiting).toEqual([]);
  });

  it("keeps the order the queue had among the waiting sends", () => {
    const first = promptWith("typed-1", { status: "pending" });
    const second = reactionItem("reaction-2", "paused");
    const third = reactionItem("reaction-3", "fallback");

    const split = splitWaitingPersonSends(queue([first, second, third]), true);

    expect(split.waiting.map((item) => item.messageId)).toEqual([
      "typed-1",
      "reaction-2",
      "reaction-3",
    ]);
  });
});
