import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { createChatRequestSchemaV17 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  BOT_ID,
  boot,
  chatRow,
  GREETING_RUNNING,
  IDLE,
  installStartThreadLifecycle,
  settle,
  type App,
  type CreateChatAnswer,
  type SessionActivity,
  type TranscriptRow,
} from "./start-thread-harness";

installStartThreadLifecycle();

async function errorToasts(): Promise<number> {
  const { toast } = await import("sonner");
  return vi.mocked(toast.error).mock.calls.length;
}

/** `boot`, with the error toasts of earlier cases forgotten. */
async function bootClean(createChat: CreateChatAnswer): Promise<App> {
  const app = await boot(createChat);
  const { toast } = await import("sonner");
  vi.mocked(toast.error).mockClear();
  return app;
}

describe("a new bot's live greeting", () => {
  const SETTINGS_MODEL = "claude-test-model";

  it("on a computer at epic.createChat 1.7 asks for the live greeting with this task's remembered settings and the person's name, and records it live", async () => {
    const app = await bootClean("answer");
    app.negotiateCreateChatOnTaskHost(7);
    app.answerCreatesWith({ greetingStarted: true });
    app.rememberTaskSettings(SETTINGS_MODEL);

    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    const request = app.createChatRequests[0];
    expect(request.greeting).toEqual({
      kind: "live",
      firstName: "Viewer",
      accountContext: { type: "PERSONAL" },
    });
    expect(request.settings?.model).toBe(SETTINGS_MODEL);
    expect(app.greetingMode(request.chatId)).toBe("live");
  });

  it("stays live when the host answers that the greeting started", async () => {
    const app = await bootClean("held");
    app.negotiateCreateChatOnTaskHost(7);
    app.rememberTaskSettings(SETTINGS_MODEL);
    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    app.answerCreatesWith({ greetingStarted: true });
    app.answerCreates();
    await settle();

    expect(app.greetingMode(chatId)).toBe("live");
    expect(app.greetingStarted(chatId)).toBe(true);
  });

  it("on a 1.7 computer that answers without greetingStarted records that nothing started, with no error", async () => {
    const app = await bootClean("held");
    app.negotiateCreateChatOnTaskHost(7);
    app.rememberTaskSettings(SETTINGS_MODEL);
    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    expect(app.greetingMode(chatId)).toBe("live");
    app.answerCreates();
    await settle();

    expect(app.greetingMode(chatId)).toBe("live");
    expect(app.greetingStarted(chatId)).toBe(false);
    expect(await errorToasts()).toBe(0);
  });

  it("on a 1.7 computer that answers greetingStarted false records that nothing started", async () => {
    const app = await bootClean("held");
    app.negotiateCreateChatOnTaskHost(7);
    app.rememberTaskSettings(SETTINGS_MODEL);
    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    app.answerCreatesWith({ greetingStarted: false });
    app.answerCreates();
    await settle();

    expect(app.greetingStarted(chatId)).toBe(false);
  });

  it("on a computer below epic.createChat 1.7 sends neither greeting nor settings and records the fixed greeting", async () => {
    const app = await bootClean("answer");
    app.negotiateCreateChatOnTaskHost(6);
    app.rememberTaskSettings(SETTINGS_MODEL);

    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();

    const request = app.createChatRequests[0];
    expect("greeting" in request).toBe(false);
    expect("settings" in request).toBe(false);
    expect(app.greetingMode(request.chatId)).toBe("fixed");
  });

  it("on a computer whose epic.createChat version is not known sends neither key and records the fixed greeting", async () => {
    const app = await bootClean("answer");
    app.forgetNegotiated();
    app.rememberTaskSettings(SETTINGS_MODEL);

    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();

    const request = app.createChatRequests[0];
    expect("greeting" in request).toBe(false);
    expect("settings" in request).toBe(false);
    expect(app.greetingMode(request.chatId)).toBe("fixed");
  });

  it("with no model in the settings asks for no greeting and records the fixed greeting", async () => {
    const app = await bootClean("answer");
    app.negotiateCreateChatOnTaskHost(7);

    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();

    const request = app.createChatRequests[0];
    expect("greeting" in request).toBe(false);
    expect(app.greetingMode(request.chatId)).toBe("fixed");
  });

  it("never asks for a greeting when it starts a thread", async () => {
    const app = await bootClean("answer");
    app.negotiateCreateChatOnTaskHost(7);
    app.rememberTaskSettings(SETTINGS_MODEL);

    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.mountWatcher();
    app.startThreadFrom("message-1", "A question");
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    expect("greeting" in app.createChatRequests[0]).toBe(false);
  });
});

