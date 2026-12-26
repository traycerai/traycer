import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  viewersThreadAt,
  viewerThreadsAt,
  type ThreadFork,
} from "@/lib/bots-in-tasks/start-thread";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  BOT_ID,
  TASK_ID,
  THREAD_ID,
  chatRow,
  boot,
  installStartThreadLifecycle,
  type App,
  OTHER_HOST_ID,
} from "./start-thread-harness";

installStartThreadLifecycle();

describe("a thread quoted from a message", () => {
  const quote = buildQuoteBlockquote({
    text: "Question?",
    fenceLanguage: null,
  });

  it("opens with the quote before an empty paragraph, as a draft nothing was sent for", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadWithDraft(
      { messageId: "anchor", text: "Question?" },
      { draft: quote, fork: null },
    );
    const [tab] = await app.draftTabsOpen(1);

    const draft = await app.storedDraft(tab.ref.id);
    expect(draft?.content.content).toEqual([
      quote,
      expect.objectContaining({ type: "paragraph" }),
    ]);
    expect(draft?.thread?.anchorMessageId).toBe("anchor");
    expect(app.taskChatIds()).toEqual([BOT_ID]);
  });

  it("opens with only an empty paragraph where no quote is supplied", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadWithDraft(
      { messageId: "anchor", text: "Question?" },
      { draft: null, fork: null },
    );
    const [tab] = await app.draftTabsOpen(1);

    expect((await app.storedDraft(tab.ref.id))?.content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });
});

