import { describe, expect, it } from "vitest";
import {
  personReactionContent,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { OpenChatQueuedItem } from "@traycer/protocol/host/agent/gui/subscribe";
import { chatSyncMessageSchema } from "@traycer/protocol/persistence/chat-sync/entries";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  isPersonReactionEntry,
  isPersonReactionRecord,
  isPersonReactionSyncRecord,
  isQueuedPersonReaction,
  personReactionOfRow,
} from "@/lib/chat/person-reaction-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** A user row carrying the person's reaction on a bot send. */
function personReacts(
  index: number,
  reaction: {
    readonly onMessageId: string;
    readonly onBlockId: string;
    readonly emoji: PersonReactionEmoji | null;
  },
  senderUserId: string | null,
): ChatMessage {
  const row: ChatMessage = {
    ...makeMessage(index, "user"),
    structuredContent: personReactionContent(reaction),
  };
  return senderUserId === null ? row : { ...row, senderUserId };
}

const ON_SEND = { onMessageId: "record-1", onBlockId: "block-1" } as const;

describe("personReactionOfRow", () => {
  const reaction = { ...ON_SEND, emoji: "👍" } as const;

  it("reads the reaction a user row carries", () => {
    expect(personReactionOfRow(personReacts(1, reaction, "ada"))).toEqual(
      reaction,
    );
  });

  it("reads a clear as a reaction with no emoji", () => {
    expect(
      personReactionOfRow(personReacts(1, { ...ON_SEND, emoji: null }, "ada")),
    ).toEqual({ ...ON_SEND, emoji: null });
  });

  it("is null for an assistant row, even one holding reaction content", () => {
    expect(
      personReactionOfRow({
        ...makeMessage(1, "assistant"),
        structuredContent: personReactionContent(reaction),
      }),
    ).toBeNull();
  });

  it("is null for a user row of plain text and for one without content", () => {
    expect(
      personReactionOfRow({
        ...makeMessage(1, "user"),
        structuredContent: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "hello" }] },
          ],
        },
      }),
    ).toBeNull();
    expect(personReactionOfRow(makeMessage(2, "user"))).toBeNull();
  });

  it("is null for a reaction node mixed with words", () => {
    const [paragraph] = personReactionContent(reaction).content ?? [];
    const node = paragraph.content?.[0];
    if (node === undefined) throw new Error("the content has no reaction node");
    expect(
      personReactionOfRow({
        ...makeMessage(1, "user"),
        structuredContent: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "nice " }, node],
            },
          ],
        },
      }),
    ).toBeNull();
  });
});

describe("a reaction-shaped row an agent sent", () => {
  const agent = {
    agentId: "agent-1",
    senderTitle: "Another agent",
    expectReply: false,
    responseId: null,
  } as const;
  const fromAgent: ChatMessage = {
    ...personReacts(2, { ...ON_SEND, emoji: "👍" }, null),
    agentSenderInfo: agent,
  };

  it("is not a reaction", () => {
    expect(personReactionOfRow(fromAgent)).toBeNull();
  });
});

const REACTION_CONTENT: JsonContent = personReactionContent({
  ...ON_SEND,
  emoji: "👍",
});
const CLEARED_CONTENT: JsonContent = personReactionContent({
  ...ON_SEND,
  emoji: null,
});
const TYPED_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

const AGENT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "agent-1",
  displayName: "Reviewer",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

/** A record the stream carries, sent by a person. */
function personRecord(content: JsonContent): OpenMessage {
  return {
    role: "user",
    messageId: "record-a",
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content, browserAnnotations: [] },
    timestamp: 1,
    sessionAnchor: null,
  };
}

/** A record an agent sent: its payload is the agent's own kind. */
function agentRecord(content: JsonContent): OpenMessage {
  return {
    role: "user",
    messageId: "record-b",
    sender: AGENT_SENDER,
    message: {
      kind: "agent",
      content,
      fromAgentId: "agent-1",
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

const CONTENT_CASES = [
  ["a person's reaction", REACTION_CONTENT, true],
  ["a person clearing their reaction", CLEARED_CONTENT, true],
  ["a typed message", TYPED_CONTENT, false],
] as const;

describe("isPersonReactionRecord", () => {
  it.each(CONTENT_CASES)(
    "reads %s sent by a person",
    (_name, content, expected) => {
      expect(isPersonReactionRecord(personRecord(content))).toBe(expected);
    },
  );

  it.each([
    ["an emoji", REACTION_CONTENT],
    ["a clear", CLEARED_CONTENT],
  ] as const)("is false for an agent's record holding %s", (_name, content) => {
    expect(isPersonReactionRecord(agentRecord(content))).toBe(false);
  });

  it("is false for an assistant record", () => {
    const record: OpenMessage = {
      role: "assistant",
      messageId: "record-c",
      sender: AGENT_SENDER,
      blocks: [],
      startedAt: 1,
      timestamp: 1,
      turnId: null,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };

    expect(isPersonReactionRecord(record)).toBe(false);
  });
});

describe("isPersonReactionSyncRecord", () => {
  it.each(CONTENT_CASES)(
    "reads %s sent by a person",
    (_name, content, expected) => {
      const record = chatSyncMessageSchema.parse(personRecord(content));

      expect(isPersonReactionSyncRecord(record)).toBe(expected);
    },
  );

  it.each([
    ["an emoji", REACTION_CONTENT],
    ["a clear", CLEARED_CONTENT],
  ] as const)("is false for an agent's record holding %s", (_name, content) => {
    const record = chatSyncMessageSchema.parse(agentRecord(content));

    expect(isPersonReactionSyncRecord(record)).toBe(false);
  });
});

describe("isQueuedPersonReaction", () => {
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

  function queued(
    content: JsonContent,
    byAgent: boolean,
  ): OpenChatQueuedItem {
    return {
      kind: "prompt",
      queueItemId: "queue-1",
      messageId: "message-1",
      message: byAgent
        ? {
            kind: "agent",
            content,
            fromAgentId: "agent-1",
            senderTitle: null,
            senderHarnessId: null,
            reply: { expectsReply: false },
          }
        : { kind: "user", content, browserAnnotations: [] },
      sender: byAgent ? AGENT_SENDER : { type: "user", userId: "owner-1" },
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

  it.each(CONTENT_CASES)(
    "reads %s sent by a person",
    (_name, content, expected) => {
      expect(isQueuedPersonReaction(queued(content, false))).toBe(expected);
    },
  );

  it.each([
    ["an emoji", REACTION_CONTENT],
    ["a clear", CLEARED_CONTENT],
  ] as const)("is false for an agent's item holding %s", (_name, content) => {
    expect(isQueuedPersonReaction(queued(content, true))).toBe(false);
  });

  it("is false for a managed command", () => {
    expect(
      isQueuedPersonReaction({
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
      }),
    ).toBe(false);
  });
});

describe("isPersonReactionEntry", () => {
  const ENTRY: RowSkeletonEntry = {
    rowId: "row-1",
    createdAt: 1,
    role: "user",
    byteLength: 32,
    bodyDigest: "digest-1",
  };

  it("is true for an entry the host flagged as a person's reaction", () => {
    expect(isPersonReactionEntry({ ...ENTRY, personReaction: true })).toBe(
      true,
    );
  });

  it("is false for an unflagged entry, a typed message's or an older host's", () => {
    expect(isPersonReactionEntry(ENTRY)).toBe(false);
  });
});
