import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { mentionAttachmentFromSuggestion } from "@/lib/composer/mentions/attachments";
import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import { jsonContentToMarkdown } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { TeammateTaskBot } from "@/components/task-bots/task-panel/teammate-task-chats";
import {
  chatMentionableInBox,
  NO_TASK_BOT_MENTION_ENTRIES,
  taskBotMentionEntries,
  taskChatMentionEntry,
  type CloudOnlyTaskChats,
} from "../task-bot-mention-entries";

const EPIC_ID = "epic-1";
const EPIC_TITLE = "Auth epic";

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return { ...chatProjection(id, title), ...overrides };
}

function stateOf(chats: ReadonlyArray<ChatProjection>) {
  return {
    chats: {
      byId: Object.fromEntries(chats.map((row) => [row.id, row])),
      allIds: chats.map((row) => row.id),
    },
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  };
}

function entriesFor(
  chats: ReadonlyArray<ChatProjection>,
  currentChatId: string | null,
) {
  return taskBotMentionEntries({
    state: stateOf(chats),
    epicId: EPIC_ID,
    epicTitle: EPIC_TITLE,
    currentChatId,
    cloudOnly: { bots: [], threads: new Map() },
  });
}

function botIds(
  chats: ReadonlyArray<ChatProjection>,
  currentChatId: string | null,
): string[] {
  return entriesFor(chats, currentChatId).bots.map((entry) => entry.chatId);
}

function threadIds(
  chats: ReadonlyArray<ChatProjection>,
  currentChatId: string | null,
): string[] {
  return entriesFor(chats, currentChatId).threads.map((entry) => entry.chatId);
}

function unlistedIds(
  chats: ReadonlyArray<ChatProjection>,
  currentChatId: string | null,
): string[] {
  return entriesFor(chats, currentChatId).unlisted.map((entry) => entry.chatId);
}

function workerIds(
  chats: ReadonlyArray<ChatProjection>,
  currentChatId: string | null,
): string[] {
  return entriesFor(chats, currentChatId).workers.map((entry) => entry.chatId);
}

const ALPHA = chat("bot-a", "Alpha", {
  chatKind: "bot",
  createdAt: 1,
  updatedAt: 90,
});
const BETA = chat("bot-b", "Beta", {
  chatKind: "bot",
  createdAt: 2,
  updatedAt: 10,
});
const UNTITLED = chat("bot-c", "", {
  chatKind: "bot",
  createdAt: 3,
  updatedAt: 20,
});
const ARCHIVED_BOT = chat("bot-z", "Zeta", {
  chatKind: "bot",
  createdAt: 4,
  archivedAt: 500,
});
const AGENT_OF_ALPHA = chat("agent-a", "Alpha helper", {
  parentId: "bot-a",
  parentKind: "chat",
  createdAt: 5,
});
const NESTED_AGENT = chat("agent-a2", "Nested helper", {
  parentId: "agent-a",
  parentKind: "chat",
  createdAt: 6,
});
const THREAD_OF_BETA = chat("thread-b", "Beta thread", {
  chatKind: "thread",
  threadOf: "bot-b",
  createdAt: 7,
  updatedAt: 40,
});
const AGENT_OF_THREAD = chat("agent-t", "Thread helper", {
  parentId: "thread-b",
  parentKind: "chat",
  createdAt: 8,
});
const ALL = [
  ALPHA,
  BETA,
  UNTITLED,
  ARCHIVED_BOT,
  AGENT_OF_ALPHA,
  NESTED_AGENT,
  THREAD_OF_BETA,
  AGENT_OF_THREAD,
];

