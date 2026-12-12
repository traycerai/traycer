import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EMPTY_PROJECTED_SLICES } from "@/stores/epics/open-epic/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  appendMentionToDraftContent,
  messageBotTargets,
  taskChatMentionNode,
} from "../message-bot-about-chat";

const EPIC_ID = "epic-1";

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, { title, ...overrides });
}

function stateOf(chats: ReadonlyArray<ChatProjection>) {
  return {
    chats: {
      byId: Object.fromEntries(chats.map((row) => [row.id, row])),
      allIds: chats.map((row) => row.id),
    },
    artifacts: EMPTY_PROJECTED_SLICES.artifacts,
    deletedArtifacts: EMPTY_PROJECTED_SLICES.deletedArtifacts,
  };
}

const ANYONE = (): boolean => true;

const ALPHA = chat("bot-a", "Alpha", { chatKind: "bot", createdAt: 1 });
const BETA = chat("bot-b", "Beta", { chatKind: "bot", createdAt: 2 });
const GAMMA = chat("bot-c", "Gamma", { chatKind: "bot", createdAt: 3 });
const WORKER_OF_BETA = chat("worker-b", "Beta's worker", {
  parentId: "bot-b",
  createdAt: 4,
});

function targetIds(
  chats: ReadonlyArray<ChatProjection>,
  chatId: string,
  writable: (bot: { readonly id: string }) => boolean,
): { primary: string; others: string[] } | null {
  const targets = messageBotTargets(stateOf(chats), chatId, writable);
  if (targets === null) return null;
  return {
    primary: targets.primary.id,
    others: targets.others.map((bot) => bot.id),
  };
}

describe("messageBotTargets", () => {
  it("makes the bot a worker belongs to the main target and lists the other bots", () => {
    expect(
      targetIds([ALPHA, BETA, GAMMA, WORKER_OF_BETA], "worker-b", ANYONE),
    ).toEqual({ primary: "bot-b", others: ["bot-a", "bot-c"] });
  });

  it("walks up through a worker of a worker to the bot", () => {
    const nested = chat("worker-b2", "Nested", {
      parentId: "worker-b",
      createdAt: 5,
    });
    expect(
      targetIds([ALPHA, BETA, WORKER_OF_BETA, nested], "worker-b2", ANYONE)
        ?.primary,
    ).toBe("bot-b");
  });

  it("makes a thread's bot the target of a worker under that thread", () => {
    const thread = chat("thread-a", "Alpha thread", {
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 4,
    });
    const underThread = chat("worker-t", "Thread worker", {
      parentId: "thread-a",
      createdAt: 5,
    });
    expect(
      targetIds([ALPHA, BETA, thread, underThread], "worker-t", ANYONE),
    ).toEqual({ primary: "bot-a", others: ["bot-b"] });
  });

  it("falls back to the first bot in the order added when the owning bot is archived", () => {
    const archived = { ...BETA, archivedAt: 500 };
    expect(
      targetIds([GAMMA, ALPHA, archived, WORKER_OF_BETA], "worker-b", ANYONE),
    ).toEqual({ primary: "bot-a", others: ["bot-c"] });
  });

  it("leaves out a bot the predicate refuses, such as a teammate's", () => {
    const writable = (bot: { readonly id: string }): boolean =>
      bot.id !== "bot-b";
    expect(
      targetIds([ALPHA, BETA, GAMMA, WORKER_OF_BETA], "worker-b", writable),
    ).toEqual({ primary: "bot-a", others: ["bot-c"] });
  });

  it("never lists a bot whose chat is still being moved", () => {
    const moving = { ...GAMMA, pendingMove: true };
    expect(
      targetIds([ALPHA, BETA, moving, WORKER_OF_BETA], "worker-b", ANYONE),
    ).toEqual({
      primary: "bot-b",
      others: ["bot-a"],
    });
  });

  it("never lists the chat itself", () => {
    expect(targetIds([ALPHA, BETA], "bot-a", ANYONE)).toEqual({
      primary: "bot-b",
      others: [],
    });
  });

  it("is null when the task has no bot to write to", () => {
    expect(targetIds([WORKER_OF_BETA], "worker-b", ANYONE)).toBeNull();
    expect(targetIds([ALPHA, WORKER_OF_BETA], "worker-b", () => false)).toBe(
      null,
    );
  });

  it("has no other bots when there is a single one", () => {
    expect(targetIds([BETA, WORKER_OF_BETA], "worker-b", ANYONE)).toEqual({
      primary: "bot-b",
      others: [],
    });
  });
});

