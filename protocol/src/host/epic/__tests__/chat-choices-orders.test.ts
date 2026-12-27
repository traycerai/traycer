import { describe, expect, it } from "vitest";
import type { ChatChoicesResponse } from "@traycer/protocol/host/epic/chat-choices";
import { ChatChoicesHostDouble } from "@traycer/protocol/host/epic/__fixtures__/chat-choices-host";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const contract = hostRpcRegistry["epic.chatChoices"][1].versions[0].contract;
const place = { kind: "bot" } as const;
const requestId = "123e4567-e89b-42d3-a456-426614174000";

function save(chatId: string, id: string, seen: number) {
  return contract.requestSchema.parse({
    kind: "save",
    epicId: "epic-1",
    life: "life-1",
    requestId: id,
    place,
    chats: [{ chatId, seen, threadsTold: false }],
  });
}

function takeBack(chatId: string, id: string, seen: number) {
  return contract.requestSchema.parse({
    kind: "takeBack",
    epicId: "epic-1",
    life: "life-1",
    requestId: id,
    chats: [{ chatId, seen }],
  });
}

type Answer = ChatChoicesResponse;

class ChoiceReader {
  newest: Extract<Answer, { kind: "choices" }> | null = null;
  readonly outcomes = new Map<string, string>();
  readonly ordinaryChanges: string[] = [];
  private readonly staleLives = new Set<string>();

  pressAnswer(id: string, answer: Answer): void {
    if (answer.kind !== "choices") return;
    const result = answer.results[0];
    if (result !== undefined) this.outcomes.set(id, result.status);
    this.readAnswer(answer);
  }

  readAnswer(answer: Answer): void {
    if (answer.kind === "none") return;
    if (this.staleLives.has(answer.life)) return;
    if (this.newest === null) {
      this.newest = answer;
      return;
    }
    if (answer.life !== this.newest.life) {
      this.staleLives.add(this.newest.life);
      this.newest = answer;
      return;
    }
    if (answer.number >= this.newest.number) this.newest = answer;
  }
}

function interleavings(
  events: readonly string[],
  before: ReadonlyArray<readonly [string, string]>,
): string[][] {
  const orders: string[][] = [];
  function visit(prefix: string[], remaining: string[]): void {
    if (remaining.length === 0) {
      orders.push(prefix);
      return;
    }
    for (const event of remaining) {
      if (
        before.some(
          ([first, second]) => second === event && !prefix.includes(first),
        )
      )
        continue;
      visit(
        [...prefix, event],
        remaining.filter((candidate) => candidate !== event),
      );
    }
  }
  visit([], [...events]);
  return orders;
}