describe("taskBotMentionEntries bots", () => {
  it("lists live bots in the order they were added, not by recent activity", () => {
    expect(botIds([BETA, UNTITLED, ALPHA], null)).toEqual([
      "bot-a",
      "bot-b",
      "bot-c",
    ]);
  });

  it("breaks an equal added time on the chat id", () => {
    const first = chat("bot-1", "One", { chatKind: "bot", createdAt: 5 });
    const second = chat("bot-2", "Two", { chatKind: "bot", createdAt: 5 });
    expect(botIds([second, first], null)).toEqual(["bot-1", "bot-2"]);
  });

  it("names an untitled bot with the bot fallback", () => {
    const labels = entriesFor([ALPHA, UNTITLED], null).bots.map(
      (entry) => entry.label,
    );
    expect(labels).toEqual(["Alpha", "New bot"]);
  });

  it("describes each bot with the task title", () => {
    const descriptions = entriesFor([ALPHA, BETA], null).bots.map(
      (entry) => entry.description,
    );
    expect(descriptions).toEqual([EPIC_TITLE, EPIC_TITLE]);
  });

  it("leaves out an archived bot", () => {
    expect(botIds(ALL, null)).toEqual(["bot-a", "bot-b", "bot-c"]);
  });

  it("does not list agents or threads as bots", () => {
    expect(botIds([ALPHA, AGENT_OF_ALPHA, THREAD_OF_BETA, BETA], null)).toEqual(
      ["bot-a", "bot-b"],
    );
  });

  // Send to offers only the bots whose message box the person can write in;
  // the @ menu mentions any bot, so it must not read the same list.
  it("lists a teammate's bot, and its threads, though the person cannot write in it", () => {
    const teammates = chat("bot-t", "Teammate's", {
      chatKind: "bot",
      createdAt: 9,
      ownedByViewer: false,
    });
    const teammatesThread = chat("thread-t", "Their thread", {
      chatKind: "thread",
      threadOf: "bot-t",
      ownedByViewer: false,
    });

    expect(botIds([ALPHA, teammates, teammatesThread], null)).toEqual([
      "bot-a",
      "bot-t",
    ]);
    expect(threadIds([ALPHA, teammates, teammatesThread], null)).toEqual([
      "thread-t",
    ]);
  });

  it("does not list a chat whose role rests on a parent the task has not shown", () => {
    const adopted = chat("adopted", "Adopted", { parentId: "not-arrived" });
    expect(botIds([ALPHA, adopted], null)).toEqual(["bot-a"]);
  });
});

describe("taskBotMentionEntries own bot", () => {
  it("leaves out the bot itself when the current chat is a bot", () => {
    expect(botIds(ALL, "bot-a")).toEqual(["bot-b", "bot-c"]);
  });

  it("offers a thread or worker its parent bot", () => {
    for (const [currentChatId, parentBotId] of [
      ["thread-b", "bot-b"],
      ["agent-a", "bot-a"],
      ["agent-a2", "bot-a"],
      ["agent-t", "bot-b"],
    ] as const) {
      expect(botIds(ALL, currentChatId)).toContain(parentBotId);
    }
  });

  it("leaves out nothing when there is no current chat", () => {
    expect(botIds(ALL, null)).toEqual(["bot-a", "bot-b", "bot-c"]);
  });

  it("leaves out nothing when the current chat is not in the task", () => {
    expect(botIds(ALL, "elsewhere")).toEqual(["bot-a", "bot-b", "bot-c"]);
  });
});

