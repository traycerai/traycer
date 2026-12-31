import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import * as chatSearchFuzzy from "@/components/epic-canvas/sidebar/chat-search-fuzzy";
import {
  summarizeTaskBots,
  type TaskBotSummary,
  type TaskChatRow,
} from "../task-bots-model";
import { taskSearchIndex, taskSearchResults } from "../task-bots-search-model";
import { orderWorkers } from "../worker-index";
import { workerIndexForTest } from "./worker-index-test-helper";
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
  readonly parentChatId?: string;
  readonly ownedByViewer?: boolean;
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: EPIC_ID,
      chatId: input.chatId,
      ownerUserId: input.ownedByViewer ? "user-1" : "teammate",
    },
    ownerHostId: input.ownedByViewer ? HOST : "their-host",
    createdAt: 1,
    visibility: "task",
    title: input.title,
    isTitleEditedByUser: false,
    parentChatId: input.parentChatId ?? null,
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
  return setupWithCloud(chats, teammates, threadsOfOwnBots, []);
}

function setupWithCloud(
  chats: TaskChatRow[],
  teammates: TeammateTaskBot[],
  threadsOfOwnBots: ThreadsOfOwnBots | null,
  cloudChats: ReadonlyArray<CloudChatSummaryV13>,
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
      showWorkers?: boolean;
    },
  ) => {
    const workers =
      options.showWorkers === true ? workerIndexForTest(chats, [], null) : null;
    const workerOrder =
      workers === null
        ? null
        : orderWorkers(
            workers,
            {
              failures: new Map(),
              needs: new Map(),
              activity: EMPTY_EPIC_AGENT_ACTIVITY,
            },
            null,
          );
    return taskSearchResults(
      taskSearchIndex({
        cloudChats,
        epicId: EPIC_ID,
        viewer: "user-1",
        sessionHostId: HOST,
        includeArchivedTitles:
          options.showWorkers === true || options.showArchived,
        chats,
        census: censusOf({
          chatIds: chats.map((chat) => chat.id),
          uncheckedChatIds: [],
        }),
        bots,
        teammates,
        threadsOfOwnBots: threadsOfOwnBots ?? new Map(),
        workers,
      }),
      {
        query,
        showArchived: options.showArchived,
        workerOrder,
        ownWords: options.ownWords.map((match) => ({
          match,
          hostId: HOST,
          source: "own-words",
        })),
      },
    );
  };
}

