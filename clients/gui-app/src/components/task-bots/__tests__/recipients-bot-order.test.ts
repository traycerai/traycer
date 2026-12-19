import { describe, expect, it } from "vitest";
import type { Recipient } from "@/components/task-bots/recipients";
import { recipientsInBotOrder } from "@/components/task-bots/recipients";

const recipients: ReadonlyArray<Recipient> = [
  {
    chatId: "bot-a",
    kind: "bot",
    title: "A",
    appearance: null,
    canReceive: true,
  },
  {
    chatId: "thread-a",
    kind: "thread",
    title: "A thread",
    appearance: null,
    canReceive: true,
  },
  {
    chatId: "bot-b",
    kind: "bot",
    title: "B",
    appearance: null,
    canReceive: true,
  },
  {
    chatId: "thread-b",
    kind: "thread",
    title: "B thread",
    appearance: null,
    canReceive: true,
  },
  {
    chatId: "bot-c",
    kind: "bot",
    title: "C",
    appearance: null,
    canReceive: true,
  },
];

describe("recipientsInBotOrder", () => {
  it("returns the base list when no order is served", () => {
    expect(recipientsInBotOrder(recipients, null)).toBe(recipients);
  });

  it("moves each bot and its threads as a block while retaining unplaced order", () => {
    expect(
      recipientsInBotOrder(recipients, ["me:bot-b"]).map(
        ({ chatId }) => chatId,
      ),
    ).toEqual(["bot-b", "thread-b", "bot-a", "thread-a", "bot-c"]);
  });
});
