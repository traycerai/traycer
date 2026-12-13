import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import type { CreateChatRequestV17 } from "@traycer/protocol/host/epic/unary-schemas";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { threadPreviewTitle } from "@/lib/bots-in-tasks/start-thread";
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

    app.startThreadFrom("bot-message-1", text, { kind: "block" });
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

    app.startThreadFrom("bot-message-2", "", { kind: "block" });
    await settle();

    expect(app.createChatRequests.map((request) => request.title)).toEqual([
      "",
    ]);
    expect(app.threadDisplayTitle("", "")).toBe("New thread");
    expect(app.threadDisplayTitle("", null)).toBe("New thread");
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
      (app: App) => app.startThreadFrom("m-1", "a sentence", { kind: "block" }),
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

describe("the appearance a thread names", () => {
  const PERSON = { kind: "person", occurrenceId: "occ-1" } as const;

  function holder(
    messageId: string,
    blockIds: readonly string[],
  ): Extract<Message, { role: "assistant" }> {
    return {
      role: "assistant",
      messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "claude-sonnet-4",
        displayName: "Claude Sonnet 4",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: blockIds.map((blockId) => ({
        type: "text" as const,
        blockId,
        status: "completed" as const,
        timestamp: 1,
        text: "hello",
        providerNotice: null,
      })),
      startedAt: 1,
      timestamp: 1,
      turnId: messageId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
  }

  async function bootReading(minor: number): Promise<App> {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.negotiateCreateChatOnTaskHost(minor);
    app.connectionNegotiatesCreateChat(minor);
    return app;
  }

  async function sentThread(
    app: App,
  ): Promise<NonNullable<CreateChatRequestV17["thread"]>> {
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const { thread } = app.createChatRequests[0];
    if (thread === undefined || thread === null)
      throw new Error("no thread was sent");
    return thread;
  }

  it("names a person's row by its occurrence on a host that reads it", async () => {
    const app = await bootReading(7);

    app.startThreadFrom("m-1", "hi", PERSON);

    expect(await sentThread(app)).toMatchObject({
      anchorOccurrence: { kind: "person", occurrenceId: "occ-1" },
    });
  });

  it("names none for a person's row without an occurrence", async () => {
    const app = await bootReading(7);

    app.startThreadFrom("m-1", "hi", { kind: "person", occurrenceId: null });

    expect(await sentThread(app)).not.toHaveProperty("anchorOccurrence");
  });

  it("names none to a host below 1.7, and still makes the thread", async () => {
    const app = await bootReading(6);

    app.startThreadFrom("m-1", "hi", PERSON);

    expect(await sentThread(app)).toMatchObject({ anchorMessageId: "m-1" });
    expect(app.createChatRequests[0].thread).not.toHaveProperty(
      "anchorOccurrence",
    );
  });

  it("names a bot's block by the one message that holds it", async () => {
    const app = await bootReading(7);
    const session = app.acquireSession(BOT_ID);
    session.load([holder("rec-1", ["b-0"]), holder("rec-2", ["b-1", "b-2"])]);

    app.startThreadFrom("b-2", "hello", { kind: "block" });

    expect(await sentThread(app)).toMatchObject({
      anchorOccurrence: { kind: "block", holderMessageId: "rec-2" },
    });
  });

  it("names none for a block held by two messages", async () => {
    const app = await bootReading(7);
    app
      .acquireSession(BOT_ID)
      .load([holder("rec-1", ["b-1"]), holder("rec-2", ["b-1"])]);

    app.startThreadFrom("b-1", "hello", { kind: "block" });

    expect(await sentThread(app)).not.toHaveProperty("anchorOccurrence");
  });

  const STAND_IN = "transient-live-assistant:turn-1";

  it("names none for a block held only by a running turn's stand-in record", async () => {
    const app = await bootReading(7);
    app.acquireSession(BOT_ID).load([holder(STAND_IN, ["b-1"])]);

    app.startThreadFrom("b-1", "hello", { kind: "block" });

    expect(await sentThread(app)).not.toHaveProperty("anchorOccurrence");
  });

  it("names the real holder once it replaces the stand-in in the same session", async () => {
    const app = await bootReading(7);
    const session = app.acquireSession(BOT_ID);
    session.load([holder(STAND_IN, ["b-1"])]);
    session.load([holder("rec-1", ["b-1"])]);

    app.startThreadFrom("b-1", "hello", { kind: "block" });

    expect(await sentThread(app)).toMatchObject({
      anchorOccurrence: { kind: "block", holderMessageId: "rec-1" },
    });
  });

  it("names none for a stand-in record on the windowed transcript line", async () => {
    const app = await bootReading(7);
    const session = app.acquireSession(BOT_ID);
    session.loadWindowed([holder(STAND_IN, ["b-1"])]);
    expect(session.heldMessageIds()).toEqual([STAND_IN]);

    app.startThreadFrom("b-1", "hello", { kind: "block" });

    expect(await sentThread(app)).not.toHaveProperty("anchorOccurrence");
  });

  it("names none for a block a stored message and the running turn both hold", async () => {
    const app = await bootReading(7);
    const session = app.acquireSession(BOT_ID);
    session.load([holder("rec-1", ["b-1"])]);
    session.holdLiveAssistant(
      holder("transient-live-assistant:turn-2", ["b-1"]),
    );

    app.startThreadFrom("b-1", "hello", { kind: "block" });

    expect(await sentThread(app)).not.toHaveProperty("anchorOccurrence");
  });

  it("names none for a block when the bot's chat is not held here", async () => {
    const app = await bootReading(7);

    app.startThreadFrom("b-1", "hello", { kind: "block" });

    expect(await sentThread(app)).not.toHaveProperty("anchorOccurrence");
  });

  it("sends no thread at all when a bot is added", async () => {
    const app = await bootReading(7);

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    expect(app.createChatRequests[0]).not.toHaveProperty("thread");
  });
});

describe("a thread from a message the bot's chat no longer holds", () => {
  it("says the message was deleted and leaves no tab", async () => {
    const app = await boot("message-gone");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.startThreadFrom("m-1", "hi", { kind: "block" });
    await settle();

    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
      "That message was deleted, so a thread can't start from it.",
    ]);
    expect(app.chatTabIds()).toEqual([]);
  });

  it("is not what a plain invalid-argument refusal says", async () => {
    const app = await boot("invalid-argument");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.startThreadFrom("m-1", "hi", { kind: "block" });
    await settle();

    const toasts = vi.mocked(toast.error).mock.calls.map(([text]) => text);
    expect(toasts).toHaveLength(1);
    expect(toasts).not.toContain(
      "That message was deleted, so a thread can't start from it.",
    );
  });
});