describe("taskBotMentionEntries threads", () => {
  // Started after THREAD_OF_BETA, though last written in before it.
  const BETA_NEWER = chat("thread-b2", "Beta newer", {
    chatKind: "thread",
    threadOf: "bot-b",
    createdAt: 70,
    updatedAt: 1,
  });
  const ALPHA_THREAD = chat("thread-a", "Alpha thread", {
    chatKind: "thread",
    threadOf: "bot-a",
    updatedAt: 5,
  });

  it("groups threads under their bot in the bots order, the newest started first within a bot", () => {
    expect(
      threadIds([BETA, ALPHA, THREAD_OF_BETA, ALPHA_THREAD, BETA_NEWER], null),
    ).toEqual(["thread-a", "thread-b2", "thread-b"]);
  });

  it("keeps a thread below one started after it when it is written in later", () => {
    const earlier = chat("thread-earlier", "Earlier", {
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 10,
      updatedAt: 900,
    });
    const later = chat("thread-later", "Later", {
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 20,
      updatedAt: 50,
    });
    expect(threadIds([ALPHA, earlier, later], null)).toEqual([
      "thread-later",
      "thread-earlier",
    ]);
  });

  it("breaks an equal start time on the chat id", () => {
    const first = chat("thread-1", "One", {
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 9,
      updatedAt: 2,
    });
    const second = chat("thread-2", "Two", {
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 9,
      updatedAt: 1,
    });
    expect(threadIds([ALPHA, second, first], null)).toEqual([
      "thread-1",
      "thread-2",
    ]);
  });

  it("describes a thread with its bot's name", () => {
    const entry = entriesFor([ALPHA, ALPHA_THREAD], null).threads[0];
    expect(entry.label).toBe("Alpha thread");
    expect(entry.description).toBe("Alpha");
  });

  it("describes a thread of an untitled bot with the bot fallback", () => {
    const thread = chat("thread-c", "Side", {
      chatKind: "thread",
      threadOf: "bot-c",
    });
    expect(entriesFor([UNTITLED, thread], null).threads[0].description).toBe(
      "New bot",
    );
  });

  it("lists an untitled thread as New thread, anchored or not", () => {
    const fresh = chat("thread-u", "", {
      chatKind: "thread",
      threadOf: "bot-a",
    });
    const anchored = chat("thread-n", "", {
      chatKind: "thread",
      threadOf: "bot-a",
      anchorMessageId: "message-1",
    });
    const blank = chat("thread-e", "", {
      chatKind: "thread",
      threadOf: "bot-a",
      anchorMessageId: "",
    });
    const entries = entriesFor([ALPHA, fresh, anchored, blank], null).threads;
    expect(entries.map((entry) => entry.chatId).toSorted()).toEqual([
      "thread-e",
      "thread-n",
      "thread-u",
    ]);
    expect(entries.map((entry) => entry.label)).toEqual([
      "New thread",
      "New thread",
      "New thread",
    ]);
  });

  it("leaves out an archived thread", () => {
    const archived = chat("thread-x", "Old", {
      chatKind: "thread",
      threadOf: "bot-a",
      archivedAt: 100,
    });
    expect(threadIds([ALPHA, archived, ALPHA_THREAD], null)).toEqual([
      "thread-a",
    ]);
  });

  it("leaves out a thread nobody has written in, but lists one written in and one whose host says nothing, and still lists a never-written bot", () => {
    const quietBot = chat("bot-q", "Quiet", {
      chatKind: "bot",
      createdAt: 1,
      firstMessageAt: null,
    });
    const never = chat("thread-never", "Never", {
      chatKind: "thread",
      threadOf: "bot-q",
      createdAt: 3,
      firstMessageAt: null,
    });
    const numbered = chat("thread-numbered", "Numbered", {
      chatKind: "thread",
      threadOf: "bot-q",
      createdAt: 4,
      firstMessageAt: 9,
    });
    const olderHost = chat("thread-older", "Older", {
      chatKind: "thread",
      threadOf: "bot-q",
      createdAt: 5,
    });
    const chats = [quietBot, never, numbered, olderHost];

    expect(botIds(chats, null)).toEqual(["bot-q"]);
    expect(threadIds(chats, null)).toEqual(["thread-older", "thread-numbered"]);
    expect(unlistedIds(chats, null)).toEqual(["thread-never"]);
  });

  it("leaves out the threads of an archived bot", () => {
    const orphaned = chat("thread-z", "Zeta thread", {
      chatKind: "thread",
      threadOf: "bot-z",
    });
    expect(
      threadIds([ARCHIVED_BOT, orphaned, ALPHA, ALPHA_THREAD], null),
    ).toEqual(["thread-a"]);
  });

  it("leaves out the current chat when it is a thread", () => {
    expect(threadIds([BETA, THREAD_OF_BETA, BETA_NEWER], "thread-b")).toEqual([
      "thread-b2",
    ]);
  });

  it("still lists the other threads of the current chat's own bot", () => {
    expect(threadIds([BETA, THREAD_OF_BETA, BETA_NEWER], "bot-b")).toEqual([
      "thread-b2",
      "thread-b",
    ]);
    expect(botIds([BETA, THREAD_OF_BETA, BETA_NEWER], "bot-b")).toEqual([]);
  });

  it("does not list agents as threads", () => {
    expect(threadIds(ALL, null)).toEqual(["thread-b"]);
  });
});

