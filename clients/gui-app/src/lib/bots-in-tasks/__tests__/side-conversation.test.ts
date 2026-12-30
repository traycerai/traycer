import "./start-thread-stubs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatPowersNotice } from "@/lib/bots-in-tasks/chat-powers";
import {
  BOT_ID,
  TASK_ID,
  THREAD_ID,
  chatRow,
  boot,
  installStartThreadLifecycle,
  OTHER_HOST_ID,
  OWNER_ID,
} from "./start-thread-harness";

installStartThreadLifecycle();

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  readAssistantTaskId: () => (assistant.task ? TASK_ID : null),
}));

afterEach(() => {
  assistant.task = false;
});

describe("sideConversationOf", () => {
  it("a settled bot of the viewer's starts a thread of itself", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
  });

  it("a thread starts a sibling thread of its bot", async () => {
    const app = await boot();
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          { chatKind: "thread", threadOf: BOT_ID, parentChatId: BOT_ID },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
  });

  it.each(["bot", "thread", "agent"] as const)(
    "refuses a %s in the assistant task, by /btw and by Fork, and not in an ordinary task",
    async (chatKind) => {
      const app = await boot();
      const { forkDestinationOf } =
        await import("@/lib/bots-in-tasks/start-thread");
      app.putRows([
        (hostId) => chatRow(BOT_ID, {}, hostId),
        (hostId) =>
          chatRow(
            THREAD_ID,
            { chatKind: "thread", threadOf: BOT_ID, parentChatId: BOT_ID },
            hostId,
          ),
        (hostId) => chatRow("agent-1", { chatKind: "agent" }, hostId),
      ]);
      const chatId = { bot: BOT_ID, thread: THREAD_ID, agent: "agent-1" }[
        chatKind
      ];
      const destinations = () => [
        app.sideConversationOf(chatId, app.taskHostId),
        forkDestinationOf(TASK_ID, chatId, app.taskHostId),
      ];
      const refused = {
        kind: "refused",
        message: "Tracy has one chat and can't have threads.",
      };

      expect(destinations()).not.toContainEqual(refused);
      assistant.task = true;

      expect(destinations()).toEqual([refused, refused]);
    },
  );

  it("a chat not in the task is forked", async () => {
    const app = await boot();

    expect(app.sideConversationOf("unknown", app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a task that is not open is forked", async () => {
    const app = await boot();
    const { sideConversationOf } =
      await import("@/lib/bots-in-tasks/start-thread");

    expect(
      sideConversationOf("no-such-task", BOT_ID, app.taskHostId, OWNER_ID),
    ).toEqual({ kind: "fork" });
  });

  it("a thread whose bot is missing is forked", async () => {
    const app = await boot();
    app.putRows([
      (hostId) =>
        chatRow(
          THREAD_ID,
          { chatKind: "thread", threadOf: "gone", parentChatId: "gone" },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a thread of a chat that is not a bot is forked", async () => {
    const app = await boot();
    app.putRows([
      (hostId) => chatRow("agent-1", { chatKind: "agent" }, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          { chatKind: "thread", threadOf: "agent-1", parentChatId: "agent-1" },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a team's bot another member started starts a thread of itself, from the bot and from its thread", async () => {
    const app = await boot();
    const team = { ownerUserId: "env_team", starterUserId: "teammate" };
    app.putRows([
      (hostId) => chatRow(BOT_ID, team, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          {
            ...team,
            chatKind: "thread",
            threadOf: BOT_ID,
            parentChatId: BOT_ID,
          },
          hostId,
        ),
    ]);

    for (const chatId of [BOT_ID, THREAD_ID])
      expect(app.teamSideConversationOf(chatId, app.taskHostId)).toEqual({
        kind: "thread",
        botChatId: BOT_ID,
      });
  });

  it("a team's chat is refused, never forked into a bot, while the list lacks it or its bot", async () => {
    const app = await boot();
    const refused = {
      kind: "refused",
      message: "This bot isn't in the task's list yet. Try again in a moment.",
    };

    expect(app.teamSideConversationOf(BOT_ID, app.taskHostId)).toEqual(refused);
    app.putRows([
      (hostId) =>
        chatRow(
          THREAD_ID,
          {
            ownerUserId: "env_team",
            chatKind: "thread",
            threadOf: BOT_ID,
            parentChatId: BOT_ID,
          },
          hostId,
        ),
    ]);
    expect(app.teamSideConversationOf(THREAD_ID, app.taskHostId)).toEqual(
      refused,
    );
  });

  it("a team's chat just made here is refused, never forked into a bot, until the list has it", async () => {
    const app = await boot();
    app.standIn(BOT_ID, null);
    app.standIn(THREAD_ID, BOT_ID);
    await vi.waitFor(() => {
      expect(app.taskChatIds()).toEqual(
        expect.arrayContaining([BOT_ID, THREAD_ID]),
      );
    });

    for (const chatId of [BOT_ID, THREAD_ID])
      expect(app.teamSideConversationOf(chatId, app.taskHostId)).toEqual({
        kind: "refused",
        message:
          "This bot isn't in the task's list yet. Try again in a moment.",
      });
  });

  it("a chat still loading is refused until the list has it, then starts a thread of its bot", async () => {
    const app = await boot();
    const refused = {
      kind: "refused",
      message: "This bot isn't in the task's list yet. Try again in a moment.",
    };
    expect(app.loadingSideConversationOf(BOT_ID, app.taskHostId)).toEqual(
      refused,
    );
    app.standIn(BOT_ID, null);
    await vi.waitFor(() => {
      expect(app.taskChatIds()).toContain(BOT_ID);
    });
    expect(app.loadingSideConversationOf(BOT_ID, app.taskHostId)).toEqual(
      refused,
    );

    app.putRows([
      (hostId) =>
        chatRow(
          BOT_ID,
          { ownerUserId: "env_team", starterUserId: OWNER_ID },
          hostId,
        ),
    ]);
    await vi.waitFor(() => {
      expect(app.loadingSideConversationOf(BOT_ID, app.taskHostId)).toEqual({
        kind: "thread",
        botChatId: BOT_ID,
      });
    });
  });

  it("a teammate's bot is forked", async () => {
    const app = await boot();
    app.putRows([
      (hostId) =>
        chatRow(BOT_ID, { ownerUserId: "teammate", origin: "foreign" }, hostId),
    ]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a teammate's thread of a teammate's bot is forked", async () => {
    const app = await boot();
    app.putRows([
      (hostId) =>
        chatRow(BOT_ID, { ownerUserId: "teammate", origin: "foreign" }, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          {
            ownerUserId: "teammate",
            origin: "foreign",
            chatKind: "thread",
            threadOf: BOT_ID,
            parentChatId: BOT_ID,
          },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a host whose epic.createChat is below 1.6 is forked", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.negotiateCreateChat(app.taskHostId, 5);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a host that has not shaken hands is forked", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const { resetNegotiatedManifests } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    resetNegotiatedManifests();

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a computer that runs an older Traycer is refused", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.runOlderTraycerOnTaskHost();

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "refused",
      message: chatPowersNotice("older", "bot"),
    });
  });

  it("a thread with no stated kind is forked, never read as a thread by its threadOf alone", async () => {
    const app = await boot();
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          { chatKind: undefined, threadOf: BOT_ID, parentChatId: BOT_ID },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("an archived bot is forked", async () => {
    const app = await boot();
    app.putRows([
      (hostId) => chatRow(BOT_ID, { archived: true, archivedAt: 3 }, hostId),
    ]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a chat with no stated kind is forked even when the host names it unchecked", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, { chatKind: undefined }, hostId)]);
    app.nameBotUnchecked();

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a tile on a host other than the bot's is refused, never forked", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    expect(app.sideConversationOf(BOT_ID, OTHER_HOST_ID)).toEqual({
      kind: "refused",
      message: "Start the thread from your bot on its own computer.",
    });
  });
});

describe("forkDestinationOf", () => {
  it("refuses a same-host fork of a settled bot on a computer that runs an older Traycer, with the bot's notice", async () => {
    const app = await boot();
    const { forkDestinationOf } =
      await import("@/lib/bots-in-tasks/start-thread");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.runOlderTraycerOnTaskHost();

    expect(forkDestinationOf(TASK_ID, BOT_ID, app.taskHostId)).toEqual({
      kind: "refused",
      message: chatPowersNotice("older", "bot"),
    });
  });

  it("routes a same-host fork of the viewer's live bot or thread to a thread, while cross-host, teammate, archived, older-host and unknown forks stay plain forks", async () => {
    const app = await boot();
    const { forkDestinationOf } =
      await import("@/lib/bots-in-tasks/start-thread");
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          { chatKind: "thread", threadOf: BOT_ID, parentChatId: BOT_ID },
          hostId,
        ),
      (hostId) =>
        chatRow(
          "teammate-bot",
          { ownerUserId: "teammate", origin: "foreign" },
          hostId,
        ),
      (hostId) =>
        chatRow("archived-bot", { archived: true, archivedAt: 3 }, hostId),
    ]);

    expect(forkDestinationOf(TASK_ID, BOT_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
    expect(forkDestinationOf(TASK_ID, THREAD_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
    expect(forkDestinationOf(TASK_ID, BOT_ID, OTHER_HOST_ID)).toEqual({
      kind: "fork",
    });
    expect(forkDestinationOf(TASK_ID, "teammate-bot", app.taskHostId)).toEqual({
      kind: "fork",
    });
    expect(forkDestinationOf(TASK_ID, "archived-bot", app.taskHostId)).toEqual({
      kind: "fork",
    });
    expect(forkDestinationOf("no-such-task", BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
    expect(forkDestinationOf(TASK_ID, "unknown", app.taskHostId)).toEqual({
      kind: "fork",
    });

    app.negotiateCreateChat(app.taskHostId, 5);
    expect(forkDestinationOf(TASK_ID, BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("forks a tile on a host other than the bot's, where /btw is refused", async () => {
    const app = await boot();
    const { forkDestinationOf } =
      await import("@/lib/bots-in-tasks/start-thread");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    expect(forkDestinationOf(TASK_ID, BOT_ID, OTHER_HOST_ID)).toEqual({
      kind: "fork",
    });
    expect(app.sideConversationOf(BOT_ID, OTHER_HOST_ID).kind).toBe("refused");
  });

  it("forks an own chat with no stated kind that the host names unchecked", async () => {
    const app = await boot();
    const { forkDestinationOf } =
      await import("@/lib/bots-in-tasks/start-thread");
    app.putRows([(hostId) => chatRow(BOT_ID, { chatKind: undefined }, hostId)]);
    app.nameBotUnchecked();

    expect(forkDestinationOf(TASK_ID, BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });
});
