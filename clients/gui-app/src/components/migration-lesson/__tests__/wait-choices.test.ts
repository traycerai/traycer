import { describe, expect, it } from "vitest";
import type {
  ChatChoicePlace,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import {
  withChoices,
  waitPairs,
} from "@/components/migration-lesson/wait-pairs";
import type { BeforeNowChat } from "@/components/migration-lesson/before-now-pairs";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { chatsOf } from "@/lib/chat-choices/__tests__/chat-choices-rig";

const bot = (): ChatChoicePlace => ({ kind: "bot" });
const worker = (botChatId: string): ChatChoicePlace => ({
  kind: "agent",
  botChatId,
});
const thread = (botChatId: string): ChatChoicePlace => ({
  kind: "thread",
  botChatId,
});
function computer(
  chatId: string,
  parentChatId: string | null,
  role: ChatDuringMigration["role"],
): ChatDuringMigration {
  return {
    chatId,
    title: chatId,
    parentChatId,
    createdAt: Number(chatId.slice(1)) || 1,
    archived: false,
    role,
    canChoose: true,
  };
}
function rows(entries: readonly ChatDuringMigration[]): BeforeNowChat[] {
  return entries.map((entry) => ({
    id: entry.chatId,
    name: entry.title,
    appearance: null,
    wasUnder: entry.parentChatId,
    kind:
      entry.role?.kind === "agent"
        ? "worker"
        : (entry.role?.kind ?? "not-known"),
    isUnder: entry.parentChatId,
    threadOf: entry.role?.kind === "thread" ? entry.role.botChatId : null,
    isNew: false,
    isArchived: entry.archived,
  }));
}
function answer(
  pairs: readonly (readonly [string, ChatChoicePlace])[],
): ChatChoicesResponse {
  return choicesAnswer(
    "m1",
    pairs.map(([chatId, place]) => ({
      chatId,
      place,
      parentChatId: place.kind === "bot" ? null : place.botChatId,
      status: "waiting" as const,
    })),
    true,
  );
}

describe("withChoices and waitPairs", () => {
  it.each([null, { kind: "none", reason: "not available" } as const])(
    "returns the exact rows for no answer (%s)",
    (result) => {
      const before = rows([computer("b1", null, { kind: "bot" })]);
      expect(
        withChoices(
          before,
          chatsOf([computer("b1", null, { kind: "bot" })]),
          result,
        ),
      ).toBe(before);
    },
  );

  it("returns the very same rows for an answer with no choices", () => {
    const before = rows([computer("b1", null, { kind: "bot" })]);
    expect(
      withChoices(
        before,
        chatsOf([computer("b1", null, { kind: "bot" })]),
        answer([]),
      ),
    ).toBe(before);
  });

  it("makes a chosen worker a bot and carries its own worker with it", () => {
    const entries = [
      computer("b1", null, { kind: "bot" }),
      computer("w2", "b1", { kind: "agent" }),
      computer("w3", "w2", { kind: "agent" }),
    ];
    const drawn = waitPairs(
      withChoices(rows(entries), chatsOf(entries), answer([["w2", bot()]])),
    );
    expect(drawn.flatMap(({ now }) => now.map(({ top }) => top.id))).toContain(
      "w2",
    );
    expect(
      drawn
        .flatMap(({ now }) => now)
        .find(({ top }) => top.id === "w2")
        ?.workers.map(({ chat }) => [chat.id, chat.kind, chat.isUnder]),
    ).toEqual([["w3", "worker", "w2"]]);
  });

  it("keeps a bot's workers with it when the bot becomes a worker or thread", () => {
    for (const place of [worker("b2"), thread("b2")]) {
      const entries = [
        computer("b1", null, { kind: "bot" }),
        computer("b2", null, { kind: "bot" }),
        computer("w3", "b1", { kind: "agent" }),
      ];
      const drawn = waitPairs(
        withChoices(rows(entries), chatsOf(entries), answer([["b1", place]])),
      );
      const newHome = drawn
        .flatMap(({ now }) => now)
        .find(({ top }) => top.id === "b2");
      expect(newHome?.top.id).toBe("b2");
      expect(newHome?.top.kind).toBe("bot");
      if (place.kind === "agent") {
        expect(
          newHome?.workers.map(({ chat }) => [chat.id, chat.isUnder]),
        ).toEqual([
          ["b1", "b2"],
          ["w3", "b1"],
        ]);
      } else {
        expect(
          newHome?.threads.map(({ chat }) => [chat.id, chat.isUnder]),
        ).toEqual([["b1", "b2"]]);
        expect(
          newHome?.workers.map(({ chat }) => [chat.id, chat.isUnder]),
        ).toEqual([["w3", "b1"]]);
      }
    }
  });

  it("uses parentChatId from the answer even when it differs from the bot", () => {
    const entries = [
      computer("b1", null, { kind: "bot" }),
      computer("b2", null, { kind: "bot" }),
      computer("w3", "b1", { kind: "agent" }),
      computer("w4", "b2", { kind: "agent" }),
    ];
    const result = choicesAnswer(
      "m1",
      [
        {
          chatId: "w3",
          place: worker("b2"),
          parentChatId: "w4",
          status: "waiting",
        },
      ],
      true,
    );
    const drawn = waitPairs(
      withChoices(rows(entries), chatsOf(entries), result),
    );
    const checkout = drawn
      .flatMap(({ now }) => now)
      .find(({ top }) => top.id === "b2");
    expect(
      checkout?.workers.map(({ chat, depth }) => [
        chat.id,
        chat.isUnder,
        depth,
      ]),
    ).toEqual([
      ["w4", "b2", 0],
      ["w3", "w4", 1],
    ]);
  });

  it("keeps a thread with its own bot when its starting chat moves", () => {
    const entries = [
      computer("b1", null, { kind: "bot" }),
      computer("b2", null, { kind: "bot" }),
      computer("w3", "b1", { kind: "agent" }),
      computer("t4", "w3", { kind: "thread", botChatId: "b1" }),
    ];
    const result = waitPairs(
      withChoices(
        rows(entries),
        chatsOf(entries),
        answer([["w3", worker("b2")]]),
      ),
    );
    const stripe = result
      .flatMap(({ now }) => now)
      .find(({ top }) => top.id === "b1");
    expect(
      stripe?.threads.map(({ chat }) => [chat.id, chat.threadOf, chat.isUnder]),
    ).toEqual([["t4", "b1", null]]);
  });

  it("draws a grey chat chosen as a bot as a bot", () => {
    const entries = [computer("g1", null, null)];
    const drawn = waitPairs(
      withChoices(rows(entries), chatsOf(entries), answer([["g1", bot()]])),
    );
    expect(
      drawn.map(({ id, now }) => [id, now.map(({ top }) => top.id)]),
    ).toEqual([["g1", ["g1"]]]);
    expect(drawn[0]?.now[0]?.top.kind).toBe("bot");
  });
});