describe("a thread forked from its bot or from a thread of it", () => {
  const BOT_FORK: ThreadFork = {
    forkSource: {
      boundary: "assistantMessage",
      sourceChatId: BOT_ID,
      assistantMessageId: "assistant-1",
      interviewBlockId: "block-1",
      carriedInterviews: "settled",
      sourceOwnerUserId: null,
    },
    worktreeIntent: null,
    titlePrefix: null,
  };

  const THREAD_INTENT: WorktreeIntent = {
    entries: [
      {
        kind: "local",
        workspacePath: "/repo",
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  };

  it("keeps the anchor and the fork source together in the draft, and creates nothing", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startForkedThread(
      { messageId: "block-1", text: "Enable caching?" },
      BOT_FORK,
    );
    const [tab] = await app.draftTabsOpen(1);

    expect(await app.storedDraft(tab.ref.id)).toMatchObject({
      thread: {
        botChatId: BOT_ID,
        anchorMessageId: "block-1",
        anchorAt: 1_000,
      },
      fork: BOT_FORK,
    });
    expect(app.taskChatIds()).toEqual([BOT_ID]);
  });

  it("keeps a sibling thread's workspace with an unanchored fork of that thread", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const fork: ThreadFork = {
      forkSource: { ...BOT_FORK.forkSource, sourceChatId: "sibling-thread" },
      worktreeIntent: THREAD_INTENT,
      titlePrefix: "Cross Question",
    };

    app.startForkedThread(null, fork);
    const [tab] = await app.draftTabsOpen(1);

    const draft = await app.storedDraft(tab.ref.id);
    expect(draft?.thread?.anchorMessageId).toBeNull();
    expect(draft?.fork).toEqual(fork);
    expect(tab.ref.name).toBe("Cross Question");
  });

  it("prefixes the draft tab name from the quote when titlePrefix is set", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadWithDraft(
      { messageId: "block-1", text: "Enable caching?" },
      {
        draft: {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Staging: Enable caching?" }],
            },
          ],
        },
        fork: { ...BOT_FORK, titlePrefix: "Cross Question" },
      },
    );
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.ref.name).toBe("Cross Question - Staging: Enable caching?");
  });

  it("keeps no fork source from the bot's thread plus or a message's thread", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startFreshThread();
    app.startThreadFrom("bot-message-1", "A sentence.");
    const tabs = await app.draftTabsOpen(2);

    const drafts = await Promise.all(
      tabs.map(({ ref }) => app.storedDraft(ref.id)),
    );
    expect(drafts.map((draft) => draft?.fork)).toEqual([null, null]);
  });

  const EXISTING_ANCHORED_ROWS = [
    (hostId: string) => chatRow(BOT_ID, {}, hostId),
    (hostId: string) =>
      chatRow(
        THREAD_ID,
        {
          chatKind: "thread",
          threadOf: BOT_ID,
          parentChatId: BOT_ID,
          anchorMessageId: "block-1",
        },
        hostId,
      ),
  ];

  const ADMITTED_TEAM_THREAD_ID = "env-team-thread";
  const admittedTeamThreadAtBlock1 = (hostId: string) =>
    chatRow(
      ADMITTED_TEAM_THREAD_ID,
      {
        chatKind: "thread",
        threadOf: BOT_ID,
        ownerUserId: "env_team",
        origin: "own",
        parentChatId: BOT_ID,
        anchorMessageId: "block-1",
        createdAt: 5,
      },
      hostId,
    );

  it("opens an existing viewer thread for a plain anchored open and creates no draft", async () => {
    const app = await boot();
    const { createChatDraft } =
      await import("@/stores/task-bots/chat-draft-store");
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    app.putRows(EXISTING_ANCHORED_ROWS);
    vi.mocked(createChatDraft).mockClear();

    app.startThreadFrom("block-1", "Enable caching?");

    expect(vi.mocked(createChatDraft)).not.toHaveBeenCalled();
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[app.tabId]
          ?.tilesByInstanceId ?? {},
      ),
    ).toEqual([expect.objectContaining({ type: "chat", id: THREAD_ID })]);
  });

  it("opens a draft instead of an admitted team thread at the anchor when no viewer thread exists", async () => {
    const app = await boot();
    const { __getOpenEpicRegistryForTests } =
      await import("@/lib/registries/epic-session-registry");
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      admittedTeamThreadAtBlock1,
    ]);
    expect(
      __getOpenEpicRegistryForTests().peek(TASK_ID)?.store.getState().chats
        .byId[ADMITTED_TEAM_THREAD_ID]?.ownedByViewer,
    ).toBe(true);

    app.startThreadFrom("block-1", "Enable caching?");
    const [tab] = await app.draftTabsOpen(1);

    expect(app.hasChatTab()).toBe(false);
    expect((await app.storedDraft(tab.ref.id))?.thread).toEqual({
      botChatId: BOT_ID,
      anchorMessageId: "block-1",
      anchorAt: 1_000,
    });
  });

  it("opens the viewer's later thread at the anchor rather than an earlier admitted team thread", async () => {
    const app = await boot();
    const { __getOpenEpicRegistryForTests } =
      await import("@/lib/registries/epic-session-registry");
    const { createChatDraft } =
      await import("@/stores/task-bots/chat-draft-store");
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      admittedTeamThreadAtBlock1,
      (hostId) =>
        chatRow(
          THREAD_ID,
          {
            chatKind: "thread",
            threadOf: BOT_ID,
            parentChatId: BOT_ID,
            anchorMessageId: "block-1",
            createdAt: 20,
          },
          hostId,
        ),
    ]);
    expect(
      __getOpenEpicRegistryForTests().peek(TASK_ID)?.store.getState().chats
        .byId[ADMITTED_TEAM_THREAD_ID]?.ownedByViewer,
    ).toBe(true);
    vi.mocked(createChatDraft).mockClear();

    app.startThreadFrom("block-1", "Enable caching?");

    expect(vi.mocked(createChatDraft)).not.toHaveBeenCalled();
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[app.tabId]
          ?.tilesByInstanceId ?? {},
      ),
    ).toEqual([expect.objectContaining({ type: "chat", id: THREAD_ID })]);
  });

  const ANCHORED_QUOTE = buildQuoteBlockquote({
    text: "Enable caching?",
    fenceLanguage: null,
  });

  it.each([
    {
      label: "a fork and a draft",
      fork: BOT_FORK,
      draft: ANCHORED_QUOTE,
    },
    {
      label: "a fork without a draft",
      fork: BOT_FORK,
      draft: null,
    },
    {
      label: "a draft without a fork",
      fork: null,
      draft: ANCHORED_QUOTE,
    },
  ])(
    "opens a draft tab instead of the existing anchored thread when given $label",
    async ({ fork, draft }) => {
      const app = await boot();
      app.putRows(EXISTING_ANCHORED_ROWS);

      app.startThreadWithDraft(
        { messageId: "block-1", text: "Enable caching?" },
        { draft, fork },
      );
      const [tab] = await app.draftTabsOpen(1);

      expect(app.hasChatTab()).toBe(false);
      const stored = await app.storedDraft(tab.ref.id);
      expect(stored).toMatchObject({
        thread: {
          botChatId: BOT_ID,
          anchorMessageId: "block-1",
          anchorAt: 1_000,
        },
        fork,
      });
      expect(stored?.content.content).toEqual(
        draft === null
          ? [expect.objectContaining({ type: "paragraph" })]
          : [draft, expect.objectContaining({ type: "paragraph" })],
      );
    },
  );
});