describe("taskSearchResults", () => {
  it("keeps hidden archived titles out of the Fuse input", () => {
    const matcher = vi.spyOn(chatSearchFuzzy, "chatSearchMatcher");
    const search = setup(
      [
        bot("live", { title: "Visible helper" }),
        bot("archived", { title: "Hidden helper", archivedAt: 9 }),
      ],
      [],
      null,
    );

    try {
      search("visible", titlesOnly(false));

      expect(matcher).toHaveBeenCalledWith([
        { id: "live", title: "Visible helper" },
      ]);
    } finally {
      matcher.mockRestore();
    }
  });

  it("finds workers by title only while Show workers is on", () => {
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
    expect(threadSubject.bot?.id).toBe("bot");

    expect(search("runner", titlesOnly(false))).toEqual({
      missing: new Set(),
      inBots: [],
      other: [],
    });
    const workerResult = search("runner", {
      ...titlesOnly(false),
      showWorkers: true,
    }).inBots[0];
    expect(workerResult.subject.kind).toBe("agent");
    if (workerResult.subject.kind !== "agent")
      throw new Error("expected worker subject");
    expect(workerResult.subject.chat.id).toBe("agent");
    expect(workerResult.subject.bot.id).toBe("bot");
    expect(workerResult.subject.listedWorker).toBe(true);
    for (const showWorkers of [false, true]) {
      expect(
        search("matching", {
          ...titlesOnly(false),
          showWorkers,
          ownWords: messages("user", "agent"),
        }),
      ).toMatchObject({ inBots: [], other: [] });
    }
    expect(
      search("new thread", titlesOnly(false)).inBots.map(({ key }) => key),
    ).toEqual(["fresh"]);
  });

  it("finds a failed worker title below an archived starter", () => {
    const chats = [
      bot("bot", { title: "Quartz helper" }),
      chat("archived-starter", {
        chatKind: "agent",
        parentId: "bot",
        title: "Quartz context",
        archivedAt: 10,
      }),
      chat("failed-leaf", {
        chatKind: "agent",
        parentId: "archived-starter",
        title: "Quartz failure",
      }),
    ];
    const census = censusOf({
      chatIds: chats.map((row) => row.id),
      uncheckedChatIds: [],
    });
    const workers = workerIndexForTest(chats, [], null);
    const order = orderWorkers(
      workers,
      {
        failures: new Map([[chatFailureKey(HOST, "failed-leaf"), true]]),
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );
    const bots = summarizeTaskBots({
      chats,
      census,
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    const index = taskSearchIndex({
      cloudChats: [],
      epicId: EPIC_ID,
      viewer: "user-1",
      sessionHostId: HOST,
      includeArchivedTitles: true,
      chats,
      census,
      bots,
      teammates: [],
      threadsOfOwnBots: new Map(),
      workers,
    });
    const result = taskSearchResults(index, {
      query: "Quartz failure",
      showArchived: false,
      workerOrder: order,
      ownWords: [],
    });

    if (result.inBots[0]?.subject.kind !== "agent") {
      throw new Error("expected the failed worker title result");
    }
    expect(result.inBots[0].subject.chat.id).toBe("failed-leaf");
    expect(result.inBots[0].subject.bot.id).toBe("bot");
  });

  it("keeps the archived worker chain out until search shows archived chats", () => {
    const search = setup(
      [
        bot("bot", { title: "Helper" }),
        chat("A", {
          chatKind: "agent",
          parentId: "bot",
          title: "First worker",
        }),
        chat("B", {
          chatKind: "agent",
          parentId: "A",
          title: "Archived branch",
          archivedAt: 10,
        }),
        chat("C", {
          chatKind: "agent",
          parentId: "B",
          title: "Nested after archive",
        }),
      ],
      [],
      null,
    );
    const matches = (query: string, showArchived: boolean) =>
      search(query, {
        ...titlesOnly(showArchived),
        showWorkers: true,
      }).inBots.map(({ key, subject }) => [
        key,
        subject.kind === "agent" ? subject.bot.id : null,
      ]);

    expect(matches("archived branch", false)).toEqual([]);
    expect(matches("nested after archive", false)).toEqual([]);
    expect(matches("archived branch", true)).toEqual([["B", "bot"]]);
    expect(matches("nested after archive", true)).toEqual([["C", "bot"]]);
  });

  it("finds a worker of an archived bot only while archived chats are shown", () => {
    const search = setup(
      [
        bot("archived-bot", { title: "Old helper", archivedAt: 10 }),
        chat("archived-worker", {
          chatKind: "agent",
          parentId: "archived-bot",
          title: "Retired worker",
        }),
      ],
      [],
      null,
    );

    expect(
      search("retired", { ...titlesOnly(false), showWorkers: true }).inBots,
    ).toEqual([]);
    expect(
      search("retired", { ...titlesOnly(true), showWorkers: true }).inBots.map(
        ({ key, subject }) => [
          key,
          subject.kind === "agent" ? subject.bot.id : null,
        ],
      ),
    ).toEqual([["archived-worker", "archived-bot"]]);
  });

  it("does not title-search cloud-only workers under own or teammate bots", () => {
    const search = setupWithCloud(
      [bot("own-bot", { title: "Own helper" })],
      [teammateBot()],
      null,
      [
        cloudChat({
          chatId: "own-cloud-worker",
          title: "Cloudorbit worker",
          kind: "agent",
          parentChatId: "own-bot",
          ownedByViewer: true,
        }),
        cloudChat({
          chatId: "teammate-cloud-worker",
          title: "Teamorbit worker",
          kind: "agent",
          parentChatId: "teammate-bot",
        }),
      ],
    );

    for (const showWorkers of [false, true]) {
      expect(
        search("cloudorbit", {
          ...titlesOnly(false),
          showWorkers,
        }),
      ).toMatchObject({ inBots: [], other: [] });
      expect(
        search("teamorbit", {
          ...titlesOnly(false),
          showWorkers,
        }),
      ).toMatchObject({ inBots: [], other: [] });
    }
  });

  it("does not title-search a recorded worker owned by a teammate", () => {
    const search = setup(
      [
        bot("own-bot", { title: "Own helper" }),
        bot("teammate-bot", {
          title: "Teammate helper",
          userId: "teammate",
          hostId: "their-host",
          ownedByViewer: false,
        }),
        chat("recorded-teammate-worker", {
          chatKind: "agent",
          parentId: "teammate-bot",
          title: "Outsider worker",
          userId: "teammate",
          hostId: "their-host",
          ownedByViewer: false,
        }),
      ],
      [],
      null,
    );

    for (const showWorkers of [false, true]) {
      expect(
        search("outsider", {
          ...titlesOnly(false),
          showWorkers,
        }),
      ).toMatchObject({ inBots: [], other: [] });
    }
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
      cloudChats: [],
      epicId: EPIC_ID,
      viewer: "user-1",
      sessionHostId: HOST,
      includeArchivedTitles: true,
      chats,
      census: censusOf({
        chatIds: chats.map((chat) => chat.id),
        uncheckedChatIds: [],
      }),
      bots,
      teammates: [],
      threadsOfOwnBots: new Map(),
      workers: null,
    });

    expect(index.subjects.get("pending")).toEqual({
      kind: "other",
      chatId: "pending",
      title: "Old unsettled",
      titleKind: "chat",
      unstatedNested: false,
    });
    const result = taskSearchResults(index, {
      query: "Old",
      showArchived: true,
      workerOrder: null,
      ownWords: [],
    });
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
    expect(emptyThreadMessage.subject.bot?.id).toBe("bot");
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
          hostId: HOST,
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
              identity: {
                ...theirs.identity,
                chatId: "mine-on-theirs",
                ownerUserId: "user-1",
              },
              ownerHostId: HOST,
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

    expect(ownOnly).toEqual({
      missing: new Set([HOST]),
      inBots: [],
      other: [],
    });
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
      cloudChats: [],
      epicId: EPIC_ID,
      viewer: "user-1",
      sessionHostId: HOST,
      includeArchivedTitles: false,
      chats,
      census: censusOf({
        chatIds: chats.map((chat) => chat.id),
        uncheckedChatIds: [],
      }),
      bots,
      teammates: [],
      threadsOfOwnBots: new Map(),
      workers: null,
    });
    const built = classified.count;
    expect(built).toBe(chats.length);

    for (const query of [...typed("review 1"), "review 12", "builder"]) {
      taskSearchResults(index, {
        query,
        showArchived: false,
        workerOrder: null,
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

    expect(result).toEqual({ missing: new Set(), inBots: [], other: [] });
  });
});
