import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  editClearsLaterMessages,
  editClearsQuotedMessage,
  ownEditableMessageIds,
  messagesInEditOrder,
} from "@/lib/chat/person-edit-gate";
import {
  fullyLoadedWindow,
  windowWithAGap,
} from "@/lib/chat/__tests__/transcript-window-fixtures";
import type { AuthProfile } from "@/stores/auth/auth-store";
import {} from "@/stores/chats/transcript-window";

const ME: AuthProfile = {
  userId: "me",
  userName: "Me",
  email: "me@example.com",
};

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function sentBy(userId: string, messageId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

function reactionBy(
  userId: string,
  messageId: string,
  at: number,
  emoji: "👍" | null,
): OpenMessage {
  const message = sentBy(userId, messageId, at);
  if (message.role !== "user" || message.message.kind !== "user") {
    throw new Error("expected a typed person row");
  }
  return {
    ...message,
    message: {
      ...message.message,
      content: personReactionContent({
        onMessageId: "answer",
        onBlockId: "block-1",
        emoji,
      }),
    },
  };
}

function agentSent(messageId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

/** A Slack post: its row carries the bot owner's sender, not its author. */
function slackPost(
  messageId: string,
  at: number,
  traycerUserId: string | null,
): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "me" },
    message: {
      kind: "slack",
      content: CONTENT,
      author: { displayName: "Sam", slackUserId: "U123", traycerUserId },
      ts: "1700000000.000100",
      trigger: "mention",
      followUp: false,
      omitted: [],
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

function replyWithBlock(
  messageId: string,
  blockId: string,
  at: number,
): OpenMessage {
  const message = reply(messageId, at);
  if (message.role !== "assistant") throw new Error("expected a reply");
  return {
    ...message,
    blocks: [
      {
        type: "text",
        blockId,
        status: "completed",
        timestamp: at,
        text: "ok",
        providerNotice: null,
      },
    ],
  };
}

function reply(messageId: string, at: number): OpenMessage {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [],
    startedAt: at,
    timestamp: at,
    turnId: null,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

describe("which of a person's messages they may edit", () => {
  it("does not offer edits above another person's post when a held message follows the tail in storage", () => {
    const messages = messagesInEditOrder(
      [slackPost("slack", 2, "other"), sentBy("me", "mine", 1)],
      ["mine", "slack"].map((rowId, index) => ({
        rowId,
        role: "user",
        createdAt: index + 1,
        bodyDigest: rowId,
        byteLength: 10,
      })),
    );
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(new Set());
  });

  it("offers their own messages after a teammate's and not those before it", () => {
    const messages = [
      sentBy("me", "before-1", 1),
      sentBy("me", "before-2", 2),
      sentBy("teammate", "theirs", 3),
      sentBy("me", "after-1", 4),
      reply("answer", 5),
      sentBy("me", "after-2", 6),
    ];
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
      new Set(["after-1", "after-2"]),
    );
  });

  it.each([
    ["a teammate's reaction", "teammate", "👍"],
    ["a teammate clearing theirs", "teammate", null],
  ] as const)(
    "keeps a message editable below which stands %s",
    (_name, userId, emoji) => {
      const messages = [
        sentBy("me", "mine", 1),
        reply("answer", 2),
        reactionBy(userId, "reaction", 3, emoji),
      ];
      expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
        new Set(["mine"]),
      );
    },
  );

  it("keeps a message editable below the viewer's own reaction, and does not offer the reaction", () => {
    const messages = [
      sentBy("me", "mine", 1),
      reply("answer", 2),
      reactionBy("me", "reaction", 3, "👍"),
    ];
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
      new Set(["mine"]),
    );
  });

  it("offers both of the viewer's messages around their own reaction", () => {
    const messages = [
      sentBy("me", "first", 1),
      reactionBy("me", "reaction", 2, "👍"),
      sentBy("me", "second", 3),
    ];
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
      new Set(["first", "second"]),
    );
  });

  it("does not offer a message above a teammate's typed words", () => {
    const messages = [
      sentBy("me", "mine", 1),
      reply("answer", 2),
      sentBy("teammate", "words", 3),
    ];
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(new Set());
  });

  it("never offers a teammate's own message", () => {
    const messages = [sentBy("teammate", "theirs", 1)];
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(new Set());
  });

  it("is not blocked by a message an agent sent", () => {
    const messages = [
      sentBy("me", "mine-1", 1),
      agentSent("from-agent", 2),
      sentBy("me", "mine-2", 3),
    ];
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
      new Set(["mine-1", "mine-2"]),
    );
  });

  it("keeps a message editable when the rows below it are not loaded", () => {
    const { messages } = windowWithAGap();
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
      new Set(["m-0", "m-1", "m-2", "m-27", "m-28", "m-29"]),
    );
  });

  it.each([
    ["an empty sender id", "", true],
    ["the system", "system", true],
    ["the viewer", "me", true],
    ["another person", "teammate", false],
  ] as const)(
    "a message above a row from %s is %s",
    (_name, senderId, offered) => {
      const messages = [sentBy("me", "mine", 1), sentBy(senderId, "below", 2)];
      expect(ownEditableMessageIds({ messages, profile: ME }).has("mine")).toBe(
        offered,
      );
    },
  );

  it.each([
    ["another person's account", "teammate"],
    ["no Traycer account", null],
  ] as const)(
    "does not offer a message above a Slack post from %s",
    (_name, traycerUserId) => {
      const messages = [
        sentBy("me", "mine", 1),
        slackPost("slack", 2, traycerUserId),
      ];
      expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
        new Set(),
      );
    },
  );

  it("neither blocks on nor offers a Slack post from the viewer's own account", () => {
    const messages = [
      sentBy("me", "mine", 1),
      slackPost("slack", 2, "me"),
      sentBy("me", "later", 3),
    ];
    expect(ownEditableMessageIds({ messages, profile: ME })).toEqual(
      new Set(["mine", "later"]),
    );
  });
});

