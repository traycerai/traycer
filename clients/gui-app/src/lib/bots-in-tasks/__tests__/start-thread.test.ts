import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  threadPreviewTitle,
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
  OWNER_ID,
} from "./start-thread-harness";

installStartThreadLifecycle();

async function errorToasts(): Promise<string[]> {
  const { toast } = await import("sonner");
  return vi
    .mocked(toast.error)
    .mock.calls.map(([text]) => (typeof text === "string" ? text : "not text"));
}

async function clearToasts(): Promise<void> {
  const { toast } = await import("sonner");
  vi.mocked(toast.error).mockClear();
}

/** Types `text` into the stored draft `id`, as its tile's editor saves it. */
async function typeInto(app: App, id: string, text: string): Promise<void> {
  const { editChatDraft } = await import("@/stores/task-bots/chat-draft-store");
  const draft = await app.storedDraft(id);
  if (draft === undefined) throw new Error("expected the draft to be stored");
  await editChatDraft(draft, {
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
  });
}

/** The instance id of the tab the task's focused pane shows. */
async function focusedInstanceId(app: App): Promise<string | null> {
  const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
  const { collectPanes } = await import("@/stores/epics/canvas/tile-tree");
  const canvas = useEpicCanvasStore.getState().canvasByTabId[app.tabId];
  if (canvas === undefined || canvas.root === null) return null;
  const pane = collectPanes(canvas.root).find(
    (candidate) => candidate.id === canvas.activePaneId,
  );
  return pane?.activeTabId ?? null;
}

describe("Add a bot", () => {
  it("opens a draft tab in the bots pane and creates nothing: no chat tab and no chat row", async () => {
    const app = await boot();
    app.putRows([]);

    app.createTaskBot();
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.pane).toBe("bots");
    expect(tab.ref).toMatchObject({
      type: "chat-draft",
      hostId: app.taskHostId,
      name: "New bot",
    });
    expect(app.hasChatTab()).toBe(false);
    expect(app.taskChatIds()).toEqual([]);
    const draft = await app.storedDraft(tab.ref.id);
    expect(draft).toMatchObject({
      epicId: "task-start-thread",
      hostId: app.taskHostId,
      thread: null,
      fork: null,
      destination: null,
      issue: null,
      submission: null,
      revision: 0,
    });
  });

  it("focuses the unused new-bot tab instead of opening another, even after another pane took focus", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.createTaskBot();
    const [bot] = await app.draftTabsOpen(1);
    app.startFreshThread();
    await app.draftTabsOpen(2);
    expect(await focusedInstanceId(app)).not.toBe(bot.ref.instanceId);

    app.createTaskBot();

    await vi.waitFor(async () => {
      expect(await focusedInstanceId(app)).toBe(bot.ref.instanceId);
    });
    expect(app.draftTabs()).toHaveLength(2);
  });

  it("creates one draft for two presses made before the first tab is open", async () => {
    const app = await boot();
    const { createChatDraft } =
      await import("@/stores/task-bots/chat-draft-store");

    app.createTaskBot();
    app.createTaskBot();
    await app.draftTabsOpen(1);

    expect(createChatDraft).toHaveBeenCalledTimes(1);
    expect(app.draftTabs()).toHaveLength(1);
  });

  it("opens a draft of its own once the first has anything typed in it", async () => {
    const app = await boot();

    app.createTaskBot();
    const [first] = await app.draftTabsOpen(1);
    await typeInto(app, first.ref.id, "a bot for the nightly export");
    app.createTaskBot();
    const tabs = await app.draftTabsOpen(2);

    expect(new Set(tabs.map(({ ref }) => ref.id)).size).toBe(2);
    expect(new Set(tabs.map(({ ref }) => ref.instanceId)).size).toBe(2);
    const [stored1, stored2] = await Promise.all(
      tabs.map(({ ref }) => app.storedDraft(ref.id)),
    );
    if (!stored1 || !stored2) {
      throw new Error("expected both drafts to be stored");
    }
    expect(stored1.chatId).not.toBe(stored2.chatId);
    expect(stored1.messageId).not.toBe(stored2.messageId);
  });

  it("opens even where the task's computer runs an older Traycer: that is said when the draft is sent", async () => {
    const app = await boot();
    app.runOlderTraycerOnTaskHost();
    await clearToasts();

    app.createTaskBot();

    await app.draftTabsOpen(1);
    expect(await errorToasts()).toEqual([]);
  });

  it("says so, and opens nothing, when no one is signed in", async () => {
    const app = await boot();
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const { createChatDraft, useChatDrafts } =
      await import("@/stores/task-bots/chat-draft-store");
    useAuthStore.setState({ profile: null });
    vi.mocked(createChatDraft).mockClear();
    await clearToasts();

    app.createTaskBot();

    expect(vi.mocked(createChatDraft)).not.toHaveBeenCalled();
    expect(app.draftTabs()).toEqual([]);
    expect(useChatDrafts.getState().size).toBe(0);
    expect(await errorToasts()).toEqual([
      "Open this task and sign in to start a conversation.",
    ]);
  });

  it("cleans up the draft and attaches no tile when the task tab closes while saving", async () => {
    const app = await boot();
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    const { useChatDrafts } =
      await import("@/stores/task-bots/chat-draft-store");
    const cleanedUp = new Promise<string>((resolve) => {
      let createdId: string | null = null;
      const unsubscribe = useChatDrafts.subscribe((drafts) => {
        if (createdId === null && drafts.size > 0) {
          createdId = Array.from(drafts.keys())[0] ?? null;
          return;
        }
        if (createdId !== null && !drafts.has(createdId)) {
          unsubscribe();
          resolve(createdId);
        }
      });
    });

    app.createTaskBot();
    useEpicCanvasStore.getState().closeTab(app.tabId);

    const draftId = await cleanedUp;
    expect(app.draftTabs()).toEqual([]);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[app.tabId]?.tilesByInstanceId,
    ).toEqual({});
    expect(useChatDrafts.getState().size).toBe(0);
    expect(await app.storedDraft(draftId)).toBeUndefined();
  });
});