describe("a new bot's live greeting that the host refuses", () => {
  const SETTINGS_MODEL = "claude-test-model";

  it.each([
    "signed-out-by-person",
    "removed-by-person",
    "host-left-environment",
    "profile-account-changed",
    "PROFILE_NOT_FOUND",
    "PROFILE_DISABLED",
    "PROFILE_NOT_READY",
    "PROFILE_NOT_INHERITED",
  ] as const)(
    "a create refused with %s before anything was written is sent once more for the same chat without greeting or settings, with no error toast, and the bot is added",
    async (code) => {
      const app = await bootClean({ refuseGreetingWith: code });
      app.negotiateCreateChatOnTaskHost(7);
      app.rememberTaskSettings(SETTINGS_MODEL);
      app.openBotsPaneTab("chat-bot-a");

      app.createTaskBot();
      await settle();

      expect(app.createChatRequests).toHaveLength(2);
      const [first, second] = app.createChatRequests;
      expect(first.greeting).toBeDefined();
      expect(second.chatId).toBe(first.chatId);
      expect("greeting" in second).toBe(false);
      expect("settings" in second).toBe(false);
      expect(await errorToasts()).toBe(0);
      expect(app.botsPaneFrontChatId()).toBe(first.chatId);
    },
  );

  it("a create refused with any other code is not sent again: the record is forgotten and the error toast shows", async () => {
    const app = await bootClean({ refuseGreetingWith: "FORBIDDEN" });
    app.negotiateCreateChatOnTaskHost(7);
    app.rememberTaskSettings(SETTINGS_MODEL);
    app.openBotsPaneTab("chat-bot-a");

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    expect(app.greetingMode(app.createChatRequests[0].chatId)).toBeNull();
    expect(await errorToasts()).toBe(1);
  });
});

describe("a lost live create that the next Add a bot sends again without a greeting", () => {
  const SETTINGS_MODEL = "claude-test-model";

  it.each([
    [
      "the negotiation is downgraded to 1.6",
      (app: App) => app.negotiateCreateChatOnTaskHost(6),
    ],
    ["the negotiation is unknown", (app: App) => app.forgetNegotiated()],
  ] as const)(
    "when %s, the same chat id is sent again with no greeting and the record stays live",
    async (_case, renegotiate) => {
      const app = await bootClean({ refuseGreetingWith: "RPC_ERROR" });
      app.negotiateCreateChatOnTaskHost(7);
      app.rememberTaskSettings(SETTINGS_MODEL);
      app.openBotsPaneTab("chat-bot-a");
      app.createTaskBot();
      await settle();
      const lostId = app.createChatRequests[0].chatId;
      expect(app.unsettledOnHost(lostId)).toBe(app.taskHostId);

      renegotiate(app);
      app.createTaskBot();
      await settle();

      expect(app.createChatRequests).toHaveLength(2);
      expect(app.createChatRequests[1].chatId).toBe(lostId);
      expect("greeting" in app.createChatRequests[1]).toBe(false);
      expect(app.greetingMode(lostId)).toBe("live");
      expect(app.unsettledOnHost(lostId)).toBeNull();
    },
  );
});

describe("a lost bot create across a reload", () => {
  const SETTINGS_MODEL = "claude-test-model";

  async function lostCreateThenReload(): Promise<{
    readonly lostId: string;
    readonly reloaded: App;
  }> {
    const before = await bootClean({ refuseGreetingWith: "RPC_ERROR" });
    before.negotiateCreateChatOnTaskHost(7);
    before.rememberTaskSettings(SETTINGS_MODEL);
    before.openBotsPaneTab("chat-bot-a");
    before.createTaskBot();
    await settle();
    const lostId = before.createChatRequests[0].chatId;
    const reloaded = await bootClean("answer");
    reloaded.negotiateCreateChatOnTaskHost(7);
    reloaded.rememberTaskSettings(SETTINGS_MODEL);
    reloaded.openBotsPaneTab("chat-bot-a");
    return { lostId, reloaded };
  }

  it("is sent again under the same chat id by the next Add a bot", async () => {
    const { lostId, reloaded } = await lostCreateThenReload();

    reloaded.createTaskBot();
    await settle();

    expect(
      reloaded.createChatRequests.map((request) => request.chatId),
    ).toEqual([lostId]);
  });

  it("is not sent again once its row has arrived: a new chat id is used and the old record no longer reads as lost", async () => {
    const { lostId, reloaded } = await lostCreateThenReload();
    reloaded.putRows([(hostId) => chatRow(lostId, {}, hostId)]);

    reloaded.createTaskBot();
    await settle();

    expect(reloaded.createChatRequests).toHaveLength(1);
    expect(reloaded.createChatRequests[0].chatId).not.toBe(lostId);
    expect(reloaded.unsettledOnHost(lostId)).toBeNull();
  });
});

