import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  person,
  SEND,
  slice,
  steer,
  steeredTurn,
  steerBlock,
  runningPrefix,
  runningReply,
  rowTop,
  reply,
  runningBot,
} from "./chat-messages-bots-store-helpers";

describe("a delivered reply during a running Focused turn", () => {
  it.each(["confirmed", "following reply", "missing", "started"])(
    "places each delivered reply once after its steer (%s)",
    async (mode) => {
      const bot = await steeredTurn();
      const { head, u1, u2, last, frozen, entries, held, id, two, post } = bot;
      const next = reply("next", "Update 24", 16),
        third = reply("third", "Update 25", 17);
      if (mode === "following reply") {
        bot.complete("next", "Update 24", 16);
        bot.complete("third", "Update 25", 17);
      }
      const started = {
        ...reply(id, "Update 23", 15),
        status: "streaming" as const,
        endedAt: null,
      };
      const partial =
        mode === "missing" || mode === "started"
          ? {
              ...last,
              blocksVersion: mode === "missing" ? 2 : 3,
              blocks: [
                steerBlock(two, 13),
                post,
                ...(mode === "started" ? [started] : []),
              ],
            }
          : last;
      const before = held();
      await bot.refresh();
      expect(screen.queryAllByText("Update 23")).toHaveLength(1);
      async function check() {
        await bot.refresh();
        expect(rowTop(two)).toBeLessThan(rowTop("Update 23"));
        if (mode === "following reply") {
          expect(rowTop("Update 23")).toBeLessThan(rowTop("Update 24"));
          expect(rowTop("Update 24")).toBeLessThan(rowTop("Update 25"));
        }
      }
      bot.publish(6, 2, [head, frozen, partial, u1, u2]);
      await check();
      bot.index(6, 3, [{ type: "appended", entries }]);
      await check();
      expect(held().blocksVersion).toBe(before.blocksVersion);
      expect(held().blocks).toEqual(
        before.blocks.filter((b) => ![id, "next", "third"].includes(b.blockId)),
      );
      const current =
        mode === "following reply"
          ? {
              ...last,
              blocksVersion: 5,
              timestamp: 17,
              blocks: [...last.blocks, next, third],
            }
          : last;
      bot.publish(6, 3, [head, frozen, current, u1, u2]);
      await check();
      if (mode === "following reply") {
        bot.complete(id, "Update 23", 15);
        await check();
      }
    },
  );

  it("keeps the newer text and finished Read when a reply moves", async () => {
    const { head, u1, u2, last, frozen, held, delta, publish, refresh, read } =
      await steeredTurn();
    const tool = { ...read, blockId: "read" };
    delta({ ...tool, type: "tool_call.started", timestamp: 16, input: {} });
    const partial = {
      ...last,
      blocksVersion: 4,
      blocks: [
        ...last.blocks,
        ...held().blocks.filter((b) => b.blockId === "read"),
      ],
    };
    delta({
      type: "text.delta",
      blockId: "post",
      timestamp: 17,
      delta: " again",
    });
    delta({
      ...tool,
      type: "tool_call.completed",
      timestamp: 18,
      imageResults: [],
    });
    publish(6, 2, [head, frozen, partial, u1, u2]);
    await refresh();
    expect(held().blocks.find((b) => b.blockId === "read")).toMatchObject({
      status: "completed",
    });
    expect(held().blocks.find((b) => b.blockId === "post")).toMatchObject({
      text: "thinking again",
    });
  });

  it("hands a live reply to a new slice before the index catches up with a pending send", async () => {
    const { get, send, refresh, index, publish, queueNext, accept } =
      runningBot();

    const u = person("steer", 7);
    accept(u);
    queueNext();
    await send();
    expect(get().liveAssistantMessage).not.toBeNull();
    expect(screen.getByText("Next")).toBeDefined();
    const reply = runningReply();
    const messages = [
      runningPrefix(),
      {
        ...reply,
        messageId: "last",
        blocks: [steerBlock("steer", 7), ...reply.blocks],
      },
      u,
    ];
    publish(4, 0, messages);
    await refresh();
    expect(get().liveAssistantMessage).toBeNull();
    expect(get().transcriptWindow.skeletonComplete).toBe(false);
    expect(screen.queryAllByText(SEND.message)).toHaveLength(1);
    index(4, 1, [
      {
        type: "appended",
        entries: [slice(0, 5), steer(u), slice(1, 7)],
      },
    ]);
    await refresh();
    expect(screen.queryAllByText(SEND.message)).toHaveLength(1);
  });
});
