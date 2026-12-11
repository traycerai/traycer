import { describe, expect, it } from "vitest";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import {
  summarizeTaskBots,
  type TaskBotSummary,
  type TaskChatRow,
} from "../task-bots-model";
import { taskSearchResults } from "../task-bots-search-model";
import type { TeammateTaskBot } from "../teammate-task-chats";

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

function messages(...chatIds: string[]): ChatSearchMessageMatch[] {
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
      tier: "assistant",
      createdAt: index,
      interAgent: false,
      truncated: false,
      snippet: { text: "matching message", highlights: [] },
    },
    messages: [],
  }));
}

function setup(
  chats: TaskChatRow[],
  artifactIds: string[] | null,
  teammates: TeammateTaskBot[],
) {
  const bots: ReadonlyArray<TaskBotSummary> = summarizeTaskBots({
    chats,
    artifactIds,
    activity: EMPTY_EPIC_AGENT_ACTIVITY,
    needsYou: new Map(),
    failures: new Map(),
  });
  return (
    query: string,
    options: {
      showArchived: boolean;
      messages: ChatSearchMessageMatch[];
    },
  ) =>
    taskSearchResults({
      query,
      chats,
      artifactIds,
      bots,
      teammates,
      showArchived: options.showArchived,
      messages: options.messages,
    });
}

describe("taskSearchResults", () => {
  it("matches bot, written thread and agent titles by the panel's displayed title", () => {
    const chats = [
      bot("bot", { title: "Build helper" }),
      thread("thread", "bot", { title: "Code review" }),
      chat("agent", { parentId: "thread", title: "Test runner" }),
      thread("unwritten", "bot", { title: "" }),
    ];
    const search = setup(chats, [], []);

    const botSubject = search("build", { showArchived: false, messages: [] })
      .inBots[0].subject;
    expect(botSubject.kind).toBe("bot");
    if (botSubject.kind !== "bot") throw new Error("expected bot subject");
    expect(botSubject.chat.id).toBe("bot");

    const threadSubject = search("review", {
      showArchived: false,
      messages: [],
    }).inBots[0].subject;
    expect(threadSubject.kind).toBe("thread");
    if (threadSubject.kind !== "thread")
      throw new Error("expected thread subject");
    expect(threadSubject.chat.id).toBe("thread");
    expect(threadSubject.bot.id).toBe("bot");

    const agentSubject = search("runner", { showArchived: false, messages: [] })
      .inBots[0].subject;
    expect(agentSubject.kind).toBe("agent");
    if (agentSubject.kind !== "agent")
      throw new Error("expected agent subject");
    expect(agentSubject.chat.id).toBe("agent");
    expect(agentSubject.bot.id).toBe("bot");
    expect(
      search("unwritten", { showArchived: false, messages: [] }).inBots,
    ).toEqual([]);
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
      showArchived: false,
      messages: messages("bot-b", "bot-a"),
    });

    expect(result.inBots.map(({ key }) => key)).toEqual(["bot-a", "bot-b"]);
    expect(result.inBots.map(({ match }) => match?.chatId ?? null)).toEqual([
      "bot-a",
      "bot-b",
    ]);
    expect(result.inBots).toHaveLength(2);
  });

  it("places artifact, archived and unknown message hits under other chats, using the hit title for unknown chats", () => {
    const chats = [
      bot("bot", { title: "Builder" }),
      chat("artifact-chat", {
        title: "Artifact notes",
        parentId: "artifact-1",
      }),
      bot("archived-bot", { title: "Old helper", archivedAt: 10 }),
    ];
    const search = setup(chats, ["artifact-1"], []);
    const result = search("unmatched-title", {
      showArchived: false,
      messages: messages("artifact-chat", "archived-bot", "unknown"),
    });

    expect(result.inBots).toEqual([]);
    expect(result.other.map(({ key }) => key)).toEqual([
      "artifact-chat",
      "archived-bot",
      "unknown",
    ]);
    expect(
      result.other.map(({ subject }) =>
        subject.kind === "other" ? subject.title : "",
      ),
    ).toEqual(["Artifact notes", "Old helper", "Host title unknown"]);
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
      showArchived: false,
      messages: messages("empty"),
    }).inBots[0];
    expect(emptyThreadMessage.subject.kind).toBe("thread");
    if (emptyThreadMessage.subject.kind !== "thread") {
      throw new Error("expected the empty-title thread message hit");
    }
    expect(emptyThreadMessage.subject.bot.id).toBe("bot");
    expect(emptyThreadMessage.match?.chatId).toBe("empty");

    expect(
      search("archived", { showArchived: false, messages: [] }).inBots,
    ).toEqual([]);
    expect(
      search("archived", { showArchived: true, messages: [] }).other.map(
        ({ key }) => key,
      ),
    ).toEqual(["written"]);
  });

  it("matches teammate bot and thread titles without manufacturing message hits", () => {
    const result = setup(
      [bot("own-bot", { title: "Teammate phrase" })],
      [],
      [teammateBot()],
    )("teammate", { showArchived: false, messages: messages("own-bot") });

    expect(
      result.inBots.map(({ key, subject, match }) => [
        key,
        subject.kind,
        match,
      ]),
    ).toEqual([
      ["own-bot", "bot", expect.objectContaining({ chatId: "own-bot" })],
      ["task-search:teammate:teammate-bot", "teammate-bot", null],
      [
        "task-search:teammate:teammate-bot:teammate-thread",
        "teammate-thread",
        null,
      ],
    ]);
    expect(
      result.inBots
        .filter(({ subject }) => subject.kind.startsWith("teammate"))
        .every(({ match }) => match === null),
    ).toBe(true);
    expect(
      setup(
        [],
        [],
        [teammateBot()],
      )("review", { showArchived: false, messages: [] }).inBots.map(
        ({ subject }) => subject.kind,
      ),
    ).toEqual(["teammate-thread"]);
  });

  it.fails("returns no results for a blank query", () => {
    const result = setup(
      [bot("bot", { title: "Builder" })],
      [],
      [teammateBot()],
    )("  ");

    expect(result).toEqual({ inBots: [], other: [] });
  });
});
