import "./start-thread-stubs";
import { describe, expect, it } from "vitest";
import {
  BOT_ID,
  THREAD_ID,
  chatRow,
  boot,
  installStartThreadLifecycle,
  OTHER_HOST_ID,
} from "./start-thread-harness";

installStartThreadLifecycle();

describe("sideConversationOf", () => {
  it("a settled bot of the viewer's starts a thread of itself", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
  });

  it("a thread starts a sibling thread of its bot", async () => {
    const app = await boot("answer");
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

  it("an agent and a chat not in the task are forked", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) => chatRow("agent-1", { chatKind: "agent" }, hostId),
    ]);

    expect(app.sideConversationOf("agent-1", app.taskHostId)).toEqual({
      kind: "fork",
    });
    expect(app.sideConversationOf("unknown", app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a teammate's bot is forked", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) =>
        chatRow(BOT_ID, { ownerUserId: "teammate", origin: "foreign" }, hostId),
    ]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a host whose epic.createChat is below 1.6 is forked", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.negotiateCreateChat(app.taskHostId, 5);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a bot a person may not write to is refused with the bot's notice", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, { chatKind: undefined }, hostId)]);
    app.nameBotUnchecked();

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "refused",
      message: "We couldn't finish checking this bot. It's read-only for now.",
    });
  });

  it("a thread with no stated kind and only threadOf is a thread of its bot", async () => {
    const app = await boot("answer");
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
      kind: "thread",
      botChatId: BOT_ID,
    });
  });

  it("an archived bot is forked", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) => chatRow(BOT_ID, { archived: true, archivedAt: 3 }, hostId),
    ]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a bot that is not settled is forked", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, { pendingMove: true }, hostId)]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a teammate's thread of a teammate's bot is forked", async () => {
    const app = await boot("answer");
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

  it("a tile on a host other than the bot's is forked", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    expect(app.sideConversationOf(BOT_ID, OTHER_HOST_ID)).toEqual({
      kind: "fork",
    });
  });
});
