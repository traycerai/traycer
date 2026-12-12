import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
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

describe("the toast for a task whose chats are still being updated", () => {
  const MESSAGE =
    "This task's chats are still being updated. Try again after Traycer restarts on its computer.";

  /** The id the toast was raised under, which a dismissal must name. */
  async function raisedToastId(): Promise<string | number | undefined> {
    const { toast } = await import("sonner");
    const raised = vi
      .mocked(toast.error)
      .mock.calls.filter(([text]) => text === MESSAGE);
    expect(raised).toHaveLength(1);
    const options: unknown = raised[0][1];
    if (typeof options !== "object" || options === null) return undefined;
    const id: unknown = Reflect.get(options, "id");
    return typeof id === "string" || typeof id === "number" ? id : undefined;
  }

  async function dismissedIds(): Promise<unknown[]> {
    const { toast } = await import("sonner");
    return vi.mocked(toast.dismiss).mock.calls.map(([id]) => id);
  }

  async function refusedOn(hostId: string): Promise<App> {
    const app = await boot("task-updating");
    app.putRows([() => chatRow(BOT_ID, {}, hostId)]);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    app.startFreshThread();
    await settle();
    expect(app.createChatRequests.map((request) => request.hostId)).toEqual([
      hostId,
    ]);
    return app;
  }

  it("closes when the task reports the chat update finished", async () => {
    const app = await refusedOn("test-host");
    const id = await raisedToastId();
    expect(id).toBeDefined();
    expect(await dismissedIds()).toEqual([]);

    app.reportChatMigration("done");
    await settle();

    expect(await dismissedIds()).toEqual([id]);
  });

  it("stays while the task still reports the file in its old format", async () => {
    const app = await refusedOn("test-host");
    expect(await raisedToastId()).toBeDefined();

    app.reportChatMigration("waiting-for-next-open");
    await settle();

    expect(await dismissedIds()).toEqual([]);
  });

  it("stays when the task reports the update could not finish: the file may still be old", async () => {
    const app = await refusedOn("test-host");
    expect(await raisedToastId()).toBeDefined();

    app.reportChatMigration("could-not-finish");
    await settle();

    expect(await dismissedIds()).toEqual([]);
  });

  it("closes when the task reports a run labelling its chats: the file has stepped", async () => {
    const app = await refusedOn("test-host");
    const id = await raisedToastId();
    expect(id).toBeDefined();

    app.reportChatMigration("updating");
    await settle();

    expect(await dismissedIds()).toEqual([id]);
  });

  it("is not closed by the update of a task's file on another computer", async () => {
    const app = await refusedOn(OTHER_HOST_ID);
    expect(await raisedToastId()).toBeDefined();

    app.reportChatMigration("done");
    await settle();

    expect(await dismissedIds()).toEqual([]);
  });
});

describe("Add a bot", () => {
  it("after a reload, Add a bot while the restored unused bot is loading makes no second bot", async () => {
    const app = await boot("answer");
    app.recordBotGreeting(BOT_ID);
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.openChatTab(BOT_ID);
    const session = app.acquireSession(BOT_ID);
    expect(app.chatTabIds()).toEqual([BOT_ID]);

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toEqual([]);
    session.loadEmpty();
    await settle();
    expect(app.chatTabIds()).toEqual([BOT_ID]);
  });

  it("a reload while Add a bot is out leaves no blank bot without a tab", async () => {
    const before = await boot("never");
    before.createTaskBot();
    await settle();
    expect(before.createChatRequests).toHaveLength(1);
    const chatId = before.createChatRequests[0].chatId;

    const after = await boot("never");
    expect(after.tabId).toBe(before.tabId);
    after.putRows([(hostId) => chatRow(chatId, {}, hostId)]);
    after.markChatListAnswered();
    after.mountWatcher();
    await settle();

    expect(after.chatTabIds()).toEqual([chatId]);
  });

  it("a bot asked for before a reload opens in its closed task's bots pane without reopening the task", async () => {
    const before = await boot("never");
    before.createTaskBot();
    await settle();
    const chatId = before.createChatRequests[0].chatId;
    before.closeTask();

    const after = await boot("never");
    expect(after.tabId).toBe(before.tabId);
    expect(after.isTaskOpen()).toBe(false);
    after.putRows([(hostId) => chatRow(chatId, {}, hostId)]);
    after.markChatListAnswered();
    after.mountWatcher();
    await settle();

    expect(after.isTaskOpen()).toBe(false);
    expect(after.isTaskActive()).toBe(false);
    expect(after.botsPaneFrontChatId()).toBe(chatId);
  });
});

describe("createTaskBot (Add a bot)", () => {
  it("asks a computer that could start a greeting, with a model remembered for the task, for a bare chat: no greeting and no settings, mode none, and no turn", async () => {
    const app = await boot("held");
    app.negotiateCreateChatOnTaskHost(7);
    app.connectionNegotiatesCreateChat(7);
    app.rememberTaskSettings("claude-sonnet");

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    const [request] = app.createChatRequests;
    expect(Object.hasOwn(request, "greeting")).toBe(false);
    expect(Object.hasOwn(request, "settings")).toBe(false);
    expect(app.greetingMode(request.chatId)).toBe("none");
    app.answerCreates();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    expect(app.greetingMode(request.chatId)).toBe("none");
  });

  it("keeps the new bot in the bots pane, as its active tab, with the task left open", async () => {
    const app = await boot("held");
    app.openBotsPaneTab("chat-bot-a");

    app.createTaskBot();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const newBotId = app.createChatRequests[0].chatId;
    app.answerCreates();
    await settle();

    expect(app.botsPaneFrontChatId()).toBe(newBotId);
    expect(app.isTaskOpen()).toBe(true);
    expect(app.isTaskActive()).toBe(true);
  });

  it("keeps the task closed when the person closed it before the host answered, and keeps the new bot in it", async () => {
    const app = await boot("held");
    app.openBotsPaneTab("chat-bot-a");

    app.createTaskBot();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const newBotId = app.createChatRequests[0].chatId;
    app.closeTask();
    expect(app.isTaskOpen()).toBe(false);
    app.answerCreates();
    await settle();

    expect(app.isTaskOpen()).toBe(false);
    expect(app.isTaskActive()).toBe(false);
    expect(app.botsPaneFrontChatId()).toBe(newBotId);
  });

  it("a new bot left waiting in a closed task is reused when the task is reopened, and is kept when its tab is closed unused", async () => {
    const app = await boot("held");
    app.openBotsPaneTab("chat-bot-a");
    expect(app.createTaskBot()).toBe(false);
    await settle();
    const newBotId = app.createChatRequests[0].chatId;
    app.closeTask();
    app.answerCreates();
    await settle();

    app.reopenTask();
    expect(app.isTaskOpen()).toBe(true);
    app.putRows([(hostId) => chatRow(newBotId, {}, hostId)]);
    app.mountWatcher();
    const session = app.acquireSession(newBotId);
    session.loadEmpty();
    await settle();

    expect(app.createTaskBot()).toBe(true);
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    expect(app.botsPaneFrontChatId()).toBe(newBotId);

    app.closeChatTab(newBotId);
    await settle();

    expect(app.archiveRequests).toEqual([]);
    expect(app.isLiveChat(newBotId)).toBe(true);

    expect(app.createTaskBot()).toBe(false);
    await settle();
    expect(app.createChatRequests).toHaveLength(2);
  });
});
