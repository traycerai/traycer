import { describe, expect, it } from "vitest";
import {
  outsideRow,
  priya,
  DAY_ONE,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type {
  ChatQueuedItem,
  ChatQueueState,
  OpenChatQueuedItem,
  OpenChatQueueState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  appendOptimisticQueuedItem,
  mergeQueueWithOptimisticQueuedItems,
  optimisticQueuedItemId,
} from "@/stores/chats/optimistic-queue";
import { drainingQueuePrompt } from "@/lib/chat/draining-queue-item";
import {
  isWaitingPersonSend,
  localSendHiddenPromptIds,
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

function commandWith(
  delivery: "same_turn" | "next_turn",
  status: "pending" | "steering" | "paused",
): ChatQueuedItem {
  return { ...commandItem(), delivery, status };
}

function queue(items: ReadonlyArray<OpenChatQueuedItem>): OpenChatQueueState {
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

describe("localSendHiddenPromptIds", () => {
  it("includes raw queue items, items a pending cancel would hide, and draining copies", () => {
    const raw = promptItem("message-raw");
    const pendingCancel = promptItem("message-canceling");
    const draining = drainingQueuePrompt(promptWith("message-draining", {}));

    const ids = localSendHiddenPromptIds({
      queue: { status: "running", items: [raw, pendingCancel, commandItem()] },
      drainingQueueItems: [draining],
    });

    expect(ids).toEqual(
      new Set(["message-raw", "message-canceling", "message-draining"]),
    );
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
  function paused(pausedReason: string | null): OpenChatQueueState {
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

  it.each([
    "pending",
    "steer_requested",
    "steering",
    "injected",
    "fallback",
  ] as const)("is true for a person's typed message that is %s", (status) => {
    expect(isWaitingPersonSend(typedBy("m", { status }))).toBe(true);
  });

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

  it("is true for a person's message that is paused", () => {
    expect(isWaitingPersonSend(typedBy("m", { status: "paused" }))).toBe(true);
  });

  it("is true for a person's message draining into its turn, though its last status was paused", () => {
    expect(
      isWaitingPersonSend(
        drainingQueuePrompt(promptWith("m", { status: "paused" })),
      ),
    ).toBe(true);
  });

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

  const AGENT_SENDER: PromptItem["sender"] = {
    type: "agent",
    harnessId: "claude",
    agentId: "agent-1",
    displayName: "Reviewer",
    reply: { expectsReply: false },
    inReplyTo: null,
  };
  const NOTICE_SENDER: PromptItem["sender"] = {
    type: "agent",
    harnessId: "claude",
    agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
    displayName: "Traycer",
    reply: { expectsReply: false },
    inReplyTo: null,
  };
  const AGENT_ITEM: ChatQueuedItem = promptWith("message-from-agent", {
    sender: AGENT_SENDER,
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

  it.each([
    ["same_turn", "pending", "transcript"],
    ["same_turn", "steer_requested", "transcript"],
    ["same_turn", "steering", "transcript"],
    ["same_turn", "injected", "transcript"],
    ["same_turn", "fallback", "transcript"],
    ["same_turn", "paused", "panel"],
    ["next_turn", "pending", "panel"],
    ["next_turn", "steer_requested", "transcript"],
    ["next_turn", "steering", "transcript"],
    ["next_turn", "injected", "transcript"],
    ["next_turn", "fallback", "panel"],
    ["next_turn", "paused", "panel"],
  ] as const)(
    "draws a person's %s message that is %s in the %s of a focused conversation",
    (delivery, status, place) => {
      const item = promptWith("m", { delivery, status });

      const split = splitWaitingPersonSends(queue([item]), true);

      expect(split.waiting).toEqual(place === "transcript" ? [item] : []);
      expect(split.panel.items).toEqual(place === "panel" ? [item] : []);
    },
  );

  it("draws this device's echo of a steer in the transcript, also while the queue is paused", () => {
    const echo = promptWith("m-echo", {
      queueItemId: optimisticQueuedItemId("action-echo"),
      delivery: "same_turn",
    });
    const paused = appendOptimisticQueuedItem(
      { status: "paused", pausedReason: "stopped", items: [] },
      echo,
    );

    const split = splitWaitingPersonSends(paused, true);

    expect(split.waiting).toEqual([echo]);
    expect(split.panel.items).toEqual([]);
  });

  it.each([
    ["pending", "panel"],
    ["fallback", "panel"],
    ["steer_requested", "transcript"],
    ["steering", "transcript"],
    ["injected", "transcript"],
  ] as const)(
    "draws a same-turn message that is %s in the %s of a focused conversation while the queue is paused",
    (status, place) => {
      const item = promptWith("m", { delivery: "same_turn", status });

      const split = splitWaitingPersonSends(
        { status: "paused", pausedReason: "stopped", items: [item] },
        true,
      );

      expect(split.waiting).toEqual(place === "transcript" ? [item] : []);
      expect(split.panel.items).toEqual(place === "panel" ? [item] : []);
    },
  );

  it("keeps a steer draining into its turn in the transcript", () => {
    const draining = drainingQueuePrompt(
      promptWith("m-draining", { delivery: "same_turn", status: "steering" }),
    );

    const split = splitWaitingPersonSends(queue([draining]), true);

    expect(split.waiting).toEqual([draining]);
    expect(split.panel.items).toEqual([]);
  });

  it("lists queued and paused typed sends in the focused panel, and hands a steered one to the transcript", () => {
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

    expect(split.panel.items).toEqual([waiting, PAUSED_ITEM, fallback]);
    expect(split.waiting).toEqual([INJECTED_ITEM]);
    expect(split.panel.status).toBe(input.status);
  });

  it("keeps the whole queue, as the same object, in any other chat", () => {
    const input = queue([waitingItem("message-waiting", "pending")]);

    const split = splitWaitingPersonSends(input, false);

    expect(split.panel).toBe(input);
    expect(split.waiting).toEqual([]);
  });

  it("keeps a queue of typed sends alone as the same object in the focused panel", () => {
    const input = queue([PAUSED_ITEM]);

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

  it("preserves human send order in both the panel and the transcript of a mixed queue", () => {
    const steering = promptWith("message-steering", {
      delivery: "same_turn",
      status: "steering",
    });
    const pending = waitingItem("message-pending", "pending");
    const input = queue([
      PAUSED_ITEM,
      AGENT_ITEM,
      INJECTED_ITEM,
      pending,
      NOTICE_ITEM,
      steering,
    ]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([PAUSED_ITEM, pending]);
    expect(split.panel.status).toBe("running");
    expect(split.waiting).toEqual([INJECTED_ITEM, steering]);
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

  const SYSTEM_DELIVERIES: ReadonlyArray<readonly [string, ChatQueuedItem]> = [
    ["a same-turn pending shell output", commandWith("same_turn", "pending")],
    ["a same-turn steering shell output", commandWith("same_turn", "steering")],
    ["a next-turn pending shell output", commandWith("next_turn", "pending")],
    ["a next-turn steering shell output", commandWith("next_turn", "steering")],
    [
      "a port-forward notice",
      {
        kind: "port-forward",
        queueItemId: "queue-port-forward",
        forwardId: "forward-1",
        description: "8080 to laptop:8080",
        delivery: "next_turn",
        targetTurnId: null,
        status: "pending",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    [
      "a retired notification digest",
      {
        kind: "notification-digest",
        queueItemId: "queue-digest",
        description: "Notification digest",
        delivery: "next_turn",
        targetTurnId: null,
        status: "pending",
        createdAt: 1,
        updatedAt: 1,
        window: { fromVersion: 0, throughVersion: 1, from: null, through: 1 },
        attention: [],
        recent: null,
        truncated: false,
      },
    ],
  ];

  it.each(SYSTEM_DELIVERIES)(
    "leaves %s, waiting to run, in neither the transcript's list nor the panel",
    (_name, item) => {
      const split = splitWaitingPersonSends(queue([item]), true);

      expect(split.waiting).toEqual([]);
      expect(split.panel.items).toEqual([]);
    },
  );

  it.each(SYSTEM_DELIVERIES)(
    "keeps %s in the panel, as the same queue object, in the Detailed view",
    (_name, item) => {
      const input = queue([item]);

      const split = splitWaitingPersonSends(input, false);

      expect(split.panel).toBe(input);
      expect(split.waiting).toEqual([]);
    },
  );

  it("hides paused shell output in a running queue", () => {
    const pausedCommand = commandWith("next_turn", "paused");

    const split = splitWaitingPersonSends(
      queue([pausedCommand, commandItem()]),
      true,
    );

    expect(split.panel.items).toEqual([]);
  });

  it("hides pending shell output in a paused queue", () => {
    const input: ChatQueueState = {
      status: "paused",
      pausedReason: "stopped",
      items: [commandItem()],
    };

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([]);
    expect(split.waiting).toEqual([]);
  });

  it("shows only the typed send in a mixed conversation", () => {
    const waiting = waitingItem("message-waiting", "pending");
    const input = queue([
      waiting,
      commandItem(),
      AGENT_ITEM,
      commandWith("same_turn", "paused"),
    ]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([waiting]);
    expect(split.waiting).toEqual([]);
  });

  const SLACK_MESSAGE: PromptItem["message"] = {
    kind: "slack",
    content: CONTENT,
    author: { displayName: "Sam", slackUserId: "U1", traycerUserId: null },
    ts: "1.1",
    trigger: "mention",
    followUp: false,
    omitted: [],
  };
  const AGENT_PAYLOAD_MESSAGE: PromptItem["message"] = {
    kind: "agent",
    content: CONTENT,
    fromAgentId: "agent-1",
    senderTitle: null,
    senderHarnessId: null,
    reply: { expectsReply: false },
  };
  const PROMPT_STATUSES = [
    "pending",
    "steer_requested",
    "steering",
    "injected",
    "fallback",
  ] as const;
  const PERSON_ITEMS: ReadonlyArray<OpenChatQueuedItem> = [
    ...PROMPT_STATUSES.map((status) => promptWith("m", { status })),
    drainingQueuePrompt(promptWith("m", { status: "paused" })),
  ];
  const OTHER_ITEMS: ReadonlyArray<readonly [string, OpenChatQueuedItem]> = [
    ...PROMPT_STATUSES.flatMap(
      (status): Array<[string, OpenChatQueuedItem]> => [
        [
          `a Slack ${status} message`,
          promptWith("m", { status, message: SLACK_MESSAGE }),
        ],
        [
          `an agent-payload ${status} message from a person`,
          promptWith("m", { status, message: AGENT_PAYLOAD_MESSAGE }),
        ],
        [
          `an agent's ${status} message`,
          promptWith("m", { status, sender: AGENT_SENDER }),
        ],
        [
          `Traycer's ${status} notice`,
          promptWith("m", { status, sender: NOTICE_SENDER }),
        ],
      ],
    ),
    ...SYSTEM_DELIVERIES,
  ];

  it.each(["running", "idle"] as const)(
    "draws only a person's message, whatever its status, in a focused %s queue",
    (status) => {
      for (const [name, item] of OTHER_ITEMS) {
        const split = splitWaitingPersonSends({ status, items: [item] }, true);

        expect(split.panel.items, name).toEqual([]);
        expect(split.waiting, name).toEqual([]);
      }
      const split = splitWaitingPersonSends(
        { status, items: [...PERSON_ITEMS] },
        true,
      );
      expect(split.panel.items.length + split.waiting.length).toBe(
        PERSON_ITEMS.length,
      );
      expect(new Set([...split.panel.items, ...split.waiting])).toEqual(
        new Set(PERSON_ITEMS),
      );
    },
  );

  it("keeps every one of them, as the same queue object, in the Detailed view", () => {
    const input = queue([
      ...PERSON_ITEMS,
      ...OTHER_ITEMS.map(([, item]) => item),
    ]);

    const split = splitWaitingPersonSends(input, false);

    expect(split.panel).toBe(input);
    expect(split.waiting).toEqual([]);
  });

  it("keeps paused and draining sends together in a running queue", () => {
    const draining = drainingQueuePrompt(
      promptWith("m-draining", { status: "paused" }),
    );
    const input = queue([
      PAUSED_ITEM,
      draining,
      PAUSED_AGENT_ITEM,
      waitingItem("m-pending", "pending"),
    ]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.waiting).toEqual([]);
    expect(split.panel.items).toEqual([
      PAUSED_ITEM,
      draining,
      waitingItem("m-pending", "pending"),
    ]);
  });

  it("keeps human sends in order even in a paused queue", () => {
    const draining = drainingQueuePrompt(
      promptWith("m-draining", { status: "paused" }),
    );
    const pending = waitingItem("m-pending", "pending");
    const input: OpenChatQueueState = {
      status: "paused",
      pausedReason: "stopped",
      items: [pending, PAUSED_ITEM, AGENT_ITEM, draining],
    };

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([pending, PAUSED_ITEM, draining]);
    expect(split.waiting).toEqual([]);
  });

  it("keeps an optimistic send in the panel of a paused queue, across an idle host update", () => {
    const pausedShell = commandWith("same_turn", "paused");
    const optimistic = promptWith("m-optimistic", {
      queueItemId: optimisticQueuedItemId("action-opt"),
      status: "pending",
    });
    const afterAppend = appendOptimisticQueuedItem(
      { status: "paused", pausedReason: "stopped", items: [pausedShell] },
      optimistic,
    );

    const appended = splitWaitingPersonSends(afterAppend, true);

    expect(appended.panel.items).toEqual([optimistic]);
    expect(appended.waiting).toEqual([]);

    const afterIdleMerge = mergeQueueWithOptimisticQueuedItems(
      { status: "idle", items: [] },
      afterAppend,
      new Set(["action-opt"]),
    );

    expect(afterIdleMerge.status).toBe("paused");
    const merged = splitWaitingPersonSends(afterIdleMerge, true);
    expect(merged.panel.items).toEqual([optimistic]);
    expect(merged.waiting).toEqual([]);

    const detailed = splitWaitingPersonSends(afterIdleMerge, false);
    expect(detailed.panel).toBe(afterIdleMerge);
    expect(detailed.waiting).toEqual([]);
  });

  it("hides paused agent messages in focused view", () => {
    const input = queue([PAUSED_AGENT_ITEM, AGENT_ITEM]);

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([]);
  });

  it("hides agent messages held for sign-in in focused view", () => {
    const parked: ChatQueuedItem = {
      ...PAUSED_AGENT_ITEM,
      signInParked: true,
    };

    const split = splitWaitingPersonSends(queue([parked]), true);

    expect(split.panel.items).toEqual([]);
  });

  it("hides background work in a paused queue in focused view", () => {
    const input: ChatQueueState = {
      status: "paused",
      pausedReason: "stopped",
      items: [AGENT_ITEM, commandItem()],
    };

    const split = splitWaitingPersonSends(input, true);

    expect(split.panel.items).toEqual([]);
  });

  it("keeps the order the queue had", () => {
    const first = waitingItem("message-1", "pending");
    const second = waitingItem("message-2", "fallback");
    const third = waitingItem("message-3", "pending");

    const split = splitWaitingPersonSends(
      queue([first, AGENT_ITEM, second, third]),
      true,
    );

    expect(split.panel.items).toEqual([first, second, third]);
  });
});

describe("splitWaitingPersonSends: a person's reaction", () => {
  const REACTION_MESSAGE: PromptItem["message"] = {
    kind: "user",
    content: personReactionContent({
      onMessageId: "record-1",
      onBlockId: "block-1",
      emoji: "👍",
    }),
    browserAnnotations: [],
  };

  function reactionItem(
    messageId: string,
    status: "pending" | "paused" | "fallback",
  ): PromptItem {
    return promptWith(messageId, { status, message: REACTION_MESSAGE });
  }

  it("goes to the transcript, not the panel, when the host paused it", () => {
    const reaction = reactionItem("reaction-paused", "paused");
    const typed = promptWith("typed-paused", { status: "paused" });

    const split = splitWaitingPersonSends(queue([reaction, typed]), true);

    expect(split.waiting).toEqual([reaction]);
    expect(split.panel.items).toEqual([typed]);
  });

  it.each(["pending", "paused"] as const)(
    "goes to the transcript, not the panel, when %s in the Detailed view",
    (status) => {
      const reaction = reactionItem(`reaction-${status}`, status);
      const typed = promptWith("typed-pending", { status: "pending" });

      const split = splitWaitingPersonSends(queue([reaction, typed]), false);

      expect(split.waiting).toEqual([reaction]);
      expect(split.panel.items).toEqual([typed]);
    },
  );

  it.each([true, false])(
    "is not one when an agent sent it, whatever its content (conversation view: %s)",
    (steerByDefault) => {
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
        message: REACTION_MESSAGE,
      });
      const input = queue([fromAgent]);

      const split = splitWaitingPersonSends(input, steerByDefault);

      expect(split.waiting).toEqual([]);
      expect(split.panel.items).toEqual(steerByDefault ? [] : [fromAgent]);
    },
  );

  it("keeps the order the queue had among the reactions", () => {
    const first = promptWith("typed-1", { status: "pending" });
    const second = reactionItem("reaction-2", "paused");
    const third = reactionItem("reaction-3", "fallback");

    const split = splitWaitingPersonSends(queue([first, second, third]), true);

    expect(split.waiting.map((item) => item.messageId)).toEqual([
      "reaction-2",
      "reaction-3",
    ]);
  });
});

describe("Waiting service messages", () => {
  it("shows paused external messages in Focused and leaves them in the Detailed queue", () => {
    const source = outsideRow({
      ...priya("service-message", DAY_ONE),
      ended: false,
    });
    if (source.message.kind !== "external")
      throw new Error("expected an outside service message");
    const item = promptWith("service-message", {
      message: source.message,
      status: "paused",
    });
    const pausedQueue: OpenChatQueueState = {
      ...queue([item]),
      status: "paused",
      pausedReason: "stopped",
    };

    const focused = splitWaitingPersonSends(pausedQueue, true);
    expect(focused.waiting).toEqual([item]);
    expect(focused.panel.items).toEqual([]);

    const detailed = splitWaitingPersonSends(pausedQueue, false);
    expect(detailed.waiting).toEqual([]);
    expect(detailed.panel.items).toEqual([item]);
  });
});