function paragraph(...inline: JsonContent[]): JsonContent {
  return { type: "paragraph", content: inline };
}

function doc(...blocks: JsonContent[]): JsonContent {
  return { type: "doc", content: blocks };
}

function text(value: string): JsonContent {
  return { type: "text", text: value };
}

function chip(chatId: string): JsonContent {
  return {
    type: "mention",
    attrs: { contextType: "chat", epicId: EPIC_ID, chatId, label: chatId },
  };
}

const SPACE = text(" ");
const MENTION = chip("worker-1");

describe("appendMentionToDraftContent", () => {
  it("starts a paragraph in an empty doc", () => {
    expect(appendMentionToDraftContent(doc(), MENTION)).toEqual(
      doc(paragraph(MENTION, SPACE)),
    );
  });

  it("puts a space between the last word and the chip", () => {
    expect(
      appendMentionToDraftContent(
        doc(paragraph(text("Please look at"))),
        MENTION,
      ),
    ).toEqual(doc(paragraph(text("Please look at"), SPACE, MENTION, SPACE)));
  });

  it("adds no second space when the line already ends in one", () => {
    expect(
      appendMentionToDraftContent(
        doc(paragraph(text("Please look at "))),
        MENTION,
      ),
    ).toEqual(doc(paragraph(text("Please look at "), MENTION, SPACE)));
  });

  it("starts a new paragraph after a quote", () => {
    const quote: JsonContent = {
      type: "blockquote",
      content: [paragraph(text("quoted"))],
    };
    expect(appendMentionToDraftContent(doc(quote), MENTION)).toEqual(
      doc(quote, paragraph(MENTION, SPACE)),
    );
  });

  it("starts a new paragraph after a code block", () => {
    const code: JsonContent = {
      type: "codeBlock",
      content: [text("run()")],
    };
    expect(appendMentionToDraftContent(doc(code), MENTION)).toEqual(
      doc(code, paragraph(MENTION, SPACE)),
    );
  });

  it("returns null when the draft already ends with the same chat's chip", () => {
    expect(
      appendMentionToDraftContent(doc(paragraph(MENTION, SPACE)), MENTION),
    ).toBeNull();
  });

  it("returns null past blank text before the same chip", () => {
    expect(
      appendMentionToDraftContent(
        doc(paragraph(text("See"), SPACE, MENTION, text("  "), SPACE)),
        MENTION,
      ),
    ).toBeNull();
  });

  it("adds a different chat's chip after one already there", () => {
    expect(
      appendMentionToDraftContent(
        doc(paragraph(chip("worker-2"), SPACE)),
        MENTION,
      ),
    ).toEqual(doc(paragraph(chip("worker-2"), SPACE, MENTION, SPACE)));
  });
});

describe("taskChatMentionNode", () => {
  const state = {
    ...stateOf([BETA, WORKER_OF_BETA]),
    epic: { title: "Auth epic" },
  };

  it("builds the chat mention the @-menu inserts for a chat in the task", () => {
    const node = taskChatMentionNode(
      // The test's task holds only the fields the node reads.
      state as Parameters<typeof taskChatMentionNode>[0],
      EPIC_ID,
      "worker-b",
    );
    expect(node?.type).toBe("mention");
    expect(node?.attrs).toMatchObject({
      contextType: "chat",
      epicId: EPIC_ID,
      chatId: "worker-b",
    });
  });

  it("is null for a chat the task does not hold", () => {
    expect(
      taskChatMentionNode(
        state as Parameters<typeof taskChatMentionNode>[0],
        EPIC_ID,
        "missing",
      ),
    ).toBeNull();
  });
});