describe("the thread plus", () => {
  it("opens a draft tab for a thread of the bot, in the side pane, and creates nothing", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startFreshThread();
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.pane).toBe("other");
    expect(tab.ref).toMatchObject({
      type: "chat-draft",
      hostId: app.taskHostId,
      name: "New thread",
    });
    expect(app.hasChatTab()).toBe(false);
    expect(app.taskChatIds()).toEqual([BOT_ID]);
    expect(await app.storedDraft(tab.ref.id)).toMatchObject({
      thread: { botChatId: BOT_ID, anchorMessageId: null, anchorAt: null },
      fork: null,
    });
  });

  it("a second plus focuses the unused fresh thread of the same bot instead of opening another", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startFreshThread();
    const [thread] = await app.draftTabsOpen(1);
    app.createTaskBot();
    await app.draftTabsOpen(2);
    expect(await focusedInstanceId(app)).not.toBe(thread.ref.instanceId);

    app.startFreshThread();

    await vi.waitFor(async () => {
      expect(await focusedInstanceId(app)).toBe(thread.ref.instanceId);
    });
    expect(app.draftTabs()).toHaveLength(2);
  });

  it("opens another fresh thread once the first has anything typed in it", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startFreshThread();
    const [first] = await app.draftTabsOpen(1);
    await typeInto(app, first.ref.id, "why is the export slow?");

    app.startFreshThread();
    const tabs = await app.draftTabsOpen(2);

    expect(new Set(tabs.map(({ ref }) => ref.id)).size).toBe(2);
  });

  it("does not reuse an unused fresh thread of another bot, nor a fresh thread for a new bot", async () => {
    const app = await boot();
    const { startFreshThread } =
      await import("@/lib/bots-in-tasks/start-thread");
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) => chatRow("bot-b", {}, hostId),
    ]);
    app.startFreshThread();
    await app.draftTabsOpen(1);

    startFreshThread(TASK_ID, "bot-b");
    await app.draftTabsOpen(2);
    app.createTaskBot();
    const tabs = await app.draftTabsOpen(3);

    expect(new Set(tabs.map(({ ref }) => ref.id)).size).toBe(3);
  });

  it("opens a new draft after the last one is closed unused, and that one is deleted", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startFreshThread();
    const [first] = await app.draftTabsOpen(1);

    const { closeTaskTile } =
      await import("@/lib/bots-in-tasks/open-task-pane");
    closeTaskTile(TASK_ID, app.tabId, first.ref.instanceId);
    expect(await app.storedDraft(first.ref.id)).toBeUndefined();

    app.startFreshThread();
    const [second] = await app.draftTabsOpen(1);
    expect(second.ref.id).not.toBe(first.ref.id);
  });

  it("opens a fresh draft, not the closed one, when its tile closes while the uncached draft is looked up", async () => {
    const app = await boot();
    const { readChatDraft, useChatDrafts } =
      await import("@/stores/task-bots/chat-draft-store");
    const { closeTaskTile } =
      await import("@/lib/bots-in-tasks/open-task-pane");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startFreshThread();
    const [first] = await app.draftTabsOpen(1);
    const prior = await app.storedDraft(first.ref.id);
    expect(prior).toBeDefined();
    useChatDrafts.setState(new Map(), true);
    const lookup = Promise.withResolvers<void>();
    vi.mocked(readChatDraft).mockClear();
    vi.mocked(readChatDraft).mockImplementationOnce(() =>
      lookup.promise.then(() => prior),
    );

    app.startFreshThread();
    expect(vi.mocked(readChatDraft)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(readChatDraft)).toHaveBeenCalledWith(
      OWNER_ID,
      first.ref.id,
    );
    closeTaskTile(TASK_ID, app.tabId, first.ref.instanceId);
    expect(app.draftTabs()).toEqual([]);
    lookup.resolve();

    const [second] = await app.draftTabsOpen(1);
    expect(second.ref.id).not.toBe(first.ref.id);
    expect(second.ref.instanceId).not.toBe(first.ref.instanceId);
    expect(await app.storedDraft(first.ref.id)).toBeUndefined();
    expect(await app.storedDraft(second.ref.id)).toMatchObject({
      thread: { botChatId: BOT_ID, anchorMessageId: null },
    });
    expect(app.draftTabs()).toHaveLength(1);
  });
});