describe("a bot create that fails without saying nothing was written", () => {
  const SETTINGS_MODEL = "claude-test-model";

  async function failedCreate(): Promise<App> {
    const app = await bootClean({ refuseGreetingWith: "RPC_ERROR" });
    app.negotiateCreateChatOnTaskHost(7);
    app.rememberTaskSettings(SETTINGS_MODEL);
    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();
    return app;
  }

  it("keeps the greeting record, shows the error toast, and is not sent again by itself", async () => {
    const app = await failedCreate();

    expect(app.createChatRequests).toHaveLength(1);
    expect(app.greetingMode(app.createChatRequests[0].chatId)).toBe("live");
    expect(await errorToasts()).toBe(1);
  });

  it("is sent again under the same chat id by the next Add a bot", async () => {
    const app = await failedCreate();

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(2);
    expect(app.createChatRequests[1].chatId).toBe(
      app.createChatRequests[0].chatId,
    );
  });

  it("is not sent again once its row arrived: the next Add a bot uses a new chat id", async () => {
    const app = await failedCreate();
    const lostId = app.createChatRequests[0].chatId;
    app.putRows([(hostId) => chatRow(lostId, {}, hostId)]);

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(2);
    expect(app.createChatRequests[1].chatId).not.toBe(lostId);
  });
});

describe("the first name a new bot's greeting carries", () => {
  const SETTINGS_MODEL = "claude-test-model";

  it.each([
    ["a name of 65 letters", `A${"a".repeat(64)}`, `A${"a".repeat(31)}`],
    ["a name with digits and an emoji", "Zoë🎉42", "Zoë"],
    ["a name with nothing but digits and an emoji", "42🎉", null],
  ] as const)(
    "%s goes out as a name the 1.7 parser takes",
    async (_case, userName, expected) => {
      const app = await bootClean("answer");
      app.negotiateCreateChatOnTaskHost(7);
      app.rememberTaskSettings(SETTINGS_MODEL);
      app.signInAs(userName);
      app.openBotsPaneTab("chat-bot-a");

      app.createTaskBot();
      await settle();

      const request = app.createChatRequests[0];
      expect(request.greeting?.firstName).toBe(expected);
      expect(createChatRequestSchemaV17.safeParse(request).success).toBe(true);
    },
  );
});

/** A bot the person added, loaded with `rows`, open in the bots pane. */
async function openLoadedBot(
  app: App,
  chatId: string,
  rows: ReadonlyArray<TranscriptRow>,
  activity: SessionActivity,
): Promise<void> {
  app.recordBotGreeting(chatId);
  app.putRows([(hostId) => chatRow(chatId, {}, hostId)]);
  app.mountWatcher();
  app.openBotsPaneTab(chatId);
  const session = app.acquireSession(chatId);
  session.loadEmpty();
  await settle();
  app.setSessionRows(chatId, rows, activity);
  await settle();
}

describe("Add a bot while the last bot only greeted", () => {
  it("focuses the greeting-only bot instead of adding another that would greet again", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting"], IDLE);
    app.openBotsPaneTab("chat-bot-a");
    app.openBotsPaneTab(BOT_ID);
    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toEqual([]);
    expect(app.botsPaneFrontChatId()).toBe(BOT_ID);
  });

  it("adds another bot once the person wrote in the last one", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting", "person"], IDLE);
    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
  });
});