describe("taskBotMentionEntries unlisted chats and workers", () => {
  it("names each unlisted chat by the kind the task panel reads for it", () => {
    const unwritten = chat("thread-u", "", {
      chatKind: "thread",
      threadOf: "bot-a",
      archivedAt: 5,
    });
    const archivedUntitledBot = chat("bot-y", "", {
      chatKind: "bot",
      archivedAt: 5,
    });
    const untitledWorker = chat("agent-u", "", {
      parentId: "bot-a",
      parentKind: "chat",
    });
    // Its parent's kind is omitted, yet its parent is a chat of the task, so it is a worker.
    const untitledUnconfirmed = chat("agent-v", "", { parentId: "bot-a" });
    const { unlisted } = entriesFor(
      [
        ALPHA,
        unwritten,
        archivedUntitledBot,
        untitledWorker,
        untitledUnconfirmed,
      ],
      null,
    );
    expect(unlisted.map((entry) => entry.label)).toEqual([
      "New thread",
      "New bot",
      "Untitled worker",
      "Untitled worker",
    ]);
  });

  it("describes an unlisted chat with the task title, not its bot", () => {
    const { unlisted } = entriesFor([ALPHA, AGENT_OF_ALPHA], null);
    expect(unlisted.map((entry) => entry.description)).toEqual([EPIC_TITLE]);
  });

  it("splits what no list shows into workers and the bots and threads left out", () => {
    const archivedThread = chat("thread-x", "Old", {
      chatKind: "thread",
      threadOf: "bot-a",
      archivedAt: 100,
    });
    const chats = [ALPHA, ARCHIVED_BOT, AGENT_OF_ALPHA, archivedThread];
    expect(unlistedIds(chats, null)).toEqual(["bot-z", "agent-a", "thread-x"]);
    expect(workerIds(chats, null)).toEqual(["agent-a"]);
  });

  it("keeps an archived parent searchable and out of Workers", () => {
    const ownWorker = chat("agent-z", "Zeta helper", {
      parentId: "bot-z",
      parentKind: "chat",
    });
    const chats = [ARCHIVED_BOT, ownWorker, AGENT_OF_ALPHA, ALPHA];
    expect(unlistedIds(chats, null)).toEqual(["bot-z", "agent-z", "agent-a"]);
    expect(unlistedIds(chats, "agent-z")).toEqual(["bot-z", "agent-a"]);
    expect(workerIds(chats, "agent-z")).toEqual(["agent-a"]);
  });

  it("skips a chat id the task holds no row for", () => {
    const state = stateOf([ALPHA, AGENT_OF_ALPHA]);
    const { unlisted } = taskBotMentionEntries({
      state: {
        ...state,
        chats: {
          ...state.chats,
          allIds: ["missing", ...state.chats.allIds],
        },
      },
      epicId: EPIC_ID,
      epicTitle: EPIC_TITLE,
      currentChatId: null,
      cloudOnly: { bots: [], threads: new Map() },
    });
    expect(unlisted.map((entry) => entry.chatId)).toEqual(["agent-a"]);
  });
});

describe("taskBotMentionEntries entry shape", () => {
  it("formats the id and token exactly", () => {
    expect(entriesFor([ALPHA], null).bots).toEqual([
      {
        kind: "epic-chat",
        id: "chat:epic-1:bot-a",
        token: "chat:epic-1/bot-a",
        epicId: "epic-1",
        epicTitle: "Auth epic",
        chatId: "bot-a",
        label: "Alpha",
        description: "Auth epic",
        parentId: null,
        updatedAt: 90,
        archived: false,
        cloudRole: null,
      },
    ]);
  });

  it("carries the parent id and marks an archived chat", () => {
    const archivedWorker = chat("agent-x", "X", {
      parentId: "bot-a",
      parentKind: "chat",
      updatedAt: 4,
      archivedAt: 8,
    });
    const [entry] = entriesFor([ALPHA, archivedWorker], null).unlisted;
    expect(entry).toMatchObject({
      parentId: "bot-a",
      updatedAt: 4,
      archived: true,
    });
  });

  it("returns the shared empty result for a task with no chats", () => {
    expect(entriesFor([], null)).toBe(NO_TASK_BOT_MENTION_ENTRIES);
  });
});

