import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  threadPreviewTitle,
  type ThreadFork,
} from "@/lib/bots-in-tasks/start-thread";
import {
  BOT_ID,
  TASK_ID,
  chatRow,
  boot,
  installStartThreadLifecycle,
  type App,
  OTHER_HOST_ID,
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

  it("opens a draft of its own for each press, reusing none", async () => {
    const app = await boot();

    app.createTaskBot();
    app.createTaskBot();
    const tabs = await app.draftTabsOpen(2);

    expect(new Set(tabs.map(({ ref }) => ref.id)).size).toBe(2);
    expect(new Set(tabs.map(({ ref }) => ref.instanceId)).size).toBe(2);
    const [first, second] = await Promise.all(
      tabs.map(({ ref }) => app.storedDraft(ref.id)),
    );
    if (!first || !second) {
      throw new Error("expected both drafts to be stored");
    }
    expect(first.chatId).toBeTruthy();
    expect(first.messageId).toBeTruthy();
    expect(second.chatId).toBeTruthy();
    expect(second.messageId).toBeTruthy();
    expect(first.chatId).not.toBe(second.chatId);
    expect(first.messageId).not.toBe(second.messageId);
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

  it("two quick clicks open two drafts, as no thread is reused or deduplicated before Send", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startFreshThread();
    app.startFreshThread();
    const tabs = await app.draftTabsOpen(2);

    expect(new Set(tabs.map(({ ref }) => ref.id)).size).toBe(2);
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
});

describe("a thread's name", () => {
  it("is never taken from the message it branches from: the draft carries the anchor and the tab reads New thread", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadFrom(
      "bot-message-1",
      "The export fails on Sundays. I traced it to the cron window.",
    );
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.ref.name).toBe("New thread");
    expect(await app.storedDraft(tab.ref.id)).toMatchObject({
      thread: {
        botChatId: BOT_ID,
        anchorMessageId: "bot-message-1",
        anchorAt: 1_000,
      },
    });
  });

  it("reads New thread for a message with no text too", async () => {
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
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    const row = readComposerDraftSnapshot({
      epicId: draft?.epicId ?? "",
      chatId: draft?.chatId ?? "",
    });
    expect(row.content.content).toEqual([
      quote,
      expect.objectContaining({ type: "paragraph" }),
    ]);
    expect(row.opening).toMatchObject({
      messageId: draft?.messageId,
      thread: { anchorMessageId: "anchor" },
    });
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

    const draft = await app.storedDraft(tab.ref.id);
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    const row = readComposerDraftSnapshot({
      epicId: draft?.epicId ?? "",
      chatId: draft?.chatId ?? "",
    });
    expect(row.content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
    expect(row.draftId).toBeNull();
    expect(row.opening).not.toBeNull();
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

  it("on the bot's own host, not the task's, opens the draft on the bot's host", async () => {
    const app = await boot();
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    app.startFreshThread();
    const [tab] = await app.draftTabsOpen(1);

    expect(tab.ref.hostId).toBe(OTHER_HOST_ID);
    expect((await app.storedDraft(tab.ref.id))?.hostId).toBe(OTHER_HOST_ID);
  });
});
