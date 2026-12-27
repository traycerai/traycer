import { describe, expect, it } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  botsToChoose,
  chatsToChoose,
  choicesWith,
  placeOf,
  standingChats,
} from "@/lib/chat-choices/chat-places";
import {
  chat,
  chatsOf,
  choicesAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const WORKER_A: ChatChoicePlace = { kind: "agent", botChatId: "a" };
const WORKER_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
const THREAD_A: ChatChoicePlace = { kind: "thread", botChatId: "a" };
const THREAD_B: ChatChoicePlace = { kind: "thread", botChatId: "b" };

describe("where chats will be during migration", () => {
  it("prefers a choice, and resolves a certain worker through its chat ancestry", () => {
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("b", { parentChatId: "a", role: { kind: "agent" } }),
      chat("c", { parentChatId: "b", role: { kind: "agent" } }),
      chat("grey", { parentChatId: "a", role: null }),
    ]);
    const choices = new Map([["c", WORKER_B]]);

    expect(placeOf("b", chats, new Map())).toEqual(WORKER_A);
    expect(placeOf("c", chats, new Map())).toEqual(WORKER_A);
    expect(placeOf("c", chats, choices)).toEqual(WORKER_B);
    expect(placeOf("grey", chats, new Map())).toBeNull();
  });

  it("uses the answer's parent for chosen chats and keeps standing chats where they were", () => {
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("b", { parentChatId: "a", role: { kind: "agent" } }),
      chat("c", { role: null }),
      chat("d", { role: BOT }),
      chat("unknown", { role: null }),
      chat("origin", {
        parentChatId: "a",
        role: { kind: "thread", botChatId: "a" },
        canChoose: false,
      }),
      chat("nested-thread", {
        parentChatId: "origin",
        role: { kind: "thread", botChatId: "a" },
        canChoose: false,
      }),
    ]);
    const answer = choicesAnswer(
      "m1",
      [{ chatId: "b", place: WORKER_A, parentChatId: "c", status: "waiting" }],
      true,
    );
    const standing = standingChats(chats, answer);

    expect(standing.get("b")).toEqual({ place: WORKER_A, parentChatId: "c" });
    expect(standing.get("d")).toEqual({ place: BOT, parentChatId: null });
    expect(standing.get("a")).toEqual({ place: BOT, parentChatId: null });
    expect(standing.get("unknown")).toEqual({
      place: null,
      parentChatId: null,
    });
    expect(standing.get("nested-thread")).toEqual({
      place: THREAD_A,
      parentChatId: "a",
    });
  });

  it("offers bots in sidebar order, excluding selected, archived, unknown, and still-under choices", () => {
    const chats = chatsOf([
      chat("self", { role: BOT, createdAt: 1 }),
      chat("own", { role: BOT, createdAt: 2 }),
      chat("certain", { role: BOT, canChoose: false, createdAt: 3 }),
      chat("archived", { role: BOT, archived: true, createdAt: 4 }),
      chat("grey", { role: null, createdAt: 5 }),
      chat("nested", { parentChatId: "self", role: BOT, createdAt: 6 }),
      chat("worker", {
        parentChatId: "own",
        role: { kind: "agent" },
        createdAt: 7,
      }),
    ]);
    const choices = new Map([["grey", BOT]]);

    expect(
      botsToChoose(["self"], chats, choices, [
        "certain",
        "own",
        "self",
        "nested",
        "grey",
      ]).map(({ chatId }) => chatId),
    ).toEqual(["own", "certain", "grey"]);
  });

  it("moves a chat's own choices along when their chosen bot changes role", () => {
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("worker", { parentChatId: "a", role: { kind: "agent" } }),
      chat("thread", {
        parentChatId: "a",
        role: { kind: "thread", botChatId: "a" },
      }),
      chat("real", { parentChatId: "a", role: { kind: "agent" } }),
      chat("other", { role: BOT }),
    ]);
    const before = new Map<string, ChatChoicePlace>([
      ["a", BOT],
      ["worker", WORKER_A],
      ["thread", THREAD_A],
    ]);
    const wanted = new Map<string, ChatChoicePlace | null>([["a", THREAD_B]]);

    expect(choicesWith(before, wanted, chats)).toEqual(
      new Map([
        ["a", THREAD_B],
        ["thread", BOT],
      ]),
    );
    expect(choicesWith(before, new Map([["a", BOT]]), chats)).toEqual(
      new Map([
        ["worker", WORKER_A],
        ["thread", THREAD_A],
      ]),
    );
  });

  it("removes a grey chat and its dependents when taking the bot choice back", () => {
    const chats = chatsOf([
      chat("grey", { role: null }),
      chat("worker", { parentChatId: "grey", role: null }),
      chat("thread", { parentChatId: "grey", role: null }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([
      ["grey", BOT],
      ["worker", { kind: "agent", botChatId: "grey" }],
      ["thread", { kind: "thread", botChatId: "grey" }],
    ]);

    expect(choicesWith(choices, new Map([["grey", null]]), chats)).toEqual(
      new Map(),
    );
  });

  it("leaves out the original worker or bot place unless an ancestor changed", () => {
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("b", { parentChatId: "a", role: { kind: "agent" } }),
      chat("c", { parentChatId: "b", role: { kind: "agent" } }),
    ]);

    expect(choicesWith(new Map(), new Map([["b", WORKER_A]]), chats)).toEqual(
      new Map(),
    );
    expect(choicesWith(new Map(), new Map([["a", BOT]]), chats)).toEqual(
      new Map(),
    );
    expect(choicesWith(new Map(), new Map([["a", THREAD_B]]), chats)).toEqual(
      new Map([["a", THREAD_B]]),
    );
  });
  it("offers only editable chats when the answer remains open", () => {
    const chats = chatsOf([
      chat("available", { role: null }),
      chat("locked", { role: null, canChoose: false }),
      chat("certain", { role: BOT, canChoose: false }),
    ]);
    const open = choicesAnswer("open", [], true);
    const closed = choicesAnswer("closed", [], false);

    expect(
      chatsToChoose(chats, open, "owner").map(({ chatId }) => chatId),
    ).toEqual(["available"]);
    expect(
      chatsToChoose(chats, open, "editor").map(({ chatId }) => chatId),
    ).toEqual(["available"]);
    expect(chatsToChoose(chats, open, "viewer")).toEqual([]);
    expect(chatsToChoose(chats, open, null)).toEqual([]);
    expect(chatsToChoose(chats, closed, "owner")).toEqual([]);
    expect(chatsToChoose(chats, null, "owner")).toEqual([]);
    expect(
      chatsToChoose(chats, { kind: "none", reason: "not-kept" }, "owner"),
    ).toEqual([]);
  });
});