describe("whether an edit clears later messages", () => {
  const messages = [sentBy("me", "a", 1), reply("b", 2), sentBy("me", "c", 3)];

  it("does when a message follows it, and not for the last message", () => {
    expect(
      editClearsLaterMessages({
        messages,
        transcriptWindow: null,
        messageId: "a",
      }),
    ).toBe(true);
    expect(
      editClearsLaterMessages({
        messages,
        transcriptWindow: null,
        messageId: "c",
      }),
    ).toBe(false);
  });

  it.each([
    ["a reaction", "👍"],
    ["a clear", null],
  ] as const)(
    "does not when only %s follows the last typed message",
    (_name, emoji) => {
      const followed = [
        ...messages,
        reactionBy("me", "reaction", 4, emoji),
        reactionBy("teammate", "other-reaction", 5, emoji),
      ];
      expect(
        editClearsLaterMessages({
          messages: followed,
          transcriptWindow: null,
          messageId: "c",
        }),
      ).toBe(false);
    },
  );

  it("does when a typed message or a bot row follows, reaction or not", () => {
    for (const later of [sentBy("me", "d", 5), reply("d", 5)]) {
      expect(
        editClearsLaterMessages({
          messages: [...messages, reactionBy("me", "reaction", 4, "👍"), later],
          transcriptWindow: null,
          messageId: "c",
        }),
      ).toBe(true);
    }
  });

  it("does when its target is not among the messages", () => {
    expect(
      editClearsLaterMessages({
        messages: [...messages, reactionBy("me", "reaction", 4, "👍")],
        transcriptWindow: null,
        messageId: "missing",
      }),
    ).toBe(true);
  });

  it("does not when a complete window holds only a reaction after the last message", () => {
    const { window, messages: loaded } = fullyLoadedWindow();
    expect(
      editClearsLaterMessages({
        messages: [...loaded, reactionBy("me", "reaction", 9, "👍")],
        transcriptWindow: window,
        messageId: "m-1",
      }),
    ).toBe(false);
  });

  it("still does when a window gap lies below the message, a reaction after it or not", () => {
    const { window, messages: loaded } = windowWithAGap();
    expect(
      editClearsLaterMessages({
        messages: [...loaded, reactionBy("me", "reaction", 99, "👍")],
        transcriptWindow: window,
        messageId: "m-1",
      }),
    ).toBe(true);
  });

  it("does when the rows below are not all loaded, even for the last loaded message", () => {
    const { window, messages: loaded } = windowWithAGap();
    expect(
      editClearsLaterMessages({
        messages: loaded,
        transcriptWindow: window,
        messageId: "m-1",
      }),
    ).toBe(true);
    expect(
      editClearsLaterMessages({
        messages: loaded,
        transcriptWindow: window,
        messageId: "m-29",
      }),
    ).toBe(false);
  });
});

describe("whether an edit clears the message a reply quotes", () => {
  const messages = [
    sentBy("me", "before", 1),
    sentBy("me", "edited", 2),
    replyWithBlock("answer", "answer-block", 3),
    sentBy("me", "after", 4),
  ];
  const clears = (
    quoted: Parameters<typeof editClearsQuotedMessage>[0]["quoted"],
  ): boolean =>
    editClearsQuotedMessage({
      messages,
      transcriptWindow: null,
      editedMessageId: "edited",
      quoted,
    });

  it("does for a message after the edited one", () => {
    expect(clears({ kind: "message", messageId: "after" })).toBe(true);
  });

  it("does not for a message before it", () => {
    expect(clears({ kind: "message", messageId: "before" })).toBe(false);
  });

  it("does for the edited message itself", () => {
    expect(clears({ kind: "message", messageId: "edited" })).toBe(true);
  });

  it("does for a block of a bot's message after it", () => {
    expect(clears({ kind: "block", blockId: "answer-block" })).toBe(true);
  });

  it("does not for a quoted message not loaded, while every row from the edit is", () => {
    const window = fullyLoadedWindow();
    expect(
      editClearsQuotedMessage({
        messages: window.messages,
        transcriptWindow: window.window,
        editedMessageId: "m-0",
        quoted: { kind: "message", messageId: "not-loaded" },
      }),
    ).toBe(false);
  });

  it("does for a quoted message not loaded, with rows below the edit missing", () => {
    const { window, messages: loaded } = windowWithAGap();
    expect(
      editClearsQuotedMessage({
        messages: loaded,
        transcriptWindow: window,
        editedMessageId: "m-1",
        quoted: { kind: "message", messageId: "not-loaded" },
      }),
    ).toBe(true);
  });
});
