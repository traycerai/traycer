import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import {
  summarizeTaskBots,
  type TaskBotSummary,
  type TaskChatRow,
} from "../task-bots-model";
import { taskSearchIndex, taskSearchResults } from "../task-bots-search-model";
import type { TeammateTaskBot } from "../teammate-task-chats";

// Passthrough over the real classifier that counts the chats it reads.
const classified = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/lib/bots-in-tasks", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/bots-in-tasks")>();
  return {
    ...actual,
    classifyTaskChat: (...args: Parameters<typeof actual.classifyTaskChat>) => {
      classified.count += 1;
      return actual.classifyTaskChat(...args);
    },
  };
});

beforeEach(() => {
  classified.count = 0;
});

const EPIC_ID = "task-search";
const HOST = "host-a";

function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  const parentKind: ChatParentKind =
    overrides.parentId === undefined || overrides.parentId === null
      ? "none"
      : "chat";
  return {
    id,
    title: id,
    parentId: null,
    parentKind,
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST,
    userId: "user-1",
    starterUserId: null,
    pendingMove: false,
    ...overrides,
  };
}

function bot(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return chat(id, { chatKind: "bot", ...overrides });
}

function thread(
  id: string,
  botId: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, { chatKind: "thread", threadOf: botId, ...overrides });
}

function cloudChat(input: {
  readonly chatId: string;
  readonly title: string | null;
  readonly kind: CloudChatSummaryV13["chatKind"];
  readonly threadOf?: string;
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: EPIC_ID,
      chatId: input.chatId,
      ownerUserId: "teammate",
    },
    ownerHostId: "their-host",
    createdAt: 1,
    visibility: "task",
    title: input.title,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 2,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...(input.kind === undefined ? {} : { chatKind: input.kind }),
    ...(input.threadOf === undefined ? {} : { threadOf: input.threadOf }),
  };
}

function teammateBot(): TeammateTaskBot {
  const chat = cloudChat({
    chatId: "teammate-bot",
    title: "Teammate Builder",
    kind: "bot",
  });
  return {
    key: "task-search:teammate:teammate-bot",
    chat,
    unlabelled: false,
    threads: [
      cloudChat({
        chatId: "teammate-thread",
        title: "Teammate Review",
        kind: "thread",
        threadOf: "teammate-bot",
      }),
    ],
  };
}

/** A teammate's bot its computer has not labelled yet: no `chatKind`. */
function unlabelledTeammateBot(): TeammateTaskBot {
  return {
    key: "task-search:teammate:unlabelled-bot",
    chat: cloudChat({
      chatId: "unlabelled-bot",
      title: "Quarterly planner",
      kind: undefined,
    }),
    unlabelled: true,
    threads: [],
  };
}

function messages(
  tier: "user" | "assistant",
  ...chatIds: string[]
): ChatSearchMessageMatch[] {
  return messagesOfTier(tier, chatIds);
}

function messagesOfTier(
  tier: "user" | "assistant",
  chatIds: ReadonlyArray<string>,
): ChatSearchMessageMatch[] {
  return chatIds.map((chatId, index) => ({
    epicId: EPIC_ID,
    ownerUserId: "user-1",
    chatId,
    title: `Host title ${chatId}`,
    lifecycleState: "active",
    updatedAt: index,
    matchCount: 1,
    best: {
      messageId: `${chatId}-message`,
      tier,
      createdAt: index,
      interAgent: false,
      truncated: false,
      snippet: { text: "matching message", highlights: [] },
    },
    messages: [],
  }));
}

/** Every prefix of `text`, longest last: the box as it is typed. */
function typed(text: string): string[] {
  return Array.from({ length: text.length }, (_, i) => text.slice(0, i + 1));
}

const NO_TITLES: ReadonlyMap<string, string> = new Map();

/** The options of a search that has no message answers and no named threads. */
function titlesOnly(showArchived: boolean) {
  return { showArchived, ownWords: [], threadTitles: NO_TITLES };
}

