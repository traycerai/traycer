import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { EMPTY_PROJECTED_SLICES } from "@/stores/epics/open-epic/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { messageBotTargets, taskChatMention } from "../message-bot-about-chat";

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
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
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
    const thread = chat("thread-b", "Beta thread", {
      chatKind: "thread",
      threadOf: "bot-b",
      createdAt: 4,
    });
    const underThread = chat("worker-t", "Thread worker", {
      parentId: "thread-b",
      createdAt: 5,
    });
    expect(
      targetIds([ALPHA, BETA, thread, underThread], "worker-t", ANYONE),
    ).toEqual({ primary: "bot-b", others: ["bot-a"] });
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

describe("taskChatMention", () => {
  const state = {
    ...stateOf([BETA, WORKER_OF_BETA]),
    epic: { title: "Auth epic", updatedAt: 0 },
  };

  it("builds the chat mention the @-menu inserts for a chat in the task", () => {
    expect(taskChatMention(state, EPIC_ID, "worker-b")).toMatchObject({
      kind: "mention",
      contextType: "chat",
      epicId: EPIC_ID,
      chatId: "worker-b",
      label: "Beta's worker",
    });
  });

  it("is null for a chat the task does not hold", () => {
    expect(taskChatMention(state, EPIC_ID, "missing")).toBeNull();
  });

  it("uses the bot title for an untitled chat the task could not check", () => {
    const oldBot = chat("old-bot", "", {
      parentId: "unavailable-parent",
      userId: "owner",
    });
    const uncheckedState = {
      ...stateOf([oldBot]),
      epic: state.epic,
      chatMigration: {
        ...EMPTY_CHAT_MIGRATION_SLICE,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done" as const,
          reason: null,
          kindlessAreUpdating: false,
          chatCreateReadiness: "ready" as const,
          uncheckedChatIds: [
            {
              chatId: oldBot.id,
              ownerUserId: "owner",
              reason: "no-evidence" as const,
            },
          ],
          setAsideChatIds: [],
          counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
        },
      },
    };

    expect(taskChatMention(uncheckedState, EPIC_ID, oldBot.id)?.label).toBe(
      "New bot",
    );
  });
});