describe("the viewer's threads from one message of a bot", () => {
  const ANCHOR = "block-1";

  const threadRow =
    (id: string, createdAt: number, overrides: Parameters<typeof chatRow>[1]) =>
    (hostId: string) =>
      chatRow(
        id,
        {
          chatKind: "thread",
          threadOf: BOT_ID,
          parentChatId: BOT_ID,
          anchorMessageId: ANCHOR,
          createdAt,
          ...overrides,
        },
        hostId,
      );

  /** The task's projections of `rows`, as a map holding `ids` in that order. */
  async function chatsOf(
    rows: Parameters<App["putRows"]>[0],
    ids: readonly string[],
  ): Promise<Record<string, ChatProjection>> {
    const app = await boot();
    const { __getOpenEpicRegistryForTests } =
      await import("@/lib/registries/epic-session-registry");
    app.putRows(rows);
    const byId = __getOpenEpicRegistryForTests().peek(TASK_ID)?.store.getState()
      .chats.byId;
    if (byId === undefined) throw new Error("expected the task to be open");
    return Object.fromEntries(
      ids.map((id) => {
        if (!Object.hasOwn(byId, id)) throw new Error(`expected chat ${id}`);
        return [id, byId[id]];
      }),
    );
  }

  const idsAt = (chats: Record<string, ChatProjection>, botId: string) =>
    viewerThreadsAt(chats, botId, ANCHOR).map(({ id }) => id);

  it("lists each in the map's order and opens the earliest created, the first of two created together", async () => {
    const chats = await chatsOf(
      [
        (hostId) => chatRow(BOT_ID, {}, hostId),
        threadRow("late", 30, {}),
        threadRow("tie-first", 10, {}),
        threadRow("tie-second", 10, {}),
        threadRow("elsewhere", 1, { anchorMessageId: "block-2" }),
      ],
      [BOT_ID, "late", "tie-first", "tie-second", "elsewhere"],
    );

    expect(idsAt(chats, BOT_ID)).toEqual(["late", "tie-first", "tie-second"]);
    expect(viewersThreadAt(chats, BOT_ID, ANCHOR)).toBe(chats["tie-first"]);
  });

  it.each([
    ["is not the viewer's", { ownedByViewer: false }],
    ["is archived", { archivedAt: 5 }],
    ["states no computer", { hostId: null }],
    ["has another owner", { userId: "env_team" }],
  ] as const)("leaves out a thread that %s", async (_why, change) => {
    const chats = await chatsOf(
      [
        (hostId) => chatRow(BOT_ID, {}, hostId),
        threadRow("kept", 10, {}),
        threadRow("left-out", 5, {}),
      ],
      [BOT_ID, "kept", "left-out"],
    );

    expect(
      idsAt(
        { ...chats, "left-out": { ...chats["left-out"], ...change } },
        BOT_ID,
      ),
    ).toEqual(["kept"]);
  });

  it("keeps a thread that moved to another computer than its bot", async () => {
    const chats = await chatsOf(
      [(hostId) => chatRow(BOT_ID, {}, hostId), threadRow("moved", 5, {})],
      [BOT_ID, "moved"],
    );
    const moved = { ...chats["moved"], hostId: OTHER_HOST_ID };

    expect(viewersThreadAt({ ...chats, moved }, BOT_ID, ANCHOR)).toBe(moved);
  });

  it("gives each bot only its own threads where two bots have threads from the same message id, and none for a missing bot", async () => {
    const chats = await chatsOf(
      [
        (hostId) => chatRow(BOT_ID, {}, hostId),
        (hostId) => chatRow("bot-b", {}, hostId),
        threadRow("a-thread", 10, {}),
        threadRow("b-thread", 5, { threadOf: "bot-b", parentChatId: "bot-b" }),
      ],
      [BOT_ID, "bot-b", "a-thread", "b-thread"],
    );

    expect(idsAt(chats, BOT_ID)).toEqual(["a-thread"]);
    expect(idsAt(chats, "bot-b")).toEqual(["b-thread"]);
    expect(idsAt(chats, "bot-missing")).toEqual([]);
    expect(viewersThreadAt(chats, "bot-missing", ANCHOR)).toBeNull();
  });

  it("answers for the map it is given: a replaced map is read afresh and the one it replaced still answers as before", async () => {
    const before = await chatsOf(
      [
        (hostId) => chatRow(BOT_ID, {}, hostId),
        threadRow("first", 10, {}),
        threadRow("second", 20, {}),
        threadRow("third", 30, {}),
      ],
      [BOT_ID, "first", "second", "third"],
    );
    expect(idsAt(before, BOT_ID)).toEqual(["first", "second", "third"]);

    const { third, ...rest } = before;
    const after = {
      ...rest,
      first: { ...before.first, archivedAt: 5 },
      fourth: { ...third, id: "fourth", createdAt: 1 },
    };

    expect(idsAt(after, BOT_ID)).toEqual(["second", "fourth"]);
    expect(viewersThreadAt(after, BOT_ID, ANCHOR)).toBe(after.fourth);
    expect(idsAt(before, BOT_ID)).toEqual(["first", "second", "third"]);
    expect(viewersThreadAt(before, BOT_ID, ANCHOR)).toBe(before.first);
  });
});