function setup(chats: TaskChatRow[], teammates: TeammateTaskBot[]) {
  const bots: ReadonlyArray<TaskBotSummary> = summarizeTaskBots({
    chats,
    uncheckedChatIds: [],
    activity: EMPTY_EPIC_AGENT_ACTIVITY,
    needsYou: new Map(),
    failures: new Map(),
  });
  return (
    query: string,
    options: {
      showArchived: boolean;
      ownWords: ChatSearchMessageMatch[];
      threadTitles: ReadonlyMap<string, string>;
    },
  ) =>
    taskSearchResults(
      taskSearchIndex({
        chats,
        uncheckedChatIds: [],
        bots,
        teammates,
        showArchived: options.showArchived,
      }),
      {
        query,
        threadTitles: options.threadTitles,
        ownWords: options.ownWords,
      },
    );
}

describe("taskSearchResults", () => {
  it("matches bot and written thread titles by the panel's displayed title, and no worker's", () => {
    const chats = [
      bot("bot", { title: "Build helper" }),
      thread("thread", "bot", { title: "Code review" }),
      chat("agent", { parentId: "thread", title: "Test runner" }),
      thread("unwritten", "bot", { title: "" }),
    ];
    const search = setup(chats, []);

    const botSubject = search("build", titlesOnly(false)).inBots[0].subject;
    expect(botSubject.kind).toBe("bot");
    if (botSubject.kind !== "bot") throw new Error("expected bot subject");
    expect(botSubject.chat.id).toBe("bot");

    const threadSubject = search("review", titlesOnly(false)).inBots[0].subject;
    expect(threadSubject.kind).toBe("thread");
    if (threadSubject.kind !== "thread")
      throw new Error("expected thread subject");
    expect(threadSubject.chat.id).toBe("thread");
    expect(threadSubject.bot.id).toBe("bot");

    expect(search("runner", titlesOnly(false))).toEqual({
      inBots: [],
      other: [],
    });
    expect(search("unwritten", titlesOnly(false)).inBots).toEqual([]);
  });

  it("keeps title rank when a row also has a message hit, then follows with message-only rows in host order", () => {
    const search = setup(
      [
        bot("bot-a", { title: "Alpha builder" }),
        bot("bot-b", { title: "Other" }),
      ],
      [],
    );
    const result = search("alpha", {
      ...titlesOnly(false),
      ownWords: messages("user", "bot-b", "bot-a"),
    });

    expect(result.inBots.map(({ key }) => key)).toEqual(["bot-a", "bot-b"]);
    expect(
      result.inBots.map(({ message }) => message?.match.chatId ?? null),
    ).toEqual(["bot-a", "bot-b"]);
  });

  it("places an archived bot's and an archived thread's message hits under other chats, and drops artifact and unknown chats", () => {
    const chats = [
      bot("bot", { title: "Builder" }),
      chat("artifact-chat", {
        title: "Artifact notes",
        parentId: "artifact-1",
        parentKind: "artifact",
      }),
      bot("archived-bot", { title: "Old helper", archivedAt: 10 }),
      thread("archived-thread", "bot", { title: "Old review", archivedAt: 5 }),
    ];
    const search = setup(chats, []);
    const result = search("unmatched-title", {
      ...titlesOnly(false),
      ownWords: messages("user", "archived-bot", "archived-thread"),
    });

    expect(result.inBots).toEqual([]);
    expect(
      result.other.map(({ key, subject }) => [
        key,
        subject.kind === "other" ? subject.titleKind : subject.kind,
      ]),
    ).toEqual([
      ["archived-bot", "bot"],
      ["archived-thread", "thread"],
    ]);
  });

  it("places an archived chat whose parent's kind is unconfirmed under other chats as a plain chat, which the bot filter does not admit", () => {
    const chats = [
      bot("bot", { title: "Xyz" }),
      chat("settled", { title: "Old root", archivedAt: 10 }),
      chat("pending", {
        title: "Old unsettled",
        parentId: "bot",
        parentKind: "unconfirmed",
        archivedAt: 11,
      }),
    ];
    const bots = summarizeTaskBots({
      chats,
      uncheckedChatIds: [],
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    const index = taskSearchIndex({
      chats,
      uncheckedChatIds: [],
      bots,
      teammates: [],
      showArchived: true,
    });

    expect(index.subjects.get("pending")).toEqual({
      kind: "other",
      chatId: "pending",
      title: "Old unsettled",
      titleKind: "chat",
    });
    const result = taskSearchResults(index, {
      query: "Old",
      threadTitles: NO_TITLES,
      ownWords: [],
    });
    expect(result.other.map(({ key }) => key)).toEqual(["settled"]);
    expect(result.inBots).toEqual([]);
  });

  it("includes archived titles only when requested and omits an empty thread title", () => {
    const search = setup(
      [
        bot("bot", { title: "Builder" }),
        thread("written", "bot", { title: "Archived review", archivedAt: 20 }),
        thread("empty", "bot", { title: "" }),
      ],
      [],
    );

    const emptyThreadMessage = search("archived", {
      ...titlesOnly(false),
      ownWords: messages("user", "empty"),
    }).inBots[0];
    expect(emptyThreadMessage.subject.kind).toBe("thread");
    if (emptyThreadMessage.subject.kind !== "thread") {
      throw new Error("expected the empty-title thread message hit");
    }
    expect(emptyThreadMessage.subject.bot.id).toBe("bot");
    expect(emptyThreadMessage.message?.match.chatId).toBe("empty");

    expect(search("archived", titlesOnly(false)).inBots).toEqual([]);
    expect(
      search("archived", titlesOnly(true)).other.map(({ key }) => key),
    ).toEqual(["written"]);
  });

  it("matches teammate bot and thread titles without manufacturing message hits", () => {
    const ownWords = messages("user", "own-bot");
    const result = setup(
      [bot("own-bot", { title: "Teammate phrase" })],
      [teammateBot()],
    )("teammate", {
      ...titlesOnly(false),
      ownWords,
    });

    expect(
      result.inBots.map(({ key, subject, message }) => [
        key,
        subject.kind,
        message,
      ]),
    ).toEqual([
      [
        "own-bot",
        "bot",
        {
          source: "own-words",
          match: ownWords[0],
        },
      ],
      ["task-search:teammate:teammate-bot", "teammate-bot", null],
      [
        "task-search:teammate:teammate-bot:teammate-thread",
        "teammate-thread",
        null,
      ],
    ]);
    expect(
      setup([], [teammateBot()])("review", titlesOnly(false)).inBots.map(
        ({ subject }) => subject.kind,
      ),
    ).toEqual(["teammate-thread"]);
  });

  it("matches an unlabelled teammate bot by its title, as a teammate's bot", () => {
    const result = setup([], [unlabelledTeammateBot()])(
      "planner",
      titlesOnly(false),
    );

    expect(
      result.inBots.map(({ key, subject }) => [key, subject.kind]),
    ).toEqual([["task-search:teammate:unlabelled-bot", "teammate-bot"]]);
    expect(
      setup([], [unlabelledTeammateBot()])("absent", titlesOnly(false)).inBots,
    ).toEqual([]);
  });

  it("returns no worker, artifact chat or unknown chat, by message or by title", () => {
    const search = setup(
      [
        bot("bot", { title: "Builder" }),
        chat("agent", { parentId: "bot", title: "Runner" }),
        chat("artifact-chat", {
          parentId: "artifact-1",
          parentKind: "artifact",
          title: "Notes",
        }),
        bot("old-bot", { title: "Old helper", archivedAt: 10 }),
        thread("old-thread", "old-bot", { title: "Old review", archivedAt: 5 }),
        chat("old-agent", { parentId: "old-thread", title: "Old runner" }),
      ],
      [],
    );
    const everyChat = ["agent", "artifact-chat", "old-agent", "unknown"];

    const ownOnly = search("nomatch", {
      ...titlesOnly(true),
      ownWords: messages("user", ...everyChat),
    });
    const byTitleKeys = ["runner", "notes", "old runner"].flatMap((query) => {
      const found = search(query, titlesOnly(true));
      return [...found.inBots, ...found.other].map(({ key }) => key);
    });

    expect(ownOnly).toEqual({ inBots: [], other: [] });
    expect(byTitleKeys).not.toContain("agent");
    expect(byTitleKeys).not.toContain("artifact-chat");
    expect(byTitleKeys).not.toContain("old-agent");
  });

  it("still returns the bot and thread beside the workers it drops, with their messages", () => {
    const search = setup(
      [
        bot("bot", { title: "Runner bot" }),
        thread("thread", "bot", { title: "Runner thread" }),
        chat("agent", { parentId: "thread", title: "Runner worker" }),
      ],
      [],
    );

    const result = search("runner", {
      ...titlesOnly(false),
      ownWords: messages("user", "bot", "thread"),
    });

    expect(
      result.inBots.map(({ key, subject, message }) => [
        key,
        subject.kind,
        message?.source,
      ]),
    ).toEqual([
      ["bot", "bot", "own-words"],
      ["thread", "thread", "own-words"],
    ]);
    expect(result.other).toEqual([]);
  });

  it("matches an untitled thread by the name given in threadTitles", () => {
    const result = setup(
      [
        bot("bot", { title: "Builder" }),
        thread("anchored", "bot", { title: "" }),
      ],
      [],
    )("quoted", {
      ...titlesOnly(false),
      threadTitles: new Map([["anchored", "Quoted passage"]]),
    });

    expect(
      result.inBots.map(({ key, subject }) => [key, subject.kind]),
    ).toEqual([["anchored", "thread"]]);
  });

  it("classifies each chat once when the index is built, not per search", () => {
    const chats = [
      bot("bot", { title: "Builder" }),
      ...Array.from({ length: 30 }, (_, n) =>
        thread(`thread-${n}`, "bot", { title: `Review ${n}` }),
      ),
    ];
    const bots = summarizeTaskBots({
      chats,
      uncheckedChatIds: [],
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    classified.count = 0;
    const index = taskSearchIndex({
      chats,
      uncheckedChatIds: [],
      bots,
      teammates: [],
      showArchived: false,
    });
    const built = classified.count;
    expect(built).toBe(chats.length);

    for (const query of [...typed("review 1"), "review 12", "builder"]) {
      taskSearchResults(index, {
        query,
        threadTitles: NO_TITLES,
        ownWords: [],
      });
    }
    expect(classified.count).toBe(built);
  });

  it("finds an untitled thread by its new name on the same index once threadTitles changes", () => {
    const chats = [
      bot("bot", { title: "Builder" }),
      thread("anchored", "bot", { title: "" }),
    ];
    const index = taskSearchIndex({
      chats,
      uncheckedChatIds: [],
      bots: summarizeTaskBots({
        chats,
        uncheckedChatIds: [],
        activity: EMPTY_EPIC_AGENT_ACTIVITY,
        needsYou: new Map(),
        failures: new Map(),
      }),
      teammates: [],
      showArchived: false,
    });
    const keysFor = (query: string, name: string) =>
      taskSearchResults(index, {
        query,
        threadTitles: new Map([["anchored", name]]),
        ownWords: [],
      }).inBots.map(({ key }) => key);

    expect(keysFor("quoted", "Quoted passage")).toEqual(["anchored"]);
    expect(keysFor("quoted", "Another excerpt")).toEqual([]);
    expect(keysFor("another", "Another excerpt")).toEqual(["anchored"]);
    expect(keysFor("quoted", "Quoted passage")).toEqual(["anchored"]);
  });

  it("returns no results for a blank query", () => {
    const result = setup([bot("bot", { title: "Builder" })], [teammateBot()])(
      "  ",
      titlesOnly(false),
    );

    expect(result).toEqual({ inBots: [], other: [] });
  });
});
