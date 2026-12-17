import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  threadPreviewTitle,
  type ThreadFork,
} from "@/lib/bots-in-tasks/start-thread";
import { OLDER_TASK_COMPUTER_NOTICE } from "@/lib/bots-in-tasks/older-computer";
import {
  BOT_ID,
  chatRow,
  boot,
  settle,
  installStartThreadLifecycle,
  type App,
  OTHER_HOST_ID,
} from "./start-thread-harness";

installStartThreadLifecycle();

describe("the thread plus", () => {
  it("two quick clicks on the thread plus make one thread", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startFreshThread();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const threadId = app.createChatRequests[0].chatId;
    expect(app.chatTabIds()).toEqual([threadId]);
    const session = app.acquireSession(threadId);

    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    session.loadEmpty();
    await settle();
    expect(app.chatTabIds()).toEqual([threadId]);
  });

  it("a fresh thread whose tab is closed unused is kept, and the next thread plus makes a new one", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.mountWatcher();
    app.startFreshThread();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const threadId = app.createChatRequests[0].chatId;
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          threadId,
          { parentChatId: BOT_ID, threadOf: BOT_ID, chatKind: "thread" },
          hostId,
        ),
    ]);
    app.acquireSession(threadId).loadEmpty();
    await settle();

    app.closeChatTab(threadId);
    await settle();

    expect(app.archiveRequests).toEqual([]);
    expect(app.isLiveChat(threadId)).toBe(true);

    app.startFreshThread();
    await settle();
    expect(app.createChatRequests).toHaveLength(2);
    expect(app.createChatRequests[1].chatId).not.toBe(threadId);
  });
});

describe("a thread's name", () => {
  it("a thread branched from a message with a sentence is created with that message's name", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const text = "The export fails on Sundays. I traced it to the cron window.";

    app.startThreadFrom("bot-message-1", text);
    await settle();

    expect(app.createChatRequests.map((request) => request.title)).toEqual([
      "The export fails on Sundays",
    ]);
    expect(app.threadDisplayTitle("", text)).toBe(
      "The export fails on Sundays",
    );
  });

  it("a thread branched from a message with no text is created untitled, for its first message to name, and reads New thread until then", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadFrom("bot-message-2", "");
    await settle();

    expect(app.createChatRequests.map((request) => request.title)).toEqual([
      "",
    ]);
    expect(app.threadDisplayTitle("", "")).toBe("New thread");
    expect(app.threadDisplayTitle("", null)).toBe("New thread");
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

  it("sends the anchor and the fork source together, with no workspace of its own", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startForkedThread(
      { messageId: "block-1", text: "Enable caching?" },
      BOT_FORK,
    );
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    const request = app.createChatRequests[0];
    expect(request.thread).toEqual({
      botChatId: BOT_ID,
      anchorMessageId: "block-1",
      anchorAt: 1_000,
    });
    expect(request.forkSource).toEqual(BOT_FORK.forkSource);
    expect(request.parentId).toBe(BOT_ID);
    expect(request.worktreeIntent ?? null).toBeNull();
    expect(request.workspaceMode ?? null).toBeNull();
  });

  it("sends a sibling thread's workspace with an unanchored fork of that thread", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startForkedThread(null, {
      forkSource: { ...BOT_FORK.forkSource, sourceChatId: "sibling-thread" },
      worktreeIntent: THREAD_INTENT,
    });
    await settle();

    const request = app.createChatRequests[0];
    expect(request.thread?.anchorMessageId).toBeNull();
    expect(request.forkSource).toMatchObject({
      sourceChatId: "sibling-thread",
    });
    expect(request.worktreeIntent).toEqual(THREAD_INTENT);
    expect(request.workspaceMode).toBe("inherit");
  });

  it("retries once without the fork source when the host cannot fork, still a thread, anchored, in the same folders", async () => {
    const app = await boot("fork-unavailable");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startForkedThread(
      { messageId: "block-1", text: "Enable caching?" },
      { ...BOT_FORK, worktreeIntent: THREAD_INTENT },
    );
    await settle();

    expect(app.createChatRequests).toHaveLength(2);
    const [first, retry] = app.createChatRequests;
    expect(first.forkSource).toEqual(BOT_FORK.forkSource);
    expect(retry.forkSource ?? null).toBeNull();
    expect(retry.thread).toEqual(first.thread);
    expect(retry.chatId).toBe(first.chatId);
    expect(first.worktreeIntent).toEqual(THREAD_INTENT);
    expect(retry.worktreeIntent).toEqual(THREAD_INTENT);
    expect(retry.workspaceMode).toBe("inherit");
  });

  it("sends no fork source from the bot's thread plus or a message's thread", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startFreshThread();
    await settle();
    app.startThreadFrom("bot-message-1", "A sentence.");
    await settle();

    expect(app.createChatRequests.map((r) => r.forkSource ?? null)).toEqual([
      null,
      null,
    ]);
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

describe("a thread the host refuses to make", () => {
  it.each([
    [
      "its chat store cannot hold threads yet",
      "store-not-ready",
      "This task can't hold threads yet.",
    ],
    [
      "its chats are still being updated",
      "task-updating",
      "This task's chats are still being updated. Try again after Traycer restarts on its computer.",
    ],
  ] as const)(
    "when %s, says so in one sentence with nothing to report, and leaves no tab, no thread row and no held click",
    async (_why, refusal, message) => {
      const app = await boot(refusal);
      app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
      const { useDesktopDialogStore } =
        await import("@/stores/dialogs/desktop-dialog-store");
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();

      app.startFreshThread();
      await settle();

      expect(app.createChatRequests).toHaveLength(1);
      expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
        message,
      ]);
      expect(app.chatTabIds()).toEqual([]);
      expect(app.taskChatIds()).toEqual([BOT_ID]);

      app.startFreshThread();
      await settle();

      expect(app.createChatRequests).toHaveLength(2);
    },
  );
});

