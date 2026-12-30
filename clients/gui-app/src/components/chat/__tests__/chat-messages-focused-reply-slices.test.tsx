import { describe, it, expect } from "vitest";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  person,
  steerBlock,
  runningPrefix,
  rowTop,
  reply,
  slice,
  steer,
  steeredTurn,
} from "./chat-messages-bots-store-helpers";

describe("a delivered reply during a running Focused turn", () => {
  const three = "7a0577aa-3573-4363-b24c-2c1e793ab289";
  it.each([
    "newer predecessor",
    "two new slices",
    "last slice silent",
    "pending removed",
    "turn goes idle",
  ])("shows the new slices while the index is short (%s)", async (mode) => {
    const bot = await steeredTurn();
    const { head, u1, u2, last, frozen, entries, two, post } = bot;
    const several = mode === "two new slices" || mode === "last slice silent";
    const missed = {
      ...runningPrefix().blocks[0],
      blockId: "missed",
      timestamp: 12,
    };
    const prior =
      mode === "newer predecessor"
        ? {
            ...frozen,
            blocksVersion: 55,
            blocks: [...frozen.blocks, missed],
          }
        : frozen;
    const records: Message[] = [head, prior, last];
    const users = [u1, u2];
    if (several) {
      const u3 = person(three, 16);
      bot.accept(u3);
      if (mode === "two new slices") bot.complete("next", "Update 24", 17);
      users.push(u3);
      entries.push(steer(u3), slice(3, 16));
      const extra =
        mode === "two new slices"
          ? reply("next", "Update 24", 17)
          : { ...post, blockId: "quiet", timestamp: 17 };
      records.push({
        ...last,
        messageId: "761aa67f-18a5-4161-99f3-e9044d8459e0",
        startedAt: 16,
        timestamp: 17,
        blocksVersion: 2,
        blocks: [steerBlock(three, 16), extra],
      });
    }
    bot.queueNext();
    await bot.refresh();
    expect(rowTop("Update 23")).toBeLessThan(rowTop("Next"));
    const count = 4 + entries.length;
    bot.publish(count, 2, [...records, ...users]);
    async function check() {
      await bot.refresh();
      expect(rowTop(two)).toBeLessThan(rowTop("Update 23"));
      if (several) expect(rowTop("Update 23")).toBeLessThan(rowTop(three));
      if (mode === "two new slices")
        expect(rowTop(three)).toBeLessThan(rowTop("Update 24"));
      if (bot.opened.pending.length) {
        const lastReply = mode === "two new slices" ? "Update 24" : "Update 23";
        expect(rowTop(lastReply)).toBeLessThan(rowTop("Next"));
      }
    }
    await check();
    if (mode === "pending removed") {
      bot.opened.pending.length = 0;
      bot.delta({
        type: "text.delta",
        blockId: "post",
        timestamp: 18,
        delta: ".",
      });
      await check();
    }
    if (mode === "turn goes idle") {
      bot.idle();
      await check();
    }
    expect(bot.get().transcriptWindow.skeletonComplete).toBe(false);
    bot.index(count, 3, [{ type: "appended", entries }]);
    await check();
  });
});
