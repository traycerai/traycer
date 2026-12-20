import { beforeEach, describe, expect, it, vi } from "vitest";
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
import type { ChatRecordSummaryV112 } from "@traycer/protocol/host/epic/chat-records";
import { chatRow } from "@/hooks/chats/__tests__/title-search-host-fixture";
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
  return {
    id,
    title: id,
    parentId: null,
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

function setup(
  chats: TaskChatRow[],
  artifactIds: string[] | null,
  teammates: TeammateTaskBot[],
) {
  const bots: ReadonlyArray<TaskBotSummary> = summarizeTaskBots({
    chats,
    artifactIds,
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
        artifactIds,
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
    const search = setup(chats, [], []);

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
      }),
      bot("archived-bot", { title: "Old helper", archivedAt: 10 }),
      thread("archived-thread", "bot", { title: "Old review", archivedAt: 5 }),
    ];
    const search = setup(chats, ["artifact-1"], []);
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

  it("includes archived titles only when requested and omits an empty thread title", () => {
    const search = setup(
      [
        bot("bot", { title: "Builder" }),
        thread("written", "bot", { title: "Archived review", archivedAt: 20 }),
        thread("empty", "bot", { title: "" }),
      ],
      [],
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
      [],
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
      setup(
        [],
        [],
        [teammateBot()],
      )("review", titlesOnly(false)).inBots.map(({ subject }) => subject.kind),
    ).toEqual(["teammate-thread"]);
  });

  it("matches an unlabelled teammate bot by its title, as a teammate's bot", () => {
    const result = setup(
      [],
      [],
      [unlabelledTeammateBot()],
    )("planner", titlesOnly(false));

    expect(
      result.inBots.map(({ key, subject }) => [key, subject.kind]),
    ).toEqual([["task-search:teammate:unlabelled-bot", "teammate-bot"]]);
    expect(
      setup([], [], [unlabelledTeammateBot()])("absent", titlesOnly(false))
        .inBots,
    ).toEqual([]);
  });

  it("returns no worker, artifact chat or unknown chat, by message or by title", () => {
    const search = setup(
      [
        bot("bot", { title: "Builder" }),
        chat("agent", { parentId: "bot", title: "Runner" }),
        chat("artifact-chat", { parentId: "artifact-1", title: "Notes" }),
        bot("old-bot", { title: "Old helper", archivedAt: 10 }),
        thread("old-thread", "old-bot", { title: "Old review", archivedAt: 5 }),
        chat("old-agent", { parentId: "old-thread", title: "Old runner" }),
      ],
      ["artifact-1"],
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
      artifactIds: [],
      uncheckedChatIds: [],
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    classified.count = 0;
    const index = taskSearchIndex({
      chats,
      artifactIds: [],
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
      artifactIds: [],
      uncheckedChatIds: [],
      bots: summarizeTaskBots({
        chats,
        artifactIds: [],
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
    const result = setup(
      [bot("bot", { title: "Builder" })],
      [],
      [teammateBot()],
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
    readonly retracted: Readonly<Record<string, unknown>>;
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
    rows: ChatRecordSummaryV112[],
    chats: TaskChatRow[],
    teammates: TeammateTaskBot[],
  ) {
    return servedReading(rows, chats, teammates, SHOWING);
  }

  function servedReading(
    rows: ChatRecordSummaryV112[],
    chats: TaskChatRow[],
    teammates: TeammateTaskBot[],
    reading: Reading,
  ) {
    const bots = summarizeTaskBots({
      chats,
      artifactIds: [],
      uncheckedChatIds: [],
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    const index = taskSearchIndex({
      chats,
      artifactIds: [],
      uncheckedChatIds: [],
      bots,
      teammates,
      showArchived: reading.showArchived,
    });
    const {
      matches: titles,
      awaitsTeammates,
      awaitedOwn,
    } = servedTitleMatches({
      rows,
      subjects: index.subjects,
      chats,
      teammates,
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
      retracted: { "gone-held": "deleted", "gone-far": "deleted" },
    });

    expect(titles.map((match) => match.key)).toEqual([
      ownKey("gone-held", HOST),
      ownKey("kept", HOST),
    ]);
    expect(awaitedOwn).toEqual([]);
  });

  it("still lists a teammate's published chat whose bare id was retracted, and awaits an unmatched one as it does any", () => {
    const mate = teammateBot();
    const here = {
      ownerUserId: mate.chat.identity.ownerUserId,
      originHostId: mate.chat.ownerHostId,
      origin: "foreign" as const,
    };
    const retracted = {
      "teammate-bot": "deleted",
      "unmatched-mate": "deleted",
    };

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
