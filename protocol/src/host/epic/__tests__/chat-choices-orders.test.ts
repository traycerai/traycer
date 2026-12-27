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
  readonly outcomes = new Map<string, string[]>();
  private readonly staleLives = new Set<string>();

  pressAnswer(id: string, answer: Answer): void {
    if (answer.kind !== "choices") return;
    const result = answer.results[0];
    if (result !== undefined) {
      this.outcomes.set(id, [...(this.outcomes.get(id) ?? []), result.status]);
    }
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
  it.each([
    { takeBack: false, handMove: false },
    { takeBack: false, handMove: true },
    { takeBack: true, handMove: false },
    { takeBack: true, handMove: true },
  ])(
    "keeps outcomes and places stable for $takeBack takeBack / $handMove handMove orders",
    async ({ takeBack: withTakeBack, handMove: withHandMove }) => {
      const events = [
        "save",
        "late-answer",
        "repeat",
        ...(withTakeBack ? ["takeBack"] : []),
        "end",
        "take-up",
        "choice",
        ...(withHandMove ? ["hand-move"] : []),
      ];
      const before: Array<readonly [string, string]> = [
        ["save", "late-answer"],
        ["save", "repeat"],
        ["end", "take-up"],
        ["take-up", "choice"],
      ];
      if (withTakeBack) before.push(["save", "takeBack"]);
      if (withHandMove) before.push(["end", "hand-move"]);
      const orders = interleavings(events, before);
      let ordersWithMadeChoice = 0;
      let takenBackOrders = 0;
      let tooLateOrders = 0;
      for (const order of orders) {
        const host = new ChatChoicesHostDouble();
        const reader = new ChoiceReader();
        const firstRequest = save("chat-a", requestId, 0);
        let lateAnswer: Answer | null = null;
        let takeBackFirst: Answer | null = null;
        let takeBackRepeat: Answer | null = null;
        let takeBackId = "";
        let takeBackFacts = {
          wasMade: false,
          wasTakenUp: false,
          entryGone: false,
        };
        const handPlace = { kind: "agent" as const, botChatId: "hand-bot" };
        let lastSnapshot: Answer | null = null;
        for (const event of order) {
          if (event === "save") lateAnswer = await host.request(firstRequest);
          if (event === "late-answer" && lateAnswer !== null)
            reader.pressAnswer(requestId, lateAnswer);
          if (event === "repeat") {
            const repeated = await host.request(firstRequest);
            reader.pressAnswer(requestId, repeated);
          }
          if (event === "takeBack") {
            const entry =
              lastSnapshot?.kind === "choices"
                ? lastSnapshot.choices.find(
                    (choice) => choice.chatId === "chat-a",
                  )
                : undefined;
            takeBackFacts = {
              wasMade:
                entry?.status === "changed" ||
                entry?.status === "already-there",
              wasTakenUp:
                order.indexOf("save") < order.indexOf("take-up") &&
                order.indexOf("take-up") < order.indexOf("takeBack"),
              entryGone: entry === undefined,
            };
            takeBackId = "123e4567-e89b-42d3-a456-426614174001";
            const request = takeBack("chat-a", takeBackId, entry?.number ?? 0);
            takeBackFirst = await host.request(request);
            takeBackRepeat = await host.request(request);
            reader.pressAnswer(takeBackId, takeBackRepeat);
          }
          if (event === "end") host.endMigration();
          if (event === "take-up") host.takeUpChoice("chat-a");
          if (event === "choice") host.finishChoice("chat-a", "changed");
          if (event === "hand-move") host.moveChatByHand("chat-a", handPlace);
          const snapshot = await host.request({
            kind: "read",
            epicId: "epic-1",
          });
          expect(contract.responseSchema.parse(snapshot)).toEqual(snapshot);
          reader.readAnswer(snapshot);
          lastSnapshot = snapshot;
          if (snapshot.kind === "choices") {
            if (event === "hand-move") {
              expect(
                snapshot.choices.some((choice) => choice.chatId === "chat-a"),
              ).toBe(false);
              expect(
                snapshot.undo.some((entry) => entry.chatId === "chat-a"),
              ).toBe(false);
            }
            for (const choice of snapshot.choices) {
              expect(
                snapshot.undo.some((entry) => entry.chatId === choice.chatId),
              ).toBe(choice.status === "changed");
            }
          }
        }
        if (takeBackFirst !== null && takeBackRepeat !== null) {
          reader.pressAnswer(takeBackId, takeBackFirst);
        }
        expect(lastSnapshot).not.toBeNull();
        expect(reader.newest?.number).toBe(
          lastSnapshot?.kind === "choices" ? lastSnapshot.number : undefined,
        );
        expect(reader.newest?.choices).toEqual(
          lastSnapshot?.kind === "choices" ? lastSnapshot.choices : undefined,
        );
        const saveOutcomes = reader.outcomes.get(requestId) ?? [];
        expect(new Set(saveOutcomes).size).toBe(1);
        expect(saveOutcomes.length).toBeGreaterThan(0);
        if (takeBackId !== "") {
          const takeBackOutcomes = reader.outcomes.get(takeBackId) ?? [];
          expect(new Set(takeBackOutcomes).size).toBe(1);
          expect(takeBackOutcomes.length).toBeGreaterThan(0);
          const takeBackOutcome =
            takeBackRepeat?.kind === "choices"
              ? takeBackRepeat.results[0]?.status
              : undefined;
          if (takeBackOutcome === "taken-back") {
            takenBackOrders += 1;
            expect(takeBackFacts.wasMade).toBe(false);
            expect(takeBackFacts.wasTakenUp).toBe(false);
            expect(takeBackFacts.entryGone).toBe(false);
            expect(
              host.savedChoicesMade.filter(
                (entry) => entry.chatId === "chat-a",
              ),
            ).toEqual([]);
          }
          if (takeBackOutcome === "too-late") {
            tooLateOrders += 1;
            expect(
              takeBackFacts.wasMade ||
                takeBackFacts.wasTakenUp ||
                takeBackFacts.entryGone,
            ).toBe(true);
          }
        }
        const savedPresses = host.savedChoicesMade.filter(
          (entry) => entry.chatId === "chat-a",
        );
        if (savedPresses.length === 1) ordersWithMadeChoice += 1;
        expect(savedPresses.length).toBeLessThanOrEqual(1);
        const expectedPlace = withHandMove ? handPlace : savedPresses[0]?.place;
        expect(host.whereChatStands("chat-a")).toEqual(expectedPlace);
      }
      expect(ordersWithMadeChoice).toBeGreaterThan(0);
      if (withTakeBack) {
        expect(takenBackOrders).toBeGreaterThan(0);
        expect(tooLateOrders).toBeGreaterThan(0);
      }
      expect(orders.length).toBeGreaterThan(0);
    },
  );

  it("uses a save's results when a newer read arrives first", async () => {
    const host = new ChatChoicesHostDouble();
    const reader = new ChoiceReader();
    reader.readAnswer(await host.request({ kind: "read", epicId: "epic-1" }));
    const press = save("chat-a", requestId, 0);
    const saveAnswer = await host.request(press);
    host.endMigration();
    host.moveChatByHand("chat-a", place);
    const newer = await host.request({ kind: "read", epicId: "epic-1" });
    reader.readAnswer(newer);
    reader.pressAnswer(requestId, saveAnswer);
    expect(reader.newest?.number).toBe(2);
    expect(reader.outcomes.get(requestId)).toEqual(["saved"]);
    expect(saveAnswer.kind === "choices" ? saveAnswer.results : []).toEqual([
      { chatId: "chat-a", status: "saved" },
    ]);
  });

  it("expires a repeated press after the stored choices are dropped", async () => {
    const host = new ChatChoicesHostDouble();
    const press = save("chat-a", requestId, 0);
    await host.request(press);
    host.endMigration();
    host.dropChoices();
    const repeated = await host.request(press);
    expect(repeated.kind === "choices" ? repeated.results : []).toEqual([
      { chatId: "chat-a", status: "expired" },
    ]);
    expect(repeated.kind === "choices" ? repeated.choices : []).toEqual([]);
    expect(host.savedChoicesMade).toHaveLength(0);
    expect(await host.request({ kind: "read", epicId: "epic-1" })).toEqual({
      kind: "none",
      reason: "expired",
    });
  });

  it("leaves too-late alone until Try again sends one ordinary change", async () => {
    const host = new ChatChoicesHostDouble();
    const press = save("chat-a", requestId, 0);
    host.endMigration();
    host.moveChatByHand("chat-a", { kind: "agent", botChatId: "hand-bot" });
    const first = await host.request(press);
    expect(first.kind === "choices" ? first.results : []).toEqual([
      { chatId: "chat-a", status: "too-late" },
    ]);
    const repeated = await host.request(press);
    expect(repeated.kind === "choices" ? repeated.results : []).toEqual([
      { chatId: "chat-a", status: "too-late" },
    ]);
    expect(host.ordinaryChanges).toEqual([]);

    const retryPlace = { kind: "agent" as const, botChatId: "retry-bot" };
    host.receiveOrdinaryChange("chat-a", retryPlace);
    expect(host.ordinaryChanges).toEqual([
      { chatId: "chat-a", place: retryPlace },
    ]);
    expect(host.whereChatStands("chat-a")).toEqual(retryPlace);
    const afterTryAgain = await host.request(press);
    expect(
      afterTryAgain.kind === "choices" ? afterTryAgain.results : [],
    ).toEqual(repeated.kind === "choices" ? repeated.results : []);
    expect(
      afterTryAgain.kind === "choices" ? afterTryAgain.choices : [],
    ).toEqual([]);
    expect(host.ordinaryChanges).toHaveLength(1);
  });

  it("rejects reusing a request id for other content", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    await expect(host.request(save("chat-b", requestId, 0))).rejects.toThrow(
      "requestId content changed",
    );
  });

  it("keeps the second device choice while saving the other chat", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    const secondDevicePlace = { kind: "agent", botChatId: "bot-2" } as const;
    const replacement = contract.requestSchema.parse({
      kind: "save",
      epicId: "epic-1",
      life: "life-1",
      requestId: "123e4567-e89b-42d3-a456-426614174008",
      place: secondDevicePlace,
      chats: [{ chatId: "chat-a", seen: 1, threadsTold: true }],
    });
    const secondDevice = await host.request(replacement);
    expect(secondDevice.kind === "choices" ? secondDevice.results : []).toEqual(
      [{ chatId: "chat-a", status: "saved" }],
    );
    const batch = contract.requestSchema.parse({
      kind: "save",
      epicId: "epic-1",
      life: "life-1",
      requestId: "123e4567-e89b-42d3-a456-426614174002",
      place: { kind: "agent", botChatId: "bot-3" },
      chats: [
        { chatId: "chat-a", seen: 1, threadsTold: false },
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
    expect(answer.kind === "choices" ? answer.choices : []).toEqual([
      {
        chatId: "chat-a",
        number: 2,
        status: "waiting",
        place: secondDevicePlace,
        threadsTold: true,
      },
      {
        chatId: "chat-b",
        number: 3,
        status: "waiting",
        place: { kind: "agent", botChatId: "bot-3" },
        threadsTold: true,
      },
    ]);
  });

  it("rejects zero and the pre-take-back number, then saves against the tombstone number", async () => {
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
    const zero = await host.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174005", 0),
    );
    const oldSeen = await host.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174004", old.number),
    );
    expect(zero.kind === "choices" ? zero.results : []).toEqual([
      {
        chatId: "chat-a",
        status: "refused",
        reason: "changed-since-asked",
        connections: [],
      },
    ]);
    expect(oldSeen.kind === "choices" ? oldSeen.results : []).toEqual([
      {
        chatId: "chat-a",
        status: "refused",
        reason: "changed-since-asked",
        connections: [],
      },
    ]);
    const rightSeen = await host.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174009", tombstone.number),
    );
    expect(rightSeen.kind === "choices" ? rightSeen.results : []).toEqual([
      { chatId: "chat-a", status: "saved" },
    ]);
    expect(rightSeen.kind === "choices" ? rightSeen.choices : []).toEqual([
      {
        chatId: "chat-a",
        number: tombstone.number + 1,
        status: "waiting",
        place,
        threadsTold: false,
      },
    ]);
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
    secondHost.endMigration();
    secondHost.finishChoice("chat-a", "changed");
    const changed = await secondHost.request({
      kind: "read",
      epicId: "epic-1",
    });
    const made = changed.kind === "choices" ? changed.choices[0] : undefined;
    if (made === undefined) throw new Error("expected made choice");
    const tooLate = await secondHost.request(
      takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174007", made.number),
    );
    expect(tooLate.kind === "choices" ? tooLate.results[0]?.status : null).toBe(
      "too-late",
    );

    const takingUpHost = new ChatChoicesHostDouble();
    await takingUpHost.request(save("chat-a", requestId, 0));
    const takingUpRead = await takingUpHost.request({
      kind: "read",
      epicId: "epic-1",
    });
    const takingUpEntry =
      takingUpRead.kind === "choices" ? takingUpRead.choices[0] : undefined;
    if (takingUpEntry === undefined) throw new Error("expected waiting choice");
    takingUpHost.endMigration();
    takingUpHost.takeUpChoice("chat-a");
    const duringTakeUp = await takingUpHost.request(
      takeBack(
        "chat-a",
        "123e4567-e89b-42d3-a456-426614174010",
        takingUpEntry.number,
      ),
    );
    expect(duringTakeUp.kind === "choices" ? duringTakeUp.results : []).toEqual(
      [{ chatId: "chat-a", status: "too-late" }],
    );
    const stillWaiting = await takingUpHost.request({
      kind: "read",
      epicId: "epic-1",
    });
    expect(
      stillWaiting.kind === "choices" ? stillWaiting.choices[0]?.status : null,
    ).toBe("waiting");
  });

  it("keeps a refusal's connection and its entry number", async () => {
    const host = new ChatChoicesHostDouble();
    const saved = await host.request(save("chat-a", requestId, 0));
    const number =
      saved.kind === "choices" ? saved.choices[0]?.number : undefined;
    if (number === undefined) throw new Error("expected saved choice");
    const connection = { provider: "slack", kind: "channel" as const };
    host.endMigration();
    host.refuseChoice("chat-a", "connected", [connection]);
    const refused = await host.request({ kind: "read", epicId: "epic-1" });
    expect(refused.kind === "choices" ? refused.number : null).toBe(2);
    expect(refused.kind === "choices" ? refused.choices : []).toEqual([
      {
        chatId: "chat-a",
        number,
        status: "refused",
        place,
        threadsTold: false,
        reason: "connected",
        connections: [connection],
      },
    ]);
  });

  it("checks a take back's seen number before its being-made state", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    await host.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174012", 1),
    );
    host.endMigration();
    host.takeUpChoice("chat-a");
    const stale = await host.request(
      takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174013", 1),
    );
    expect(stale.kind === "choices" ? stale.results : []).toEqual([
      {
        chatId: "chat-a",
        status: "refused",
        reason: "changed-since-asked",
        connections: [],
      },
    ]);
  });

  it("keeps the entry number when a choice is made and records undo only for changed", async () => {
    const alreadyHost = new ChatChoicesHostDouble();
    await alreadyHost.request(save("chat-a", requestId, 0));
    alreadyHost.endMigration();
    alreadyHost.finishChoice("chat-a", "already-there");
    const already = await alreadyHost.request({
      kind: "read",
      epicId: "epic-1",
    });
    expect(already.kind === "choices" ? already.number : null).toBe(2);
    expect(already.kind === "choices" ? already.choices : []).toEqual([
      {
        chatId: "chat-a",
        number: 1,
        status: "already-there",
        place,
        threadsTold: false,
      },
    ]);
    expect(already.kind === "choices" ? already.undo : []).toEqual([]);
    expect(alreadyHost.savedChoicesMade).toEqual([]);

    const changedHost = new ChatChoicesHostDouble();
    await changedHost.request(save("chat-a", requestId, 0));
    await changedHost.request(
      save("chat-b", "123e4567-e89b-42d3-a456-426614174011", 0),
    );
    changedHost.endMigration();
    changedHost.finishChoice("chat-a", "changed");
    changedHost.finishChoice("chat-b", "changed");
    const changed = await changedHost.request({
      kind: "read",
      epicId: "epic-1",
    });
    expect(changed.kind === "choices" ? changed.number : null).toBe(4);
    expect(
      changed.kind === "choices"
        ? changed.choices.map((choice) => choice.number)
        : [],
    ).toEqual([1, 2]);
    expect(changed.kind === "choices" ? changed.undo : []).toEqual([
      {
        chatId: "chat-b",
        undoId: "undo-chat-b-2",
        until: Number.MAX_SAFE_INTEGER,
      },
      {
        chatId: "chat-a",
        undoId: "undo-chat-a-1",
        until: Number.MAX_SAFE_INTEGER,
      },
    ]);
    expect(changedHost.savedChoicesMade).toEqual([
      { chatId: "chat-a", place },
      { chatId: "chat-b", place },
    ]);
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