describe("taskChatMentionEntry", () => {
  function entryFor(chatId: string, currentChatId: string | null) {
    return taskChatMentionEntry({
      state: stateOf(ALL),
      epicId: EPIC_ID,
      epicTitle: EPIC_TITLE,
      chatId,
      currentChatId,
    });
  }

  it("names a bot as the Bots category does", () => {
    const row = entriesFor(ALL, null).bots.find(
      (entry) => entry.chatId === "bot-b",
    );
    expect(row).toBeDefined();
    expect(entryFor("bot-b", null)).toEqual(row);
  });

  it("names a thread as the Threads category does", () => {
    const row = entriesFor(ALL, null).threads.find(
      (entry) => entry.chatId === "thread-b",
    );
    expect(row).toBeDefined();
    expect(entryFor("thread-b", null)).toEqual(row);
  });

  it("names a worker as the Workers category does", () => {
    const row = entriesFor(ALL, null).workers.find(
      (entry) => entry.chatId === "agent-a",
    );
    expect(row).toBeDefined();
    expect(entryFor("agent-a", null)).toEqual(row);
  });

  it("offers nothing for the box's own chat", () => {
    expect(entryFor("bot-a", "bot-a")).toBeNull();
    expect(entryFor("thread-b", "thread-b")).toBeNull();
    expect(entryFor("agent-a", "agent-a")).toBeNull();
  });

  it("offers a bot in the box of its own thread or of a worker started under it", () => {
    expect(entryFor("bot-b", "thread-b")?.chatId).toBe("bot-b");
    expect(entryFor("bot-a", "agent-a")?.chatId).toBe("bot-a");
    expect(entryFor("bot-a", "agent-a2")?.chatId).toBe("bot-a");
    expect(entryFor("bot-b", "agent-t")?.chatId).toBe("bot-b");
  });

  it("serializes a thread's parent mention with the parent bot id", () => {
    const entry = entryFor("bot-b", "thread-b");
    if (entry === null) throw new Error("thread box should offer its bot");
    const attachment = mentionAttachmentFromSuggestion(entry);
    if (attachment === null)
      throw new Error("bot suggestion should form a mention");
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: mentionAttrsFromAttachment(attachment) },
          ],
        },
      ],
    };
    expect(
      jsonContentToMarkdown(content, {
        mentionFormat: "llm",
        platform: "POSIX",
      }),
    ).toContain("@agent:Beta [agentId=bot-b]");
  });

  it("offers a thread in its bot's box, and a bot in another bot's box", () => {
    expect(entryFor("thread-b", "bot-b")?.chatId).toBe("thread-b");
    expect(entryFor("bot-a", "bot-b")?.chatId).toBe("bot-a");
  });

  it("offers nothing for a chat the task does not hold", () => {
    expect(entryFor("elsewhere", null)).toBeNull();
  });
});

describe("chatMentionableInBox", () => {
  it("allows any chat when the box has no chat yet", () => {
    expect(chatMentionableInBox("bot-a", null)).toBe(true);
    expect(chatMentionableInBox("thread-b", null)).toBe(true);
    expect(chatMentionableInBox("agent-a", null)).toBe(true);
  });

  it("allows every chat except the box's own chat", () => {
    for (const chatId of ["bot-a", "thread-b", "agent-a"]) {
      expect(chatMentionableInBox(chatId, chatId)).toBe(false);
    }
    for (const [chatId, currentChatId] of [
      ["bot-b", "thread-b"],
      ["bot-a", "agent-a"],
      ["bot-a", "agent-a2"],
      ["bot-b", "agent-t"],
      ["thread-b", "bot-b"],
      ["agent-a", "bot-a"],
      ["bot-a", "bot-b"],
    ] as const) {
      expect(chatMentionableInBox(chatId, currentChatId)).toBe(true);
    }
  });
});

