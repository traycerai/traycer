import { beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { resetUndeliveredSendsForTests } from "@/lib/persist/undelivered-sends-port";
import {
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import { queueOpeningFollowUp, type OpeningChat } from "../chat-tile-opening";

const CHAT: OpeningChat = {
  userId: "user-1",
  hostId: "host-1",
  epicId: "epic-1",
  chatId: "chat-1",
};
const SCOPE: InitialChatHandoffScope = {
  hostId: CHAT.hostId,
  userId: CHAT.userId,
  epicId: CHAT.epicId,
};
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: text === "" ? [] : [{ type: "text", text }],
      },
    ],
  };
}

function registerOpening(opensNewTask: boolean): void {
  registerInitialChatHandoff({
    ...SCOPE,
    chatId: CHAT.chatId,
    content: doc("Fix the build"),
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask,
    messageId: "message-first",
    clientActionId: "action-first",
    createdAt: 1,
  });
}

function followUps() {
  return (
    selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
      ?.followUps ?? []
  );
}

describe("queueOpeningFollowUp", () => {
  beforeEach(() => {
    resetUndeliveredSendsForTests();
    useInitialChatHandoffStore.getState().resetForTests();
  });

  it("appends the text, with ids the driver sends it under, behind the ones already queued", () => {
    registerOpening(true);

    expect(queueOpeningFollowUp(CHAT, doc("Then list open PRs"))).toBe(true);
    expect(queueOpeningFollowUp(CHAT, doc("  And close stale ones "))).toBe(
      true,
    );

    const queued = followUps();
    expect(queued.map((item) => item.text)).toEqual([
      "Then list open PRs",
      "And close stale ones",
    ]);
    const ids = queued.flatMap((item) => [item.messageId, item.clientActionId]);
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(4);
  });

  it("leaves the box alone for a message with an image", () => {
    registerOpening(true);
    const withImage: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "look" },
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                fileName: "shot.png",
                mimeType: "image/png",
                size: 128,
                hash: "a".repeat(64),
              },
            },
          ],
        },
      ],
    };

    expect(queueOpeningFollowUp(CHAT, withImage)).toBe(false);
    expect(followUps()).toEqual([]);
  });

  it("queues paragraphs joined by hard breaks as text", () => {
    registerOpening(true);
    const lines: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "one" },
            { type: "hardBreak" },
            { type: "text", text: "two" },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "three" }] },
      ],
    };

    expect(queueOpeningFollowUp(CHAT, lines)).toBe(true);
    expect(followUps()).toHaveLength(1);
  });

  const MENTION: JsonContent = {
    type: "mention",
    attrs: { id: "file-1", label: "readme.md" },
  };
  const MARKED: JsonContent = {
    type: "text",
    text: "bold",
    marks: [{ type: "bold" }],
  };

  it.each<[string, JsonContent]>([
    ["a mention", MENTION],
    ["marked text", MARKED],
  ])("leaves the box alone for %s", (_name, node) => {
    registerOpening(true);
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "look at " }, node],
        },
      ],
    };

    expect(queueOpeningFollowUp(CHAT, content)).toBe(false);
    expect(followUps()).toEqual([]);
  });

  it("leaves the box alone for an empty message", () => {
    registerOpening(true);

    expect(queueOpeningFollowUp(CHAT, doc("   "))).toBe(false);
    expect(queueOpeningFollowUp(CHAT, doc(""))).toBe(false);
    expect(followUps()).toEqual([]);
  });

  it("queues nothing when the chat has no opening handoff", () => {
    registerOpening(false);

    expect(queueOpeningFollowUp(CHAT, doc("Then list open PRs"))).toBe(false);
    expect(
      queueOpeningFollowUp({ ...CHAT, chatId: "chat-2" }, doc("hello")),
    ).toBe(false);
    expect(followUps()).toEqual([]);
  });
});
