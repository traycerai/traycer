import { describe, expect, it } from "vitest";
import type {
  ChatChoicesRequest,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import { chatChoicesAnswerFor } from "@traycer/protocol/host/epic/chat-choices";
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

  pressAnswer(id: string, request: ChatChoicesRequest, answer: unknown): void {
    const parsed = chatChoicesAnswerFor(request, answer);
    if (parsed === null) return;
    if (parsed.kind === "choices") {
      for (const result of parsed.results) {
        this.outcomes.set(id, [
          ...(this.outcomes.get(id) ?? []),
          result.status,
        ]);
      }
    }
    this.readAnswer(request, parsed);
  }

  readAnswer(request: ChatChoicesRequest, answer: unknown): void {
    const parsed = chatChoicesAnswerFor(request, answer);
    if (parsed === null) return;
    if (parsed.kind === "none") {
      this.newest = null;
      return;
    }
    const choiceAnswer = parsed;
    if (choiceAnswer.results.some((result) => result.status === "expired")) {
      this.staleLives.add(choiceAnswer.life);
      if (this.newest?.life === choiceAnswer.life) this.newest = null;
      return;
    }
    if (this.staleLives.has(choiceAnswer.life)) return;
    if (this.newest === null) {
      this.newest = choiceAnswer;
      return;
    }
    if (choiceAnswer.life !== this.newest.life) {
      this.staleLives.add(this.newest.life);
      this.newest = choiceAnswer;
      return;
    }
    if (choiceAnswer.number >= this.newest.number) this.newest = choiceAnswer;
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
        "read-asked",
        "read-delivered",
        ...(withTakeBack ? ["takeBack"] : []),
        "end",
        "take-up",
        "choice",
        ...(withHandMove ? ["hand-move"] : []),
      ];
      const before: Array<readonly [string, string]> = [
        ["save", "late-answer"],
        ["save", "end"],
        ["save", "take-up"],
        ["save", "choice"],
        ["end", "read-asked"],
        ["read-asked", "read-delivered"],
        ["read-delivered", "late-answer"],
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
        let readAnswer: Answer | null = null;
        let takeBackFirst: Answer | null = null;
        let takeBackRepeat: Answer | null = null;
        let takeBackId = "";
        let takeBackFacts = {
          wasMade: false,
          wasTakenUp: false,
          entryGone: false,
        };
        const handPlace = { kind: "agent" as const, botChatId: "hand-bot" };
        for (const event of order) {
          if (event === "save") lateAnswer = await host.request(firstRequest);
          if (event === "late-answer" && lateAnswer !== null)
            reader.pressAnswer(requestId, firstRequest, lateAnswer);
          if (event === "read-asked")
            readAnswer = await host.request({ kind: "read", epicId: "epic-1" });
          if (event === "read-delivered" && readAnswer !== null)
            reader.readAnswer({ kind: "read", epicId: "epic-1" }, readAnswer);
          if (event === "takeBack") {
            const firstResult =
              lateAnswer?.kind === "choices"
                ? lateAnswer.results[0]
                : undefined;
            const savedNumber =
              firstResult?.status === "saved" ? firstResult.number : undefined;
            takeBackFacts = {
              wasMade:
                order.indexOf("save") < order.indexOf("choice") &&
                order.indexOf("choice") < order.indexOf("takeBack"),
              wasTakenUp:
                order.indexOf("save") < order.indexOf("take-up") &&
                order.indexOf("take-up") < order.indexOf("takeBack"),
              entryGone:
                order.indexOf("save") < order.indexOf("hand-move") &&
                order.indexOf("hand-move") < order.indexOf("takeBack"),
            };
            takeBackId = "123e4567-e89b-42d3-a456-426614174001";
            const backRequest = takeBack(
              "chat-a",
              takeBackId,
              savedNumber ?? 0,
            );
            takeBackFirst = await host.request(backRequest);
            takeBackRepeat = await host.request(backRequest);
            reader.pressAnswer(takeBackId, backRequest, takeBackRepeat);
          }
          if (event === "end") host.endMigration();
          if (event === "take-up") host.takeUpChoice("chat-a");
          if (event === "choice") host.finishChoice("chat-a", "changed");
          if (event === "hand-move") host.moveChatByHand("chat-a", handPlace);
        }
        const choiceMade =
          order.indexOf("end") < order.indexOf("choice") &&
          (takeBackId === "" ||
            order.indexOf("take-up") < order.indexOf("takeBack")) &&
          (!withHandMove ||
            order.indexOf("choice") < order.indexOf("hand-move"));
        const expectedPlace = withHandMove
          ? handPlace
          : choiceMade
            ? place
            : undefined;
        expect(host.whereChatStands("chat-a")).toEqual(expectedPlace);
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
        expect(savedPresses.length).toBeLessThanOrEqual(1);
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
    reader.readAnswer(
      { kind: "read", epicId: "epic-1" },
      await host.request({ kind: "read", epicId: "epic-1" }),
    );
    const press = save("chat-a", requestId, 0);
    const saveAnswer = await host.request(press);
    host.endMigration();
    host.moveChatByHand("chat-a", place);
    const newer = await host.request({ kind: "read", epicId: "epic-1" });
    reader.readAnswer({ kind: "read", epicId: "epic-1" }, newer);
    reader.pressAnswer(requestId, press, saveAnswer);
    expect(reader.newest?.number).toBe(3);
    expect(reader.newest).toEqual(newer);
    expect(reader.outcomes.get(requestId)).toEqual(["saved"]);
    expect(saveAnswer.kind === "choices" ? saveAnswer.results : []).toEqual([
      { chatId: "chat-a", status: "saved", number: 1 },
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
    host.receiveOrdinaryChange("chat-a", retryPlace, host.mark("chat-a"));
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
      [{ chatId: "chat-a", status: "saved", number: 2 }],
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
      { chatId: "chat-b", status: "saved", number: 3 },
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
      { chatId: "chat-a", status: "saved", number: 3 },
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
    expect(refused.kind === "choices" ? refused.number : null).toBe(3);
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
    expect(already.kind === "choices" ? already.number : null).toBe(3);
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
    expect(changed.kind === "choices" ? changed.number : null).toBe(5);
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
    reader.readAnswer(
      { kind: "read", epicId: "epic-1" },
      await host.request({ kind: "read", epicId: "epic-1" }),
    );
    const press = save("chat-a", requestId, 0);
    const oldAnswer = await host.request(press);
    host.makeTaskAgain();
    const repeated = await host.request(press);
    reader.readAnswer(press, repeated);
    reader.readAnswer(press, oldAnswer);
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

  it("hides a list on none and shows the next valid answer", async () => {
    const reader = new ChoiceReader();
    const host = new ChatChoicesHostDouble();
    const read = { kind: "read" as const, epicId: "epic-1" };
    const visible = await host.request(read);
    reader.readAnswer(read, visible);
    expect(reader.newest).not.toBeNull();
    host.takeAccessAway();
    const none = await host.request(read);
    reader.readAnswer(read, none);
    expect(reader.newest).toBeNull();
    host.giveAccessBack();
    const restored = await host.request(read);
    reader.readAnswer(read, restored);
    expect(reader.newest).toEqual(restored);
  });

  it("preserves a press number across a lost save and exposes an away-and-back renewal", async () => {
    const firstHost = new ChatChoicesHostDouble();
    const firstPress = save("chat-a", requestId, 0);
    const lostFirst = await firstHost.request(firstPress);
    const firstRepeat = await firstHost.request(firstPress);
    const firstResult =
      lostFirst.kind === "choices" ? lostFirst.results[0] : undefined;
    const firstNumber =
      firstResult?.status === "saved" ? firstResult.number : undefined;
    expect(firstRepeat.kind === "choices" ? firstRepeat.results : []).toEqual([
      { chatId: "chat-a", status: "saved", number: firstNumber },
    ]);
    const firstUndo = await firstHost.request(
      takeBack(
        "chat-a",
        "123e4567-e89b-42d3-a456-426614174040",
        firstNumber ?? 0,
      ),
    );
    expect(firstUndo.kind === "choices" ? firstUndo.results : []).toEqual([
      { chatId: "chat-a", status: "taken-back", number: 2 },
    ]);

    const secondHost = new ChatChoicesHostDouble();
    const lost = save("chat-a", requestId, 0);
    await secondHost.request(lost);
    await secondHost.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174041", 1),
    );
    await secondHost.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174042", 2),
    );
    const repeated = await secondHost.request(lost);
    expect(repeated.kind === "choices" ? repeated.results : []).toEqual([
      { chatId: "chat-a", status: "saved", number: 1 },
    ]);
    expect(
      repeated.kind === "choices" ? repeated.choices[0]?.number : null,
    ).toBe(3);
    const staleUndo = await secondHost.request(
      takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174043", 1),
    );
    expect(staleUndo.kind === "choices" ? staleUndo.results : []).toEqual([
      {
        chatId: "chat-a",
        status: "refused",
        reason: "changed-since-asked",
        connections: [],
      },
    ]);
  });

  it("rechecks destinations after stale rows are removed, in both request orders", async () => {
    for (const chats of [
      ["chat-a", "chat-b"],
      ["chat-b", "chat-a"],
    ]) {
      const host = new ChatChoicesHostDouble();
      const underB = {
        kind: "thread",
        botChatId: "chat-b",
        parentChatId: "chat-b",
      };
      await host.request(
        contract.requestSchema.parse({
          kind: "save",
          epicId: "epic-1",
          life: "life-1",
          requestId,
          place: underB,
          chats: [{ chatId: "chat-a", seen: 0, threadsTold: true }],
        }),
      );
      await host.request(
        contract.requestSchema.parse({
          kind: "save",
          epicId: "epic-1",
          life: "life-1",
          requestId: "123e4567-e89b-42d3-a456-426614174044",
          place: underB,
          chats: [{ chatId: "chat-a", seen: 1, threadsTold: true }],
        }),
      );
      const makeBatch = (seen: number, id: string) =>
        contract.requestSchema.parse({
          kind: "save",
          epicId: "epic-1",
          life: "life-1",
          requestId: id,
          place: {
            kind: "thread",
            botChatId: "chat-c",
            parentChatId: "chat-c",
          },
          chats: chats.map((chatId) => ({
            chatId,
            seen: chatId === "chat-a" ? seen : 0,
            threadsTold: true,
          })),
        });
      const stale = await host.request(
        makeBatch(1, "123e4567-e89b-42d3-a456-426614174045"),
      );
      expect(stale.kind === "choices" ? stale.results : []).toEqual(
        chats.map((chatId) =>
          chatId === "chat-a"
            ? {
                chatId,
                status: "refused",
                reason: "changed-since-asked",
                connections: [],
              }
            : {
                chatId,
                status: "refused",
                reason: "under-a-choice",
                connections: [],
              },
        ),
      );
      const fresh = await host.request(
        makeBatch(2, "123e4567-e89b-42d3-a456-426614174046"),
      );
      expect(fresh.kind === "choices" ? fresh.results : []).toEqual(
        chats.map((chatId, index) => ({
          chatId,
          status: "saved",
          number: 3 + index,
        })),
      );
    }
  });

  it("keeps exactly the newest 100 taken-back numbers and refuses the forgotten one", async () => {
    const host = new ChatChoicesHostDouble();
    let firstNumber = 0;
    for (let index = 0; index < 101; index += 1) {
      const saved = await host.request(
        save(
          `chat-${index}`,
          `123e4567-e89b-42d3-a456-${String(index).padStart(12, "0")}`,
          0,
        ),
      );
      const result = saved.kind === "choices" ? saved.results[0] : undefined;
      if (result?.status !== "saved")
        throw new Error("expected saved choice before take back");
      if (index === 0) firstNumber = result.number;
      await host.request(
        takeBack(
          `chat-${index}`,
          `223e4567-e89b-42d3-a456-${String(index).padStart(12, "0")}`,
          result.number,
        ),
      );
    }
    const snapshot = await host.request({ kind: "read", epicId: "epic-1" });
    expect(
      snapshot.kind === "choices"
        ? snapshot.choices.filter((choice) => choice.status === "taken-back")
        : [],
    ).toHaveLength(100);
    const oldNumber = await host.request(
      save("chat-0", "323e4567-e89b-42d3-a456-000000000001", firstNumber),
    );
    const zero = await host.request(
      save("chat-0", "323e4567-e89b-42d3-a456-000000000002", 0),
    );
    expect(
      oldNumber.kind === "choices" ? oldNumber.results[0]?.status : null,
    ).toBe("refused");
    expect(zero.kind === "choices" ? zero.results[0] : null).toEqual({
      chatId: "chat-0",
      status: "saved",
      number: 203,
    });
  });

  it("refuses the 101st standing choice without counting replacements twice", async () => {
    const host = new ChatChoicesHostDouble();
    for (let index = 0; index < 100; index += 1) {
      const answer = await host.request(
        save(
          `standing-${index}`,
          `423e4567-e89b-42d3-a456-${String(index).padStart(12, "0")}`,
          0,
        ),
      );
      expect(answer.kind === "choices" ? answer.results[0]?.status : null).toBe(
        "saved",
      );
    }
    const tooMany = await host.request(
      save("standing-100", "523e4567-e89b-42d3-a456-000000000100", 0),
    );
    const refused = tooMany.kind === "choices" ? tooMany.results[0] : undefined;
    expect(refused?.status === "refused" ? refused.reason : null).toBe(
      "too-many",
    );
    const replacement = await host.request(
      save("standing-0", "623e4567-e89b-42d3-a456-000000000100", 1),
    );
    expect(
      replacement.kind === "choices" ? replacement.results[0]?.status : null,
    ).toBe("saved");
    const final = await host.request({ kind: "read", epicId: "epic-1" });
    expect(
      final.kind === "choices"
        ? final.choices.filter((choice) => choice.status !== "taken-back")
        : [],
    ).toHaveLength(100);
  });

  it("spends the last standing slot on a later valid row after an earlier stale row", async () => {
    const host = new ChatChoicesHostDouble();
    for (let index = 0; index < 99; index += 1) {
      await host.request(
        save(
          `capacity-${index}`,
          `723e4567-e89b-42d3-a456-${String(index).padStart(12, "0")}`,
          0,
        ),
      );
    }
    await host.request(
      save("capacity-0", "823e4567-e89b-42d3-a456-000000000000", 1),
    );
    const batch = await host.request(
      contract.requestSchema.parse({
        kind: "save",
        epicId: "epic-1",
        life: "life-1",
        requestId: "923e4567-e89b-42d3-a456-000000000000",
        place,
        chats: [
          { chatId: "capacity-0", seen: 1, threadsTold: false },
          { chatId: "capacity-new", seen: 0, threadsTold: false },
        ],
      }),
    );
    expect(batch.kind === "choices" ? batch.results : []).toEqual([
      {
        chatId: "capacity-0",
        status: "refused",
        reason: "changed-since-asked",
        connections: [],
      },
      { chatId: "capacity-new", status: "saved", number: 101 },
    ]);
  });

  it("rejects an ordinary change marked after the take-back if a hand move landed first", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    host.endMigration();
    const waiting = await host.request({ kind: "read", epicId: "epic-1" });
    const entry = waiting.kind === "choices" ? waiting.choices[0] : undefined;
    if (entry === undefined) throw new Error("expected waiting choice");
    const back = takeBack(
      "chat-a",
      "123e4567-e89b-42d3-a456-426614174050",
      entry.number,
    );
    const answer = await host.request(back);
    const afterTakeBackMark = host.mark("chat-a");
    const destination = { kind: "agent" as const, botChatId: "hand-d" };
    host.moveChatByHand("chat-a", destination);
    expect(host.receiveOrdinaryChange("chat-a", place, afterTakeBackMark)).toBe(
      "changed-since-asked",
    );
    expect(host.whereChatStands("chat-a")).toEqual(destination);
    expect(host.ordinaryChanges).toEqual([]);
    expect(answer.kind === "choices" ? answer.results[0]?.status : null).toBe(
      "taken-back",
    );
  });

  it("shows that a mark obtained after take-back permits the later change to win", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    host.endMigration();
    const read = await host.request({ kind: "read", epicId: "epic-1" });
    const entry = read.kind === "choices" ? read.choices[0] : undefined;
    if (entry === undefined) throw new Error("expected waiting choice");
    await host.request(
      takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174051", entry.number),
    );
    const destination = { kind: "agent" as const, botChatId: "hand-d" };
    host.moveChatByHand("chat-a", destination);
    expect(
      host.receiveOrdinaryChange("chat-a", place, host.mark("chat-a")),
    ).toBe("changed");
    expect(host.whereChatStands("chat-a")).toEqual(place);
  });

  it.each(["already-there", "refused", "taken-back", "no-entry"] as const)(
    "returns too-late when the waiting choice ended as %s",
    async (ending) => {
      const host = new ChatChoicesHostDouble();
      await host.request(save("chat-a", requestId, 0));
      let seen = 1;
      if (ending === "already-there") {
        host.endMigration();
        host.finishChoice("chat-a", "already-there");
      } else if (ending === "refused") {
        host.endMigration();
        host.refuseChoice("chat-a", "connected", []);
      } else if (ending === "taken-back") {
        const first = await host.request(
          takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174060", seen),
        );
        const tombstone =
          first.kind === "choices"
            ? first.choices.find((choice) => choice.chatId === "chat-a")
            : undefined;
        if (tombstone?.status !== "taken-back")
          throw new Error("expected taken-back entry");
        seen = tombstone.number;
      } else {
        host.endMigration();
        host.moveChatByHand("chat-a", place);
        seen = 0;
      }
      const answer = await host.request(
        takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174061", seen),
      );
      expect(answer.kind === "choices" ? answer.results[0]?.status : null).toBe(
        "too-late",
      );
    },
  );

  it("orders access, life, expiry, replay, close, and seen refusals", async () => {
    const inaccessible = new ChatChoicesHostDouble();
    inaccessible.takeAccessAway();
    const noAccess = await inaccessible.request({
      ...save("chat-a", requestId, 0),
      life: "other-life",
    });
    expect(noAccess.kind).toBe("none");

    const oldLife = new ChatChoicesHostDouble();
    oldLife.dropChoices();
    const wrongLife = await oldLife.request({
      ...save("chat-a", requestId, 0),
      life: "other-life",
    });
    const wrongLifeResult =
      wrongLife.kind === "choices" ? wrongLife.results[0] : undefined;
    expect(
      wrongLifeResult?.status === "refused" ? wrongLifeResult.reason : null,
    ).toBe("not-allowed");

    const expired = new ChatChoicesHostDouble();
    const known = save("chat-a", requestId, 0);
    await expired.request(known);
    expired.dropChoices();
    const expiredKnown = await expired.request(known);
    expect(
      expiredKnown.kind === "choices" ? expiredKnown.results[0]?.status : null,
    ).toBe("expired");

    const replay = new ChatChoicesHostDouble();
    const accepted = await replay.request(known);
    replay.endMigration();
    const closedReplay = await replay.request(known);
    const acceptedResult =
      accepted.kind === "choices" ? accepted.results[0] : undefined;
    expect(
      closedReplay.kind === "choices" ? closedReplay.results[0] : undefined,
    ).toEqual(acceptedResult);

    const closed = new ChatChoicesHostDouble();
    await closed.request(known);
    closed.endMigration();
    const staleSave = await closed.request(
      save("chat-a", "123e4567-e89b-42d3-a456-426614174052", 0),
    );
    expect(
      staleSave.kind === "choices" ? staleSave.results[0]?.status : null,
    ).toBe("too-late");

    const staleBack = new ChatChoicesHostDouble();
    await staleBack.request(known);
    staleBack.endMigration();
    staleBack.takeUpChoice("chat-a");
    const changedSince = await staleBack.request(
      takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174053", 0),
    );
    const changedSinceResult =
      changedSince.kind === "choices" ? changedSince.results[0] : undefined;
    expect(
      changedSinceResult?.status === "refused"
        ? changedSinceResult.reason
        : null,
    ).toBe("changed-since-asked");
  });
});