describe("closing a bot's tab while its greeting runs", () => {
  it("stops the greeting's own turn with one stop frame, and never through agent.stop", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting"], GREETING_RUNNING);

    app.closeChatTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();

    expect(app.stopFrames).toEqual([{ turnId: "turn-of-greeting" }]);
    expect(app.stopRequests).toEqual([]);
  });

  it.each([
    ["a peer's job", "peer-job"],
    ["a turn that names no message", "no-message-id"],
  ] as const)(
    "stops nothing when the running turn is %s, not the greeting",
    async (_case, turn) => {
      const app = await bootClean("answer");
      await openLoadedBot(app, BOT_ID, ["greeting"], {
        turn,
        pendingHumanSend: false,
      });

      app.closeChatTab(BOT_ID);
      await vi.dynamicImportSettled();
      await settle();

      expect(app.stopFrames).toEqual([]);
    },
  );

  it("stops nothing while a send of the person's is on its way", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting"], {
      turn: "greeting",
      pendingHumanSend: true,
    });

    app.closeChatTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing when another tab of the same bot stays open", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting"], GREETING_RUNNING);
    app.openChatTabAs(BOT_ID, "inst-second");

    app.closeTabInstance("inst-second");
    await vi.dynamicImportSettled();
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing once the person wrote in the bot", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting", "person"], GREETING_RUNNING);

    app.closeChatTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing once the greeting ended", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting"], IDLE);

    app.closeChatTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();

    expect(app.stopFrames).toEqual([]);
  });
});

describe("closing a bot's tab before its snapshot arrives", () => {
  /** A bot whose session is open and still loading, its tab then closed. */
  async function closeWhileLoading(app: App): Promise<void> {
    app.recordBotGreeting(BOT_ID);
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.mountWatcher();
    app.openBotsPaneTab(BOT_ID);
    app.acquireSession(BOT_ID).openConnection();
    await settle();
    app.closeChatTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();
  }

  it("stops the greeting when the snapshot lands with it running", async () => {
    const app = await bootClean("answer");
    await closeWhileLoading(app);
    expect(app.stopFrames).toEqual([]);

    app.setSessionRows(BOT_ID, ["greeting"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([{ turnId: "turn-of-greeting" }]);
  });

  it("stops nothing when the snapshot lands with nothing to stop", async () => {
    const app = await bootClean("answer");
    await closeWhileLoading(app);

    app.setSessionRows(BOT_ID, ["greeting"], IDLE);
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing, and watches no longer, when no snapshot lands within 45 seconds", async () => {
    const app = await bootClean("answer");
    await closeWhileLoading(app);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    app.setSessionRows(BOT_ID, ["greeting"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([]);
  });
});

describe("closing a bot whose greeting has no turn yet", () => {
  /** A loaded bot holding only its greeting row, its tab then closed. */
  async function closeWithPendingOpening(app: App): Promise<void> {
    await openLoadedBot(app, BOT_ID, ["greeting"], IDLE);
    app.closeChatTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();
  }

  it("stops the turn once it appears, with one stop frame naming it", async () => {
    const app = await bootClean("answer");
    await closeWithPendingOpening(app);
    expect(app.stopFrames).toEqual([]);

    app.setSessionRows(BOT_ID, ["greeting"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([{ turnId: "turn-of-greeting" }]);
  });

  it("stops nothing, and watches no longer, when a peer's turn appears", async () => {
    const app = await bootClean("answer");
    await closeWithPendingOpening(app);

    app.setSessionRows(BOT_ID, ["greeting"], {
      turn: "peer-job",
      pendingHumanSend: false,
    });
    await settle();
    app.setSessionRows(BOT_ID, ["greeting"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing when the person writes meanwhile", async () => {
    const app = await bootClean("answer");
    await closeWithPendingOpening(app);

    app.setSessionRows(BOT_ID, ["greeting", "person"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing, and watches no longer, when nothing happens for 45 seconds", async () => {
    const app = await bootClean("answer");
    await closeWithPendingOpening(app);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    app.setSessionRows(BOT_ID, ["greeting"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing when the bot is opened again before its snapshot", async () => {
    const app = await bootClean("answer");
    app.recordBotGreeting(BOT_ID);
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.mountWatcher();
    app.openBotsPaneTab(BOT_ID);
    app.acquireSession(BOT_ID).openConnection();
    await settle();
    app.closeChatTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();

    app.openBotsPaneTab(BOT_ID);
    app.setSessionRows(BOT_ID, ["greeting"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([]);
  });

  it("stops nothing when the bot is opened again before the close's import resolves", async () => {
    const app = await bootClean("answer");
    await openLoadedBot(app, BOT_ID, ["greeting"], IDLE);

    app.closeChatTab(BOT_ID);
    app.openBotsPaneTab(BOT_ID);
    await vi.dynamicImportSettled();
    await settle();
    app.setSessionRows(BOT_ID, ["greeting"], GREETING_RUNNING);
    await settle();

    expect(app.stopFrames).toEqual([]);
  });
});