describe("a thread's name", () => {
  it("is the name the message gives it: its first sentence of three words or more, cut to five words, capitalised, and kept on the draft", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadFrom(
      "bot-message-1",
      "**the** nightly export fails on Sundays because the cron window overlaps. A second sentence follows.",
    );
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.ref.name).toBe("The nightly export fails on\u2026");
    expect(await app.storedDraft(tab.ref.id)).toMatchObject({
      anchorTitle: "The nightly export fails on\u2026",
      thread: {
        botChatId: BOT_ID,
        anchorMessageId: "bot-message-1",
        anchorAt: 1_000,
      },
    });
  });

  it("is untitled for a fresh thread, which the host names by its first message", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startFreshThread();
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.ref.name).toBe("New thread");
    expect(await app.storedDraft(tab.ref.id)).toMatchObject({
      anchorTitle: null,
    });
  });

  it("reads New thread for a message with no text", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadFrom("bot-message-2", "");
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.ref.name).toBe("New thread");
  });
});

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

describe("a thread preview's cut", () => {
  const FAMILY = "\u{1F680}\u{1F9D1}\u{1F3FD}\u200D\u{1F4BB}";

  it.each([
    [
      "inside the first emoji",
      `${"x".repeat(44)} @${FAMILY}`,
      `${"x".repeat(44)} @\u2026`,
    ],
    [
      "after the first emoji and before the multi-part one",
      `${"x".repeat(42)} @${FAMILY}`,
      `${"x".repeat(42)} @\u{1F680}\u2026`,
    ],
  ])("cuts a line %s between graphemes", (_what, line, cut) => {
    const title = threadPreviewTitle(line);

    expect(title).toBe(cut);
    expect(title.isWellFormed()).toBe(true);
  });
});

describe("a thread asked for under a bot that cannot take it", () => {
  async function refusedWith(
    prepare: (app: App) => void,
    start: (app: App) => void,
    rows: Parameters<App["putRows"]>[0],
  ): Promise<{ readonly app: App; readonly toasts: string[] }> {
    const app = await boot();
    const { createChatDraft, useChatDrafts } =
      await import("@/stores/task-bots/chat-draft-store");
    app.putRows(rows);
    prepare(app);
    vi.mocked(createChatDraft).mockClear();
    await clearToasts();
    start(app);
    expect(vi.mocked(createChatDraft)).not.toHaveBeenCalled();
    expect(app.draftTabs()).toEqual([]);
    expect(useChatDrafts.getState().size).toBe(0);
    return { app, toasts: await errorToasts() };
  }

  it("under a bot on another computer that runs an older Traycer opens no draft and says the older notice", async () => {
    const { app, toasts } = await refusedWith(
      (booted) => booted.runOlderTraycerOn(OTHER_HOST_ID),
      (booted) => booted.startFreshThread(),
      [() => chatRow(BOT_ID, {}, OTHER_HOST_ID)],
    );

    expect(app.draftTabs()).toEqual([]);
    expect(toasts).toEqual([
      "This bot is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    ]);
  });

  it.each([
    ["is archived", { archived: true, archivedAt: 3 }],
    ["states no kind, as one nothing has checked", { chatKind: undefined }],
  ] as const)(
    "under a bot that %s opens no draft and says the bot is unavailable",
    async (_why, overrides) => {
      const { app, toasts } = await refusedWith(
        () => undefined,
        (booted) => booted.startFreshThread(),
        [(hostId) => chatRow(BOT_ID, overrides, hostId)],
      );

      expect(app.draftTabs()).toEqual([]);
      expect(toasts).toEqual([
        "This bot or its computer is unavailable. Reopen the bot and try again.",
      ]);
    },
  );

  it("under a stated bot opens the draft with no toast", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    await clearToasts();

    app.startFreshThread();

    await app.draftTabsOpen(1);
    expect(await errorToasts()).toEqual([]);
  });

  it("refuses to start a thread from someone else's thread of your bot", async () => {
    const app = await boot();
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          {
            chatKind: "thread",
            threadOf: BOT_ID,
            // An admitted team thread has a different owner key but still
            // reaches the editable projection. Foreign rows are filtered out.
            ownerUserId: "env_team",
            parentChatId: BOT_ID,
          },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "refused",
      message: "You can only start a thread on your own bot.",
    });
  });

  it("on the bot's own host, not the task's, opens the draft on the bot's host", async () => {
    const app = await boot();
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    app.startFreshThread();
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.ref.hostId).toBe(OTHER_HOST_ID);
    expect((await app.storedDraft(tab.ref.id))?.hostId).toBe(OTHER_HOST_ID);
  });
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
