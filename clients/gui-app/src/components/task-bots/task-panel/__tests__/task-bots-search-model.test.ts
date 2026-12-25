import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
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
import {
  servedTaskSearchResults,
  heldChatIs,
  servedTitleMatches,
  taskSearchIndex,
  taskSearchResults,
} from "../task-bots-search-model";
import type { ConfirmedChatDeletion } from "@/stores/epics/open-epic/store";
import type { ChatRetractions } from "@/stores/epics/open-epic/types";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { chatRow } from "@/hooks/chats/__tests__/title-search-host-fixture";
import type { TeammateTaskBot } from "../teammate-task-chats";
import type { ThreadsOfOwnBots } from "../use-teammate-task-bots";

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
  readonly ownedByViewer?: boolean;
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
    isOwnedByViewer: input.ownedByViewer ?? false,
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
    mark: null,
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

/** The options of a search that has no message answers. */
function titlesOnly(showArchived: boolean) {
  return { showArchived, ownWords: [] };
}

function setup(
  chats: TaskChatRow[],
  teammates: TeammateTaskBot[],
  threadsOfOwnBots: ThreadsOfOwnBots | null,
) {
  const bots: ReadonlyArray<TaskBotSummary> = summarizeTaskBots({
    chats,
    census: censusOf({
      chatIds: chats.map((chat) => chat.id),
      uncheckedChatIds: [],
    }),
    activity: EMPTY_EPIC_AGENT_ACTIVITY,
    needsYou: new Map(),
    failures: new Map(),
  });
  return (
    query: string,
    options: {
      showArchived: boolean;
      ownWords: ChatSearchMessageMatch[];
    },
  ) =>
    taskSearchResults(
      taskSearchIndex({
        chats,
        uncheckedChatIds: [],
        bots,
        teammates,
        threadsOfOwnBots: threadsOfOwnBots ?? new Map(),
        showArchived: options.showArchived,
      }),
      {
        query,
        ownWords: options.ownWords,
      },
    );
}

