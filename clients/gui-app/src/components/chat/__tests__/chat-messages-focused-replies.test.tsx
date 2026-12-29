import { messageSchema } from "@traycer/protocol/persistence/epic/schemas";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  SEND,
  personEntry,
  turnEntry,
  skeletonChunk,
  answer,
  startSilentTurn,
  runningPrefix,
  runningReply,
  rowTop,
  reply,
  runningBot,
} from "./chat-messages-bots-store-helpers";

describe("a delivered reply during a running Focused turn", () => {
  it("keeps the skill card above the reply when a range confirms both", async () => {
    const bot = runningBot();
    const skill = {
      blockId: "skill",
      toolName: "mcp__traycer_a2a__traycer_save_skill",
      agentMessageSend: null,
    };
    bot.delta({ ...skill, type: "tool_call.started", timestamp: 7, input: {} });
    bot.delta({
      ...skill,
      type: "tool_call.completed",
      timestamp: 8,
      imageResults: [],
      skillChange: {
        operation: "update",
        environmentId: "env-1",
        skillId: "example",
        version: "v2",
        name: "SkillShown",
        waiting: false,
      },
    });
    await bot.send();
    const live = bot.get().liveAssistantMessage;
    if (!live) throw new Error("Expected a live turn");
    const record = messageSchema.parse({
      ...runningPrefix(),
      timestamp: 11,
      blocksVersion: live.blocksVersion,
      blocks: live.blocks,
    });
    const entry = { ...turnEntry("t", 5, "d"), focusedClass: "drawn" as const };
    bot.index(2, 1, [{ type: "appended", entries: [entry] }]);

    async function checkOrder() {
      await bot.refresh();
      // The list positions rows independently. Within one row the DOM gives the order.
      expect(rowTop("SkillShown")).toBe(rowTop(SEND.message));
      const card = screen.getByText("SkillShown");
      const reply = screen.getByText(SEND.message);
      expect(
        card.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    await checkOrder();
    answer(bot.opened, bot.request(), [entry.rowId], [record]);
    await checkOrder();
    bot.publish(2, 1, [record]);
    await checkOrder();
    bot.delta({
      type: "text.delta",
      blockId: "later",
      timestamp: 12,
      delta: ".",
    });
    await checkOrder();
  });

  it("keeps one live reply through an inline snapshot until confirmation", async () => {
    const { get, publish, index, send, shown } = runningBot();

    await send();
    publish(2, 0, [runningPrefix()]);
    await shown();
    index(2, 1, [
      {
        type: "appended",
        entries: [{ ...turnEntry("t", 5, "d"), focusedClass: "pending" }],
      },
    ]);
    await shown();
    publish(2, 1, [runningReply()]);
    await shown();
    expect(get().liveAssistantMessage).toBeNull();
  });

  it.each(["absent", "streaming"])(
    "keeps an overtaking completion after missed replies on reconnect (%s)",
    async (mode) => {
      const { opened, get, publish, index, complete, shown, refresh } =
        runningBot();

      const prefix = { ...runningPrefix(), blocksVersion: 48 };
      const entry = {
        ...turnEntry("t", 5, "d"),
        focusedClass: "pending" as const,
      };
      publish(2, 0, [prefix]);
      index(2, 1, [{ type: "appended", entries: [entry] }]);
      await refresh();
      const callbacks = opened.callbacks();
      callbacks.onConnectionStatus("reconnecting", null, null, null);
      callbacks.onConnectionStatus("open", null, null, null);
      // The opening precedes deltas. A subsequent publication pass can
      // serve the state it read while the next completion was in flight.
      publish(2, null, []);
      callbacks.onSkeletonChunk(
        skeletonChunk([personEntry("p-1", 2, {}), entry]),
      );
      complete("send-t", SEND.message, 11);
      await shown();
      const stored = () =>
        get().messages.find((m) => m.messageId === prefix.messageId);
      expect(stored()).toMatchObject({ blocksVersion: 49 });
      const first = runningReply().blocks[0];
      if (first.type !== "tool_call") throw new Error("Expected a send");
      const missed = reply("earlier", "Earlier.", 9);
      const delayed = {
        ...prefix,
        blocksVersion: 52,
        blocks: [
          ...prefix.blocks,
          missed,
          ...(mode === "streaming"
            ? [{ ...first, status: "streaming" as const, endedAt: null }]
            : []),
        ],
      };
      publish(2, 1, [delayed]);
      await shown();
      expect(rowTop("Earlier.")).toBeLessThan(rowTop(SEND.message));
      complete("later", "Later.", 13);
      await shown();
      expect(screen.queryAllByText("Later.")).toHaveLength(1);
      const last = reply("later", "Later.", 13);
      const current = {
        ...delayed,
        blocksVersion: 54,
        blocks: [...prefix.blocks, missed, first, last],
      };
      publish(2, 1, [current]);
      await shown();
      expect(screen.queryAllByText("Later.")).toHaveLength(1);
      expect(stored()).toEqual(current);
    },
  );

  it("renames the stored reply on a same-stream steer restart", async () => {
    const { opened, send, shown, publish, get } = runningBot();

    await send();
    publish(2, 0, [runningPrefix()]);
    await shown();
    startSilentTurn(opened.callbacks(), "t2");
    expect(get().activeTurn?.turnId).toBe("t2");
    expect(
      get().messages.some(
        (m) =>
          m.role === "assistant" &&
          m.turnId === "t2" &&
          m.blocks.some((b) => b.blockId === "send-t"),
      ),
    ).toBe(true);
    await shown();
  });

  it("resolves the stored interview once after a short snapshot", async () => {
    const { send, shown, get, publish, delta } = runningBot();

    delta({
      type: "interview.requested",
      timestamp: 7,
      blockId: "ask",
      toolName: "AskUserQuestion",
      questions: [],
    });
    const before = runningPrefix();
    const blocks = messageSchema.parse({
      ...before,
      blocks: get().liveAssistantMessage?.blocks ?? [],
    });
    if (blocks.role !== "assistant") throw new Error("Expected an interview");
    await send();
    publish(2, 0, [{ ...blocks, blocksVersion: 2 }]);
    await shown();
    delta({
      type: "interview.resolved",
      timestamp: 14,
      blockId: "ask",
      answers: [],
    });
    await shown();
    const all = [
      ...get().messages.flatMap((m) =>
        m.role === "assistant" ? m.blocks : [],
      ),
      ...(get().liveAssistantMessage?.blocks ?? []),
    ];
    expect(all.filter((b) => b.blockId === "ask").map((b) => b.status)).toEqual(
      ["completed"],
    );
  });

  it("keeps the chosen owner’s newer send until a higher version reports failure", async () => {
    const { get, shown, publish, streamReply, refresh } = runningBot();

    const msg = runningReply();
    publish(2, 0, [msg]);
    streamReply("send-second", "Second reply.");
    await shown();
    expect(
      get().messages.find((m) => m.messageId === msg.messageId),
    ).toMatchObject({ blocksVersion: 5 });
    const failed = {
      ...msg,
      blocksVersion: 4,
      blocks: msg.blocks.map((b) => ({
        ...b,
        status: "errored" as const,
        error: "failed",
      })),
    };
    publish(2, 0, [failed]);
    await shown();
    publish(2, 0, [{ ...failed, blocksVersion: 6 }]);
    await refresh();
    expect(screen.queryAllByText("Second reply.")).toHaveLength(1);
    expect(screen.queryAllByText(SEND.message)).toHaveLength(0);
  });

  it("keeps a newer failure, edit and refusal on the same record", async () => {
    const { get, publish, delta, refresh, complete } = runningBot();
    const queued = {
      ...runningReply(),
      blocks: [
        reply("failed", "First", 10),
        reply("edit", "Original", 11),
        {
          ...reply("out", "Third", 12),
          externalReply: { sendId: "out", status: "queued" as const },
        },
      ],
    };
    publish(2, 0, [queued]);
    await refresh();
    const toolName = queued.blocks[0].toolName;
    delta({
      type: "tool_call.errored",
      timestamp: 13,
      blockId: "failed",
      toolName,
      agentMessageSend: { ...SEND, message: "First" },
      terminationReason: "error",
      error: "failed",
    });
    complete("edit", "Corrected.", 14);
    delta({
      type: "tool_call.completed",
      timestamp: 15,
      blockId: "out",
      toolName,
      agentMessageSend: { ...SEND, message: "Third" },
      imageResults: [],
      externalReply: { sendId: "out", status: "refused" },
    });
    await refresh();
    const held = () =>
      get().messages.find((m) => m.messageId === queued.messageId);
    const after = held();
    expect(after).toMatchObject({ blocksVersion: 6 });
    publish(2, 0, [queued]);
    await refresh();
    expect(held()).toEqual(after);
    expect(screen.queryAllByText("Corrected.")).toHaveLength(1);
    expect(screen.queryByText("First")).toBeNull();
  });

  it("inserts a missing interior reply before its next surviving neighbor", async () => {
    const { publish, shown } = runningBot();

    const msg = runningReply();
    const send = msg.blocks[0],
      later = reply("later", "Later.", 13);
    const prefix = runningPrefix().blocks;
    publish(2, 0, [{ ...msg, blocks: [...prefix, send, later] }]);
    await shown();
    publish(2, 0, [{ ...msg, blocksVersion: 6, blocks: [...prefix, later] }]);
    await shown();
    expect(rowTop(SEND.message)).toBeLessThan(rowTop("Later."));
  });

  it("keeps the completed send over repeated streaming copies without charging twice", async () => {
    const { send, publish, shown, get } = runningBot();

    await send();
    const msg = runningReply();

    const started = {
      ...msg,
      blocksVersion: 2,
      blocks: msg.blocks.map((b) => ({
        ...b,
        status: "streaming" as const,
        endedAt: null,
      })),
    };
    const entry = () =>
      get().transcriptWindow.records.messages.get(msg.messageId);
    publish(2, 0, [started]);
    await shown();
    expect(entry()?.record).toMatchObject({
      blocks: [{ blockId: "send-t", status: "completed" }],
    });
    const bytes = entry()?.bytes;
    const carried = entry()?.record;
    if (!carried) throw new Error("Expected a stored reply");
    expect(bytes).toBe(recordByteLength(carried));
    publish(2, 0, [started]);
    await shown();
    expect(entry()?.bytes).toBe(bytes);
    publish(2, 0, [msg]);
    await shown();
    expect(entry()?.bytes).toBe(recordByteLength(msg));
  });
});