describe("a bot or thread on a task whose own computer runs an older Traycer", () => {
  it("sends no create and says why, for Add a bot and for a thread", async () => {
    const app = await boot("held");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.runOlderTraycerOnTaskHost();
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.createTaskBot();
    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toEqual([]);
    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
      OLDER_TASK_COMPUTER_NOTICE,
      OLDER_TASK_COMPUTER_NOTICE,
    ]);
    expect(app.taskChatIds()).toEqual([BOT_ID]);
  });
});

describe("a thread asked for under a bot a person may not write to", () => {
  async function errorToasts(): Promise<string[]> {
    const { toast } = await import("sonner");
    return vi
      .mocked(toast.error)
      .mock.calls.map(([text]) =>
        typeof text === "string" ? text : "not text",
      );
  }

  it.each([
    ["a click on New thread", (app: App) => app.startFreshThread()],
    [
      "a thread branched from a bubble",
      (app: App) => app.startThreadFrom("m-1", "a sentence"),
    ],
  ] as const)(
    "%s under a bot named unchecked sends no create and says the not-checked sentence",
    async (_how, start) => {
      const app = await boot("answer");
      app.putRows([
        (hostId) => chatRow(BOT_ID, { chatKind: undefined }, hostId),
      ]);
      app.nameBotUnchecked();
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();

      start(app);
      await settle();

      expect(app.createChatRequests).toEqual([]);
      expect(await errorToasts()).toEqual([
        "We couldn't finish checking this bot. It's read-only for now.",
      ]);
    },
  );

  it("under a bot on another computer that runs an older Traycer sends no create and says the older notice", async () => {
    const app = await boot("answer");
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    app.runOlderTraycerOn(OTHER_HOST_ID);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toEqual([]);
    expect(await errorToasts()).toEqual([
      "This bot is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    ]);
  });

  it("under a stated bot it starts the thread, as before", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    expect(await errorToasts()).toEqual([]);
  });
});