describe("chats only the cloud list has", () => {
  const TEAM = "env_team";

  function cloudChat(
    chatId: string,
    title: string,
    ownerUserId: string,
  ): CloudChatSummaryV14 {
    return {
      identity: { taskId: EPIC_ID, chatId, ownerUserId },
      ownerHostId: "team-host",
      createdAt: 5,
      visibility: "task",
      title,
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 6,
      headSha256: null,
      publishedAt: null,
      throughRecordSeq: null,
      isOwnedByViewer: false,
    };
  }

  function cloudBot(
    chat: CloudChatSummaryV14,
    threads: ReadonlyArray<CloudChatSummaryV14>,
  ): TeammateTaskBot {
    return { key: chat.identity.chatId, chat, unlabelled: false, threads };
  }

  function entriesWith(
    chats: ReadonlyArray<ChatProjection>,
    cloudOnly: CloudOnlyTaskChats,
    currentChatId: string | null,
  ) {
    return taskBotMentionEntries({
      state: stateOf(chats),
      epicId: EPIC_ID,
      epicTitle: EPIC_TITLE,
      currentChatId,
      cloudOnly,
    });
  }

  it("offers a team's bot and its thread, as a mention of that chat, where the task records none", () => {
    const { bots, threads } = entriesWith(
      [],
      {
        bots: [
          cloudBot(cloudChat("team-bot", "Deploy", TEAM), [
            {
              ...cloudChat("team-thread", "Rollback", TEAM),
              chatKind: "thread",
              threadOf: "team-bot",
              parentChatId: "origin-thread",
            },
          ]),
        ],
        threads: new Map(),
      },
      null,
    );

    expect(bots).toMatchObject([
      {
        label: "Deploy",
        token: `chat:${EPIC_ID}/team-bot`,
        chatId: "team-bot",
        cloudRole: "bot",
      },
    ]);
    expect(threads).toMatchObject([
      {
        label: "Rollback",
        description: "Deploy",
        chatId: "team-thread",
        parentId: "team-bot",
        cloudRole: "thread",
      },
    ]);
  });

  it("lists a team's threads of a recorded bot after that bot's own, before the next bot's", () => {
    const { threads } = entriesWith(
      [
        ALPHA,
        BETA,
        { ...THREAD_OF_BETA, id: "thread-a", threadOf: "bot-a" },
        THREAD_OF_BETA,
      ],
      {
        bots: [],
        threads: new Map([
          ["bot-a", [cloudChat("team-thread", "Rollback", TEAM)]],
        ]),
      },
      null,
    );

    expect(threads.map((entry) => entry.chatId)).toEqual([
      "thread-a",
      "team-thread",
      "thread-b",
    ]);
  });

  it("offers a recorded thread of a team's bot the task does not record, unless it is archived", () => {
    const recorded = { ...THREAD_OF_BETA, threadOf: "team-bot" };
    const cloudOnly = {
      bots: [
        cloudBot(cloudChat("team-bot", "Deploy", TEAM), [
          cloudChat(recorded.id, "Rollback", TEAM),
        ]),
      ],
      threads: new Map(),
    };

    const live = entriesWith([recorded], cloudOnly, null);
    expect(live.threads).toMatchObject([
      { chatId: recorded.id, description: "Deploy" },
    ]);
    expect(live.unlisted).toEqual([]);
    expect(
      entriesWith([{ ...recorded, archivedAt: 500 }], cloudOnly, null).threads,
    ).toEqual([]);
  });

  it("offers neither the box's own chat, nor a recorded chat again, nor a chat on a teammate's own computer", () => {
    const { bots, threads } = entriesWith(
      [ALPHA],
      {
        bots: [
          cloudBot(cloudChat("team-bot", "Deploy", TEAM), []),
          cloudBot(cloudChat("bot-a", "Copy", TEAM), []),
          cloudBot(cloudChat("personal", "Personal", "teammate"), [
            cloudChat("personal-thread", "Theirs", "teammate"),
          ]),
        ],
        threads: new Map(),
      },
      "team-bot",
    );

    expect(bots.map((entry) => entry.label)).toEqual(["Alpha"]);
    expect(threads).toEqual([]);
  });
});