describe("chat choices client/host ordering", () => {
  it("keeps a press outcome stable across every valid event interleaving", async () => {
    const events = [
      "save",
      "late-answer",
      "repeat",
      "takeBack",
      "end",
      "choice",
      "hand-move",
      "read",
    ];
    const orders = interleavings(events, [
      ["save", "late-answer"],
      ["save", "repeat"],
      ["save", "takeBack"],
      ["end", "choice"],
    ]);
    for (const order of orders) {
      const host = new ChatChoicesHostDouble();
      const reader = new ChoiceReader();
      const firstRequest = save("chat-a", requestId, 0);
      let lateAnswer: Answer | null = null;
      let repeatedStatus: string | null = null;
      for (const event of order) {
        if (event === "save") lateAnswer = await host.request(firstRequest);
        if (event === "late-answer" && lateAnswer !== null)
          reader.pressAnswer(requestId, lateAnswer);
        if (event === "repeat") {
          const repeated = await host.request(firstRequest);
          const result =
            repeated.kind === "choices" ? repeated.results[0] : undefined;
          repeatedStatus = result?.status ?? null;
          reader.pressAnswer(requestId, repeated);
        }
        if (event === "takeBack") {
          const current = await host.request({
            kind: "read",
            epicId: "epic-1",
          });
          const entry =
            current.kind === "choices"
              ? current.choices.find((choice) => choice.chatId === "chat-a")
              : undefined;
          if (entry !== undefined && entry.status === "waiting") {
            await host.request(
              takeBack(
                "chat-a",
                "123e4567-e89b-42d3-a456-426614174001",
                entry.number,
              ),
            );
          }
        }
        if (event === "end") host.endMigration();
        if (event === "choice") host.finishChoice("chat-a", "changed");
        if (event === "hand-move")
          host.moveChatByHand("chat-a", {
            kind: "agent",
            botChatId: "hand-bot",
          });
        if (event === "read")
          reader.readAnswer(
            await host.request({ kind: "read", epicId: "epic-1" }),
          );
      }
      if (lateAnswer !== null) reader.pressAnswer(requestId, lateAnswer);
      const outcome = reader.outcomes.get(requestId);
      expect(outcome).toBeDefined();
      expect(repeatedStatus).toBe(outcome);
      expect(host.ordinaryChanges).toEqual([]);
      expect(reader.ordinaryChanges).toEqual([]);
      const savedPresses = host.savedChoicesMade.filter(
        (entry) => entry.chatId === "chat-a",
      );
      expect(savedPresses.length).toBeLessThanOrEqual(1);
      if (host.whereChatStands("chat-a")?.kind === "agent") {
        expect(host.whereChatStands("chat-a")).toEqual({
          kind: "agent",
          botChatId: "hand-bot",
        });
      }
    }
  });

  it("uses a save's results when a newer read arrives first", async () => {
    const host = new ChatChoicesHostDouble();
    const reader = new ChoiceReader();
    reader.readAnswer(await host.request({ kind: "read", epicId: "epic-1" }));
    const press = save("chat-a", requestId, 0);
    const saveAnswer = await host.request(press);
    host.moveChatByHand("chat-a", place);
    host.endMigration();
    const newer = await host.request({ kind: "read", epicId: "epic-1" });
    reader.readAnswer(newer);
    reader.pressAnswer(requestId, saveAnswer);
    expect(reader.newest?.number).toBe(2);
    expect(reader.outcomes.get(requestId)).toBe("saved");
    expect(saveAnswer.kind === "choices" ? saveAnswer.results : []).toEqual([
      { chatId: "chat-a", status: "saved" },
    ]);
  });

  it("expires a repeated press after the stored choices are dropped", async () => {
    const host = new ChatChoicesHostDouble();
    const press = save("chat-a", requestId, 0);
    await host.request(press);
    host.dropChoices();
    const repeated = await host.request(press);
    expect(repeated.kind === "choices" ? repeated.results : []).toEqual([
      { chatId: "chat-a", status: "expired" },
    ]);
    expect(repeated.kind === "choices" ? repeated.choices : []).toEqual([]);
    expect(host.savedChoicesMade).toHaveLength(0);
  });

  it.each(["first", "repeated"] as const)(
    "does not act on too-late for the %s sending",
    async (sending) => {
      const host = new ChatChoicesHostDouble();
      const press = save("chat-a", requestId, 0);
      host.moveChatByHand("chat-a", { kind: "agent", botChatId: "hand-bot" });
      host.endMigration();
      const result = await host.request(press);
      const answer =
        sending === "repeated" ? await host.request(press) : result;
      expect(answer.kind === "choices" ? answer.results : []).toEqual([
        { chatId: "chat-a", status: "too-late" },
      ]);
      expect(host.whereChatStands("chat-a")).toEqual({
        kind: "agent",
        botChatId: "hand-bot",
      });
      expect(host.ordinaryChanges).toEqual([]);
    },
  );

  it("rejects reusing a request id for other content", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    await expect(host.request(save("chat-b", requestId, 0))).rejects.toThrow(
      "requestId content changed",
    );
  });

  it("refuses only the stale chat and saves the other chat", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    const oldAnswer = await host.request({ kind: "read", epicId: "epic-1" });
    const current =
      oldAnswer.kind === "choices" ? oldAnswer.choices[0] : undefined;
    if (current === undefined) throw new Error("expected current choice");
    host.moveChatByHand("chat-a", { kind: "agent", botChatId: "bot-now" });
    const batch = contract.requestSchema.parse({
      kind: "save",
      epicId: "epic-1",
      life: "life-1",
      requestId: "123e4567-e89b-42d3-a456-426614174002",
      place,
      chats: [
        { chatId: "chat-a", seen: current.number, threadsTold: false },
        { chatId: "chat-b", seen: 0, threadsTold: true },
      ],
    });
    const answer = await host.request(batch);
    expect(answer.kind === "choices" ? answer.results : []).toEqual([
      {
        chatId: "chat-a",
        status: "refused",
        reason: "changed-since-asked",
        connections: [],
      },
      { chatId: "chat-b", status: "saved" },
    ]);
  });

  it("uses the taken-back entry number when saving again, while zero fits no entry", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    const read = await host.request({ kind: "read", epicId: "epic-1" });
    const old = read.kind === "choices" ? read.choices[0] : undefined;
    if (old === undefined) throw new Error("expected saved choice");
    const backed = await host.request(
      takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174003", old.number),
    );
    const tombstone = backed.kind === "choices" ? backed.choices[0] : undefined;
    if (tombstone?.status !== "taken-back")
      throw new Error("expected tombstone");
    expect(
      (
        await host.request(
          save(
            "chat-a",
            "123e4567-e89b-42d3-a456-426614174004",
            tombstone.number,
          ),
        )
      ).kind,
    ).toBe("choices");
    const zero = await host.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174005", 0),
    );
    expect(zero.kind === "choices" ? zero.results[0]?.status : null).toBe(
      "refused",
    );
  });

  it("takes back a waiting choice after the end, but not one already made", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    const read = await host.request({ kind: "read", epicId: "epic-1" });
    const waiting = read.kind === "choices" ? read.choices[0] : undefined;
    if (waiting === undefined) throw new Error("expected waiting choice");
    host.endMigration();
    const takenBack = await host.request(
      takeBack(
        "chat-a",
        "123e4567-e89b-42d3-a456-426614174006",
        waiting.number,
      ),
    );
    expect(
      takenBack.kind === "choices" ? takenBack.results[0]?.status : null,
    ).toBe("taken-back");

    const secondHost = new ChatChoicesHostDouble();
    await secondHost.request(save("chat-a", requestId, 0));
    secondHost.finishChoice("chat-a", "changed");
    const changed = await secondHost.request({
      kind: "read",
      epicId: "epic-1",
    });
    const made = changed.kind === "choices" ? changed.choices[0] : undefined;
    if (made === undefined) throw new Error("expected made choice");
    secondHost.endMigration();
    const tooLate = await secondHost.request(
      takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174007", made.number),
    );
    expect(tooLate.kind === "choices" ? tooLate.results[0]?.status : null).toBe(
      "too-late",
    );
  });

  it("does not show or keep a repeated press from a former task life", async () => {
    const host = new ChatChoicesHostDouble();
    const reader = new ChoiceReader();
    reader.readAnswer(await host.request({ kind: "read", epicId: "epic-1" }));
    const press = save("chat-a", requestId, 0);
    const oldAnswer = await host.request(press);
    host.makeTaskAgain();
    const repeated = await host.request(press);
    reader.readAnswer(repeated);
    reader.readAnswer(oldAnswer);
    expect(reader.newest?.life).toBe("life-2");
    expect(repeated.kind === "choices" ? repeated.life : null).toBe("life-2");
    expect(repeated.kind === "choices" ? repeated.results : []).toEqual([
      {
        chatId: "chat-a",
        status: "refused",
        reason: "not-allowed",
        connections: [],
      },
    ]);
    expect(repeated.kind === "choices" ? repeated.choices : []).toEqual([]);
  });

  it("returns none when access is gone, including for a known request", async () => {
    const host = new ChatChoicesHostDouble();
    const press = save("chat-a", requestId, 0);
    await host.request(press);
    host.takeAccessAway();
    expect(await host.request(press)).toEqual({
      kind: "none",
      reason: "no-access",
    });
  });
});