describe("taskSearchResults", () => {
  it("matches bot and thread titles by the panel's displayed title, and no worker's", () => {
    const chats = [
      bot("bot", { title: "Build helper" }),
      thread("thread", "bot", { title: "Code review" }),
      chat("agent", {
        chatKind: "agent",
        parentId: "thread",
        title: "Test runner",
      }),
      thread("fresh", "bot", { title: "" }),
    ];
    const search = setup(chats, [], null);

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
    expect(
      search("new thread", titlesOnly(false)).inBots.map(({ key }) => key),
    ).toEqual(["fresh"]);
  });

  it("finds a nested chat whose kind nobody stated, which has no row to open it from", () => {
    const search = setup(
      [
        bot("bot", { title: "Build helper" }),
        chat("nested", { parentId: "bot", title: "Harbor notes" }),
        bot("old-bot", { title: "Old helper", archivedAt: 10 }),
        chat("orphaned", { parentId: "old-bot", title: "Meadow plan" }),
        chat("put-away", {
          parentId: "bot",
          title: "Cellar list",
          archivedAt: 5,
        }),
      ],
      [],
      null,
    );
    const keys = (query: string, showArchived: boolean) => {
      const found = search(query, titlesOnly(showArchived));
      return {
        inBots: found.inBots.map(({ key }) => key),
        other: found.other.map(({ key }) => key),
      };
    };

    expect(keys("harbor", false)).toEqual({ inBots: ["nested"], other: [] });
    expect(keys("meadow", false)).toEqual({ inBots: [], other: ["orphaned"] });
    expect(keys("cellar", false)).toEqual({ inBots: [], other: [] });
    expect(keys("cellar", true)).toEqual({ inBots: [], other: ["put-away"] });
  });

  it("keeps title rank when a row also has a message hit, then follows with message-only rows in host order", () => {
    const search = setup(
      [
        bot("bot-a", { title: "Alpha builder" }),
        bot("bot-b", { title: "Other" }),
      ],
      [],
      null,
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
    const search = setup(chats, [], null);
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
      census: censusOf({
        chatIds: chats.map((row) => row.id),
        uncheckedChatIds: [],
      }),
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    const index = taskSearchIndex({
      chats,
      uncheckedChatIds: [],
      bots,
      teammates: [],
      threadsOfOwnBots: new Map(),
      showArchived: true,
    });

    expect(index.subjects.get("pending")).toEqual({
      kind: "other",
      chatId: "pending",
      hostId: "host-a",
      ownerUserId: "user-1",
      title: "Old unsettled",
      titleKind: "chat",
      unstatedNested: false,
    });
    const result = taskSearchResults(index, { query: "Old", ownWords: [] });
    expect(result.other.map(({ key }) => key)).toEqual(["settled"]);
    expect(result.inBots).toEqual([]);
  });

  it("matches no thread nobody has written in, but a written one, one whose host states nothing, one started from a message, and a never-written bot", () => {
    const search = setup(
      [
        bot("quiet-bot", { title: "Quiet helper", firstMessageAt: null }),
        thread("never", "quiet-bot", {
          title: "Quiet never review",
          firstMessageAt: null,
        }),
        thread("written", "quiet-bot", {
          title: "Quiet written review",
          firstMessageAt: 5,
        }),
        thread("older-host", "quiet-bot", { title: "Quiet older review" }),
        thread("anchored", "quiet-bot", {
          title: "Quiet anchored review",
          firstMessageAt: null,
          anchorMessageId: "message-1",
        }),
      ],
      [],
      null,
    );

    expect(
      search("quiet", titlesOnly(false))
        .inBots.map(({ key }) => key)
        .sort(),
    ).toEqual(["anchored", "older-host", "quiet-bot", "written"]);
  });

  it("includes archived titles only when requested and matches an empty thread title as New thread", () => {
    const search = setup(
      [
        bot("bot", { title: "Builder" }),
        thread("written", "bot", { title: "Archived review", archivedAt: 20 }),
        thread("empty", "bot", { title: "" }),
      ],
      [],
      null,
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
    expect(
      search("new thread", titlesOnly(false)).inBots.map(({ key }) => key),
    ).toEqual(["empty"]);
  });

  it("matches teammate bot and thread titles without manufacturing message hits", () => {
    const ownWords = messages("user", "own-bot");
    const result = setup(
      [bot("own-bot", { title: "Teammate phrase" })],
      [teammateBot()],
      null,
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
      setup(
        [],
        [teammateBot()],
        null,
      )("review", titlesOnly(false)).inBots.map(({ subject }) => subject.kind),
    ).toEqual(["teammate-thread"]);
  });

  it("finds a colleague's thread of the person's own bot, and the person's own thread of a colleague's bot, once each", () => {
    const colleagues = teammateBot();
    const [theirs] = colleagues.threads;
    const search = setup(
      [
        bot("my-bot", { title: "Builder" }),
        thread("mine-on-theirs", "teammate-bot", { title: "My review" }),
      ],
      [
        {
          ...colleagues,
          threads: [
            {
              ...theirs,
              identity: { ...theirs.identity, chatId: "mine-on-theirs" },
              title: "My review",
              isOwnedByViewer: true,
            },
          ],
        },
      ],
      new Map([["my-bot", [{ ...theirs, threadOf: "my-bot" }]]]),
    );

    const found = search("review", titlesOnly(false));

    expect(
      [...found.inBots, ...found.other]
        .map(({ subject }) => subject)
        .map((subject) => [
          subject.kind,
          subject.kind === "teammate-thread"
            ? subject.chat.identity.chatId
            : null,
        ]),
    ).toContainEqual(["teammate-thread", "teammate-thread"]);
    expect(
      [...found.inBots, ...found.other].map(({ key }) => key),
    ).toHaveLength(2);
  });

  it("matches a teammate's empty-title thread as New thread", () => {
    const bot = teammateBot();
    const [thread] = bot.threads;
    const result = setup(
      [],
      [{ ...bot, threads: [{ ...thread, title: "" }] }],
      null,
    )("new thread", titlesOnly(false));

    expect(
      result.inBots.map(({ key, subject }) => [key, subject.kind]),
    ).toEqual([
      ["task-search:teammate:teammate-bot:teammate-thread", "teammate-thread"],
    ]);
  });

  it("matches an unlabelled teammate bot by its title, as a teammate's bot", () => {
    const result = setup(
      [],
      [unlabelledTeammateBot()],
      null,
    )("planner", titlesOnly(false));

    expect(
      result.inBots.map(({ key, subject }) => [key, subject.kind]),
    ).toEqual([["task-search:teammate:unlabelled-bot", "teammate-bot"]]);
    expect(
      setup([], [unlabelledTeammateBot()], null)("absent", titlesOnly(false))
        .inBots,
    ).toEqual([]);
  });

  it("returns no worker, artifact chat or unknown chat, by message or by title", () => {
    const search = setup(
      [
        bot("bot", { title: "Builder" }),
        chat("agent", { chatKind: "agent", parentId: "bot", title: "Runner" }),
        chat("artifact-chat", {
          parentId: "artifact-1",
          parentKind: "artifact",
          title: "Notes",
        }),
        bot("old-bot", { title: "Old helper", archivedAt: 10 }),
        thread("old-thread", "old-bot", { title: "Old review", archivedAt: 5 }),
        chat("old-agent", {
          chatKind: "agent",
          parentId: "old-thread",
          title: "Old runner",
        }),
      ],
      [],
      null,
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
        chat("agent", {
          chatKind: "agent",
          parentId: "thread",
          title: "Runner worker",
        }),
      ],
      [],
      null,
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

  it("finds the person's own thread under a teammate's bot once, before and after its record arrives", () => {
    const theirs: TeammateTaskBot = {
      ...teammateBot(),
      threads: [
        cloudChat({
          chatId: "own-thread",
          title: "Release notes",
          kind: "thread",
          threadOf: "teammate-bot",
          ownedByViewer: true,
        }),
      ],
    };
    const found = (chats: TaskChatRow[]) => {
      const result = setup(chats, [theirs], null)("release", titlesOnly(false));
      return [...result.inBots, ...result.other].map(({ key, subject }) => [
        key,
        subject.kind,
      ]);
    };

    expect(found([])).toEqual([
      ["task-search:teammate:teammate-bot:own-thread", "teammate-thread"],
    ]);
    expect(
      found([thread("own-thread", "teammate-bot", { title: "Release notes" })]),
    ).toEqual([["own-thread", "other"]]);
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
      census: censusOf({
        chatIds: chats.map((chat) => chat.id),
        uncheckedChatIds: [],
      }),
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
      threadsOfOwnBots: new Map(),
      showArchived: false,
    });
    const built = classified.count;
    expect(built).toBe(chats.length);

    for (const query of [...typed("review 1"), "review 12", "builder"]) {
      taskSearchResults(index, {
        query,
        ownWords: [],
      });
    }
    expect(classified.count).toBe(built);
  });

  it("returns no results for a blank query", () => {
    const result = setup(
      [bot("bot", { title: "Builder" })],
      [teammateBot()],
      null,
    )("  ", titlesOnly(false));

    expect(result).toEqual({ inBots: [], other: [] });
  });
});

describe("servedTitleMatches and servedTaskSearchResults", () => {
  const VIEWER = "user-1";

  function row(chatId: string, overrides: Parameters<typeof chatRow>[0]) {
    return chatRow({
      chatId,
      title: chatId,
      ownerUserId: VIEWER,
      originHostId: HOST,
      chatKind: "bot",
      ...overrides,
    });
  }

  interface Reading {
    readonly readsUnheld: boolean;
    readonly showArchived: boolean;
    readonly retracted: ChatRetractions;
    readonly deleted: ReadonlyArray<ConfirmedChatDeletion>;
    readonly provisional: Readonly<Record<string, unknown>>;
  }

  const SHOWING: Reading = {
    readsUnheld: true,
    showArchived: true,
    retracted: {},
    deleted: [],
    provisional: {},
  };
  const WHOLE: Reading = { ...SHOWING, readsUnheld: false };

  function ownKey(chatId: string, hostId: string): string {
    return JSON.stringify([VIEWER, chatId, hostId]);
  }

  function served(
    rows: ChatRecordSummaryV116[],
    chats: TaskChatRow[],
    teammates: TeammateTaskBot[],
  ) {
    return servedReading(rows, chats, teammates, SHOWING);
  }

  function servedReading(
    rows: ChatRecordSummaryV116[],
    chats: TaskChatRow[],
    teammates: TeammateTaskBot[],
    reading: Reading,
  ) {
    const bots = summarizeTaskBots({
      chats,
      census: censusOf({
        chatIds: chats.map((held) => held.id),
        uncheckedChatIds: [],
      }),
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    const index = taskSearchIndex({
      chats,
      uncheckedChatIds: [],
      bots,
      teammates,
      threadsOfOwnBots: new Map(),
      showArchived: reading.showArchived,
    });
    const {
      matches: titles,
      awaitsTeammates,
      awaitedOwn,
    } = servedTitleMatches({
      query: "",
      census: censusOf({
        chatIds: chats.map((chat) => chat.id),
        uncheckedChatIds: [],
      }),
      rows,
      subjects: index.subjects,
      chats,
      teammates,
      threadsOfOwnBots: new Map(),
      viewerUserId: VIEWER,
      sessionHostId: HOST,
      ...reading,
    });
    return { index, titles, awaitsTeammates, awaitedOwn };
  }

  it("places a held chat as the panel does, and leaves out a held chat of another owner, another computer, or one being moved", () => {
    const { titles } = served(
      [
        row("mine", {}),
        row("theirs-by-owner", { ownerUserId: "someone-else" }),
        row("theirs-by-host", { originHostId: "elsewhere" }),
        row("moving", {}),
      ],
      [
        bot("mine", {}),
        bot("theirs-by-owner", {}),
        bot("theirs-by-host", {}),
        bot("moving", { pendingMove: true }),
      ],
      [],
    );

    expect(titles.map((match) => [match.key, match.subject.kind])).toEqual([
      [ownKey("mine", HOST), "bot"],
    ]);
  });

  it("matches a teammate by owner, id and computer together", () => {
    const mate = teammateBot();
    const { owner, host } = {
      owner: mate.chat.identity.ownerUserId,
      host: mate.chat.ownerHostId,
    };
    const { titles } = served(
      [
        row("teammate-bot", {
          ownerUserId: owner,
          originHostId: host,
          origin: "foreign",
        }),
        row("teammate-bot", {
          ownerUserId: owner,
          originHostId: "elsewhere",
          origin: "foreign",
        }),
        row("teammate-bot", {
          ownerUserId: "someone-else",
          originHostId: host,
          origin: "foreign",
        }),
      ],
      [],
      [mate],
    );

    expect(titles.map((match) => match.subject.kind)).toEqual(["teammate-bot"]);
    expect(titles[0].key).toBe(JSON.stringify([owner, "teammate-bot", host]));
    expect(titles[0].identity).toBeNull();
  });

  it("draws the person's own unheld bot or thread under its own owner and computer, and drops workers and other owners' chats", () => {
    const { titles } = served(
      [
        row("own-bot", {}),
        row("own-thread", { chatKind: "thread", threadOf: "own-bot" }),
        row("own-worker", { chatKind: "agent", parentChatId: "own-bot" }),
        row("their-unlisted", {
          ownerUserId: "someone-else",
          origin: "foreign",
        }),
        row("own-moving", { pendingMove: true }),
      ],
      [],
      [],
    );

    expect(
      titles.map((match) => {
        const { subject } = match;
        if (subject.kind !== "other") return [match.key, subject.kind];
        return [
          match.key,
          subject.titleKind,
          subject.ownerUserId,
          subject.hostId,
        ];
      }),
    ).toEqual([
      [ownKey("own-bot", HOST), "bot", VIEWER, HOST],
      [ownKey("own-thread", HOST), "thread", VIEWER, HOST],
    ]);
  });

  it("keeps every title in the host's order under Results, listed or not, ahead of message-only hits", () => {
    const { index, titles } = served(
      [row("unheld-first", {}), row("held-second", {})],
      [
        bot("held-second", {}),
        bot("held-third", {}),
        bot("held-archived", { archivedAt: 5 }),
      ],
      [],
    );
    const hit = (chatId: string) => messages("assistant", chatId)[0];

    const results = servedTaskSearchResults(index, {
      titles,
      ownWords: [hit("held-third"), hit("held-second"), hit("held-archived")],
      messageHostId: HOST,
      viewerUserId: VIEWER,
    });

    expect(results.inBots.map((result) => result.key)).toEqual([
      ownKey("unheld-first", HOST),
      ownKey("held-second", HOST),
      "held-third",
    ]);
    expect(results.inBots[1].message?.match.chatId).toBe("held-second");
    expect(results.inBots[0].message).toBeNull();
    expect(results.other.map((result) => result.key)).toEqual([
      "held-archived",
    ]);
  });

  it("carries a message hit once, to its chat's title row only when the owner is the same", () => {
    const { index, titles } = served([row("mine", {})], [bot("mine", {})], []);
    const foreign = {
      ...messages("assistant", "mine")[0],
      ownerUserId: "someone-else",
    };

    const results = servedTaskSearchResults(index, {
      titles,
      ownWords: [foreign],
      messageHostId: HOST,
      viewerUserId: VIEWER,
    });

    expect(results.inBots).toHaveLength(1);
    expect(results.inBots[0].message).toBeNull();
  });

  it("draws an own row the task does not hold only where the task reads chats by id, and as the held row once the task holds it", () => {
    const rows = [row("unheld-one", {}), row("held-one", {})];
    const chats = [bot("held-one", {})];

    const whole = servedReading(rows, chats, [], WHOLE).titles;
    const read = servedReading(rows, chats, [], SHOWING).titles;

    expect(whole.map((match) => match.key)).toEqual([ownKey("held-one", HOST)]);
    expect(read.map((match) => match.key)).toEqual([
      ownKey("unheld-one", HOST),
      ownKey("held-one", HOST),
    ]);
  });

  it("reads a held chat that names no computer as the session's", () => {
    const chats = [bot("nameless", { hostId: null })];

    const here = served([row("nameless", {})], chats, []).titles;
    const elsewhere = served(
      [row("nameless", { originHostId: "host-b" })],
      chats,
      [],
    ).titles;

    expect(here.map((match) => match.key)).toEqual([ownKey("nameless", HOST)]);
    expect(elsewhere).toEqual([]);
  });

  it("lists a teammate's row beside a held chat of the same id on another computer, and drops an own row there", () => {
    const mate = teammateBot();
    const chats = [bot("teammate-bot", {})];

    const { titles } = served(
      [
        row("teammate-bot", {
          ownerUserId: mate.chat.identity.ownerUserId,
          originHostId: mate.chat.ownerHostId,
          origin: "foreign",
        }),
        row("teammate-bot", { originHostId: "host-b" }),
      ],
      chats,
      [mate],
    );

    expect(titles.map((match) => match.subject.kind)).toEqual(["teammate-bot"]);
  });

  it("shows no archived teammate row, and awaits none", () => {
    const mate = teammateBot();

    const { titles, awaitsTeammates } = served(
      [
        row("teammate-bot", {
          ownerUserId: mate.chat.identity.ownerUserId,
          originHostId: mate.chat.ownerHostId,
          origin: "foreign",
          archived: true,
          archivedAt: 4,
        }),
      ],
      [],
      [mate],
    );

    expect(titles).toEqual([]);
    expect(awaitsTeammates).toBe(false);
  });

  it.each([
    {
      name: "an unarchived teammate row the cloud list lacks",
      archived: false,
      owner: "someone-else",
      awaits: true,
    },
    {
      name: "an archived teammate row the cloud list lacks",
      archived: true,
      owner: "someone-else",
      awaits: false,
    },
    { name: "an own row", archived: false, owner: VIEWER, awaits: false },
  ])("awaits teammates for $name: $awaits", ({ archived, owner, awaits }) => {
    const { awaitsTeammates } = served(
      [
        row("absent-one", {
          ownerUserId: owner,
          origin: owner === VIEWER ? "own" : "foreign",
          archived,
          archivedAt: archived ? 4 : null,
        }),
      ],
      [],
      [],
    );

    expect(awaitsTeammates).toBe(awaits);
  });

  it("gives a title row a message hit only from the host the chat is on, and the hit stands nowhere else", () => {
    const chats = [
      thread("away-thread", "bot-here", { hostId: "host-b" }),
      bot("bot-here", {}),
      thread("nameless-thread", "bot-here", { hostId: null }),
    ];
    const { index, titles } = served(
      [
        row("away-thread", { chatKind: "thread", originHostId: "host-b" }),
        row("nameless-thread", { chatKind: "thread" }),
      ],
      chats,
      [],
    );

    const results = servedTaskSearchResults(index, {
      titles,
      ownWords: [
        ...messages("assistant", "away-thread"),
        ...messages("assistant", "nameless-thread"),
      ],
      messageHostId: HOST,
      viewerUserId: VIEWER,
    });

    expect(
      results.inBots.map((result) => [result.key, result.message !== null]),
    ).toEqual([
      [ownKey("away-thread", "host-b"), false],
      [ownKey("nameless-thread", HOST), true],
    ]);
    expect(results.other).toEqual([]);
  });
  it.each([
    {
      name: "an own bot the task does not hold",
      rows: [row("far", {})],
      own: true,
    },
    {
      name: "an env-owned own row the task does not hold",
      rows: [row("far", { ownerUserId: "env_team" })],
      own: true,
    },
    {
      name: "an own worker the task does not hold",
      rows: [row("far", { chatKind: "agent", parentChatId: "x" })],
      own: false,
    },
    {
      name: "an own row the task holds",
      rows: [row("held", {})],
      own: false,
    },
  ])(
    "awaits an own chat the task has yet to hold for $name: $own",
    ({ rows, own }) => {
      const chats = [bot("held", {})];

      const whole = servedReading(rows, chats, [], WHOLE);
      const read = servedReading(rows, chats, [], SHOWING);

      expect(whole.awaitedOwn).toEqual(
        own ? [JSON.stringify([rows[0].ownerUserId, "far", HOST])] : [],
      );
      expect(read.awaitedOwn).toEqual([]);
      expect(whole.awaitsTeammates).toBe(false);
    },
  );

  it("draws an env-owned own row as the person's own, under the owner the row names", () => {
    const { titles } = served(
      [row("far", { ownerUserId: "env_team" })],
      [],
      [],
    );

    expect(titles).toHaveLength(1);
    expect(titles[0].subject).toMatchObject({
      kind: "other",
      ownerUserId: "env_team",
    });
  });

  it("reads a held chat that names no owner as the viewer's, and no other's", () => {
    const chats = [bot("ownerless", { userId: null })];

    const mine = served([row("ownerless", {})], chats, []).titles;
    const theirs = served(
      [row("ownerless", { ownerUserId: "someone-else", origin: "foreign" })],
      chats,
      [],
    ).titles;

    expect(mine.map((match) => match.key)).toEqual([ownKey("ownerless", HOST)]);
    expect(theirs).toEqual([]);
  });

  it("lists a teammate's row beside a held chat of the same id being moved, and drops an own row of the held chat", () => {
    const mate = teammateBot();
    const chats = [bot("teammate-bot", { pendingMove: true })];

    const { titles } = served(
      [
        row("teammate-bot", {
          ownerUserId: mate.chat.identity.ownerUserId,
          originHostId: mate.chat.ownerHostId,
          origin: "foreign",
        }),
        row("teammate-bot", {}),
      ],
      chats,
      [mate],
    );

    expect(titles.map((match) => match.subject.kind)).toEqual(["teammate-bot"]);
  });
  it("drops an own row whose id was retracted and the task does not hold, without awaiting it, and leaves held rows alone", () => {
    const rows = [row("gone-held", {}), row("gone-far", {}), row("kept", {})];
    const chats = [bot("gone-held", {}), bot("kept", {})];

    const { titles, awaitedOwn } = servedReading(rows, chats, [], {
      ...WHOLE,
      retracted: {
        "gone-held": { [HOST]: { [VIEWER]: "deleted" } },
        "gone-far": { [HOST]: { [VIEWER]: "deleted" } },
      },
    });

    expect(titles.map((match) => match.key)).toEqual([
      ownKey("gone-held", HOST),
      ownKey("kept", HOST),
    ]);
    expect(awaitedOwn).toEqual([]);
  });

  it("still lists a teammate's published chat that shares its id with a retracted own copy, and awaits an unmatched one as it does any", () => {
    const mate = teammateBot();
    const here = {
      ownerUserId: mate.chat.identity.ownerUserId,
      originHostId: mate.chat.ownerHostId,
      origin: "foreign" as const,
    };
    const ownCopy = { [HOST]: { [VIEWER]: "deleted" } } as const;
    const retracted = { "teammate-bot": ownCopy, "unmatched-mate": ownCopy };

    const { titles, awaitsTeammates } = servedReading(
      [
        row("teammate-bot", here),
        row("unmatched-mate", { ownerUserId: "dana-user", origin: "foreign" }),
      ],
      [],
      [mate],
      { ...SHOWING, retracted },
    );

    expect(titles.map((match) => match.subject.kind)).toEqual(["teammate-bot"]);
    expect(awaitsTeammates).toBe(true);
  });

  it.each([
    {
      name: "the same chat",
      deletion: { ownerUserId: VIEWER, originHostId: HOST, chatId: "gone" },
      left: false,
    },
    {
      name: "another computer's",
      deletion: { ownerUserId: VIEWER, originHostId: "host-b", chatId: "gone" },
      left: true,
    },
    {
      name: "another owner's",
      deletion: {
        ownerUserId: "someone-else",
        originHostId: HOST,
        chatId: "gone",
      },
      left: true,
    },
    {
      name: "another id's",
      deletion: { ownerUserId: VIEWER, originHostId: HOST, chatId: "other" },
      left: true,
    },
  ])(
    "leaves out a row only for a confirmed deletion of $name: $left",
    ({ deletion, left }) => {
      const { titles, awaitedOwn } = servedReading([row("gone", {})], [], [], {
        ...WHOLE,
        deleted: [deletion],
      });

      expect(awaitedOwn).toEqual(left ? [ownKey("gone", HOST)] : []);
      expect(titles).toEqual([]);
    },
  );

  it.each([
    { showArchived: false, kept: [] },
    {
      showArchived: true,
      kept: [JSON.stringify(["user-1", "arch", "host-a"])],
    },
  ])(
    "places a held archived chat only while archived chats show: $showArchived",
    ({ showArchived, kept }) => {
      const { titles } = servedReading(
        [row("arch", {})],
        [bot("arch", { archivedAt: 5 })],
        [],
        { ...SHOWING, showArchived },
      );

      expect(titles.map((match) => match.key)).toEqual(kept);
    },
  );

  it("keys a teammate's match by the row's identity, so another computer's row of the id is another result", () => {
    const mate = teammateBot();
    const here = {
      ownerUserId: mate.chat.identity.ownerUserId,
      originHostId: mate.chat.ownerHostId,
      origin: "foreign" as const,
    };

    const { titles } = served([row("teammate-bot", here)], [], [mate]);

    expect(
      titles.map((match) => [match.key, match.subject.kind, match.identity]),
    ).toEqual([
      [
        JSON.stringify([here.ownerUserId, "teammate-bot", here.originHostId]),
        "teammate-bot",
        null,
      ],
    ]);
  });

  it("names the chat a host row of the person's own matched, held or not", () => {
    const { titles } = served(
      [row("far", {}), row("near", {})],
      [bot("near", {})],
      [],
    );

    expect(titles.map((match) => match.identity)).toEqual([
      { chatId: "far", ownerUserId: VIEWER, hostId: HOST },
      { chatId: "near", ownerUserId: VIEWER, hostId: HOST },
    ]);
  });

  it.each([
    { name: "a held host", held: { hostId: HOST, userId: VIEWER }, is: true },
    { name: "no held host", held: { hostId: null, userId: VIEWER }, is: true },
    { name: "no held owner", held: { hostId: HOST, userId: null }, is: true },
    {
      name: "another host",
      held: { hostId: "host-b", userId: VIEWER },
      is: false,
    },
    {
      name: "another owner",
      held: { hostId: HOST, userId: "other" },
      is: false,
    },
    {
      name: "no host, another session",
      held: { hostId: null, userId: VIEWER },
      session: "host-b",
      is: false,
    },
  ])("heldChatIs: $name is $is", ({ held, is, session }) => {
    expect(
      heldChatIs(
        held,
        { chatId: "x", ownerUserId: VIEWER, hostId: HOST },
        { sessionHostId: session ?? HOST, viewerUserId: VIEWER },
      ),
    ).toBe(is);
  });

  it("merges the viewer's message hit into a held chat that names no owner, and not another owner's", () => {
    const chats = [bot("ownerless", { userId: null })];
    const { index, titles } = served([row("ownerless", {})], chats, []);
    const theirs = {
      ...messages("assistant", "ownerless")[0],
      ownerUserId: "someone-else",
    };

    const mine = servedTaskSearchResults(index, {
      titles,
      ownWords: messages("assistant", "ownerless"),
      messageHostId: HOST,
      viewerUserId: VIEWER,
    });
    const other = servedTaskSearchResults(index, {
      titles,
      ownWords: [theirs],
      messageHostId: HOST,
      viewerUserId: VIEWER,
    });

    expect(mine.inBots[0].message).not.toBeNull();
    expect(other.inBots[0].message).toBeNull();
    expect(other.other).toEqual([]);
  });
  it("finds by its title a nested chat the task holds with no stated kind, and no held worker", () => {
    const nested = { chatKind: "agent", parentChatId: "bot" } as const;
    const { index, titles } = served(
      [row("unstated", nested), row("worker", nested)],
      [
        bot("bot", {}),
        chat("unstated", { parentId: "bot" }),
        chat("worker", { parentId: "bot", chatKind: "agent" }),
      ],
      [],
    );

    const results = servedTaskSearchResults(index, {
      titles,
      ownWords: [],
      messageHostId: HOST,
      viewerUserId: VIEWER,
    });

    expect(results.inBots.map((result) => result.key)).toEqual([
      ownKey("unstated", HOST),
    ]);
    expect(results.other).toEqual([]);
  });
  it("waits for the first answer on an own row under the id of a provisional held chat, drawing none from it, as it does for a chat not held", () => {
    const { titles, awaitedOwn } = servedReading(
      [row("carried", { originHostId: "host-b" })],
      [bot("carried", {})],
      [],
      { ...SHOWING, provisional: { carried: HOST } },
    );

    expect(titles).toEqual([]);
    expect(awaitedOwn).toEqual([ownKey("carried", "host-b")]);
  });

  it("still shows a teammate's published row under the id of a provisional held chat", () => {
    const mate = teammateBot();

    const { titles, awaitedOwn } = servedReading(
      [
        row("teammate-bot", {
          ownerUserId: mate.chat.identity.ownerUserId,
          originHostId: mate.chat.ownerHostId,
          origin: "foreign",
        }),
      ],
      [bot("teammate-bot", {})],
      [mate],
      { ...SHOWING, provisional: { "teammate-bot": HOST } },
    );

    expect(titles.map((match) => match.subject.kind)).toEqual(["teammate-bot"]);
    expect(awaitedOwn).toEqual([]);
  });
});
