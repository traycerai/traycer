import { describe, expect, it } from "vitest";
import type {
  ChatChoiceResult,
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

type VisibleChoices = Pick<
  Extract<Answer, { kind: "choices" }>,
  "open" | "places" | "choices" | "undo"
>;

function shown(answer: Answer): VisibleChoices {
  if (answer.kind !== "choices") throw new Error("expected choices answer");
  return {
    open: answer.open,
    places: answer.places,
    choices: answer.choices,
    undo: answer.undo,
  };
}

function expectedOrderState(
  order: readonly string[],
  withTakeBack: boolean,
  handPlace: { kind: "agent"; botChatId: string },
): {
  readonly saveResult: ChatChoiceResult | null;
  readonly backResult: ChatChoiceResult | null;
  readonly place: typeof place | typeof handPlace | undefined;
  readonly made: boolean;
  readonly answer: Extract<Answer, { kind: "choices" }>;
} {
  let number = 0;
  let open = true;
  let entry: {
    number: number;
    status: "waiting" | "changed" | "taken-back";
    place: typeof place | null;
  } | null = null;
  let making = false;
  let made = false;
  let currentPlace: typeof place | typeof handPlace | undefined;
  let undo: Array<{ chatId: string; undoId: string; until: number }> = [];
  let saveResult: ChatChoiceResult | null = null;
  let backResult: ChatChoiceResult | null = null;
  for (const event of order) {
    if (event === "save") {
      if (open) {
        number += 1;
        entry = { number, status: "waiting", place };
        saveResult = { chatId: "chat-a", status: "saved", number };
      } else {
        saveResult = { chatId: "chat-a", status: "too-late" };
      }
    }
    if (event === "end" && open) {
      open = false;
      number += 1;
    }
    if (event === "take-up" && !open && entry?.status === "waiting")
      making = true;
    if (event === "choice" && !open && entry?.status === "waiting") {
      number += 1;
      entry = { ...entry, status: "changed" };
      made = true;
      currentPlace = place;
      undo = [
        {
          chatId: "chat-a",
          undoId: `undo-chat-a-${entry.number}`,
          until: Number.MAX_SAFE_INTEGER,
        },
      ];
      making = false;
    }
    if (event === "hand-move" && !open) {
      number += 1;
      currentPlace = handPlace;
      entry = null;
      making = false;
      undo = [];
    }
    if (event === "take-back") {
      const seen =
        typeof saveResult === "object" &&
        saveResult !== null &&
        "status" in saveResult &&
        saveResult.status === "saved" &&
        "number" in saveResult
          ? saveResult.number
          : 0;
      if ((entry?.number ?? 0) !== seen) {
        backResult = {
          chatId: "chat-a",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        };
      } else if (entry?.status === "waiting" && !making) {
        number += 1;
        entry = { number, status: "taken-back", place: null };
        backResult = { chatId: "chat-a", status: "taken-back", number };
      } else {
        backResult = { chatId: "chat-a", status: "too-late" };
      }
    }
  }
  const choices =
    entry === null
      ? []
      : [
          entry.status === "taken-back"
            ? {
                chatId: "chat-a",
                number: entry.number,
                status: "taken-back" as const,
                place: null,
                threadsTold: false as const,
              }
            : {
                chatId: "chat-a",
                number: entry.number,
                status: entry.status,
                place: entry.place ?? place,
                threadsTold: false,
              },
        ];
  const answer = contract.responseSchema.parse({
    kind: "choices",
    life: "life-1",
    number,
    open,
    places: ["bot", "agent", "thread"],
    results: [],
    choices,
    undo,
  });
  if (answer.kind !== "choices") throw new Error("expected choices answer");
  return {
    saveResult,
    backResult: withTakeBack ? backResult : null,
    place: currentPlace,
    made,
    answer,
  };
}

describe("chat choices client/host ordering", () => {
  it.each([
    { takeBack: false, handMove: false, omit: null },
    { takeBack: false, handMove: true, omit: null },
    { takeBack: true, handMove: false, omit: null },
    { takeBack: true, handMove: true, omit: "take-up" },
    { takeBack: true, handMove: true, omit: "choice" },
  ] as const)(
    "checks the reader and final state across $takeBack take-back / $handMove hand-move orders, omitting $omit",
    async ({ takeBack: withTakeBack, handMove: withHandMove, omit }) => {
      const events = [
        "save",
        "save-delivered",
        "read-asked",
        "read-delivered",
        "end",
        ...(omit === "take-up" ? [] : ["take-up"]),
        ...(omit === "choice" ? [] : ["choice"]),
        ...(withTakeBack ? ["take-back", "repeat", "take-back-delivered"] : []),
        ...(withHandMove ? ["hand-move"] : []),
      ];
      const before: Array<readonly [string, string]> = [
        ["save", "save-delivered"],
        ["read-asked", "read-delivered"],
      ];
      if (omit === "take-up") before.push(["end", "choice"]);
      else if (omit === "choice") before.push(["end", "take-up"]);
      else {
        before.push(["end", "take-up"]);
        before.push(["take-up", "choice"]);
      }
      if (withTakeBack) {
        before.push(["save-delivered", "take-back"]);
        before.push(["take-back", "repeat"]);
        before.push(["repeat", "take-back-delivered"]);
      }
      if (withHandMove) before.push(["end", "hand-move"]);
      const orders = interleavings(events, before);
      let madeOrders = 0;
      let takenBackOrders = 0;
      let tooLateOrders = 0;
      let refusedOrders = 0;
      let deliveredOutOfAskOrder = 0;
      for (const order of orders) {
        const host = new ChatChoicesHostDouble();
        const reader = new ChoiceReader();
        const saveRequest = save("chat-a", requestId, 0);
        const readRequest = { kind: "read" as const, epicId: "epic-1" };
        const backId = "123e4567-e89b-42d3-a456-426614174001";
        const handPlace = { kind: "agent" as const, botChatId: "hand-bot" };
        let saveAnswer: Answer | null = null;
        let readAnswer: Answer | null = null;
        let backRequest: ChatChoicesRequest | null = null;
        let backAnswer: Answer | null = null;
        let saveResult: ChatChoiceResult | null = null;
        let backResult: ChatChoiceResult | null = null;
        let latestDeliveredAsk = -1;
        const delivered: Array<{ askedAt: number; answer: Answer }> = [];

        const verifyShown = () => {
          const latest = delivered.reduce((winner, candidate) =>
            candidate.askedAt > winner.askedAt ? candidate : winner,
          );
          expect(
            reader.newest === null ? null : shown(reader.newest),
            order.join(" → "),
          ).toEqual(shown(latest.answer));
        };
        const deliver = (
          askedAt: number,
          request: ChatChoicesRequest,
          answer: Answer,
          id: string,
        ) => {
          if (askedAt < latestDeliveredAsk) deliveredOutOfAskOrder += 1;
          latestDeliveredAsk = Math.max(latestDeliveredAsk, askedAt);
          delivered.push({ askedAt, answer });
          if (request.kind === "read") reader.readAnswer(request, answer);
          else reader.pressAnswer(id, request, answer);
          verifyShown();
        };

        for (const event of order) {
          if (event === "save") {
            saveAnswer = await host.request(saveRequest);
            const answer = saveAnswer;
            if (answer.kind !== "choices")
              throw new Error("expected save answer");
            saveResult = answer.results[0];
          }
          if (event === "save-delivered") {
            const answer = saveAnswer;
            if (answer === null) throw new Error("save was not asked");
            deliver(order.indexOf("save"), saveRequest, answer, requestId);
          }
          if (event === "read-asked")
            readAnswer = await host.request(readRequest);
          if (event === "read-delivered") {
            const answer = readAnswer;
            if (answer === null) throw new Error("read was not asked");
            deliver(order.indexOf("read-asked"), readRequest, answer, "");
          }
          if (event === "take-back") {
            const saveNumber =
              saveResult?.status === "saved" ? saveResult.number : 0;
            backRequest = takeBack("chat-a", backId, saveNumber);
            await host.request(backRequest);
          }
          if (event === "repeat") {
            const request = backRequest;
            if (request === null) throw new Error("take back was not asked");
            backAnswer = await host.request(request);
          }
          if (event === "take-back-delivered") {
            const request = backRequest;
            if (request === null) throw new Error("take back was not asked");
            const answer = backAnswer;
            if (answer === null)
              throw new Error("take-back repeat was not asked");
            if (answer.kind !== "choices")
              throw new Error("expected take-back answer");
            backResult = answer.results[0];
            deliver(order.indexOf("repeat"), request, answer, backId);
          }
          if (event === "end") host.endMigration();
          if (event === "take-up") host.takeUpChoice("chat-a");
          if (event === "choice") host.finishChoice("chat-a", "changed");
          if (event === "hand-move") host.moveChatByHand("chat-a", handPlace);
        }

        const expected = expectedOrderState(order, withTakeBack, handPlace);
        expect(saveResult).toEqual(expected.saveResult);
        expect(backResult).toEqual(expected.backResult);
        expect(host.whereChatStands("chat-a")).toEqual(expected.place);
        const finalRead = await host.request(readRequest);
        expect(finalRead).toEqual(expected.answer);
        madeOrders += Number(expected.made);
        takenBackOrders += Number(expected.backResult?.status === "taken-back");
        tooLateOrders += Number(expected.backResult?.status === "too-late");
        refusedOrders += Number(expected.backResult?.status === "refused");
      }
      expect(orders.length).toBeGreaterThan(0);
      expect(madeOrders > 0).toBe(omit !== "choice");
      expect(takenBackOrders > 0).toBe(withTakeBack);
      expect(tooLateOrders > 0).toBe(withTakeBack);
      expect(refusedOrders > 0).toBe(withTakeBack && withHandMove);
      expect(deliveredOutOfAskOrder).toBeGreaterThan(0);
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

  it("keeps expiry from reviving an older displayed list while taking its result", async () => {
    const host = new ChatChoicesHostDouble();
    const reader = new ChoiceReader();
    const press = save("chat-a", requestId, 0);
    const olderPressAnswer = await host.request(press);
    host.endMigration();
    const shownAnswer = await host.request({ kind: "read", epicId: "epic-1" });
    reader.readAnswer({ kind: "read", epicId: "epic-1" }, shownAnswer);
    expect(reader.newest?.number).toBeGreaterThanOrEqual(2);
    host.dropChoices();
    const expired = await host.request(press);
    reader.pressAnswer(requestId, press, expired);
    expect(reader.newest).toBeNull();
    reader.pressAnswer(requestId, press, olderPressAnswer);
    expect(reader.newest).toBeNull();
    expect(reader.outcomes.get(requestId)).toEqual(["expired", "saved"]);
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
    const closedAgain = await host.request({ kind: "read", epicId: "epic-1" });
    expect(closedAgain.kind === "choices" ? closedAgain.number : null).toBe(2);
    host.endMigration();
    expect(await host.request({ kind: "read", epicId: "epic-1" })).toEqual(
      closedAgain,
    );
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

  it.each(["already-there", "refused", "taken-back", "no-entry"] as const)(
    "returns too-late for a take-back with a %s entry",
    async (state) => {
      const host = new ChatChoicesHostDouble();
      let seen = 0;
      if (state !== "no-entry") {
        const saved = await host.request(save("chat-a", requestId, 0));
        const result = saved.kind === "choices" ? saved.results[0] : null;
        if (result?.status !== "saved")
          throw new Error("expected saved choice");
        seen = result.number;
      }
      host.endMigration();
      if (state === "already-there")
        host.finishChoice("chat-a", "already-there");
      if (state === "refused") host.refuseChoice("chat-a", "connected", []);
      if (state === "taken-back") {
        await host.request(
          takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174060", seen),
        );
        const read = await host.request({ kind: "read", epicId: "epic-1" });
        const tombstone = read.kind === "choices" ? read.choices[0] : undefined;
        if (tombstone?.status !== "taken-back")
          throw new Error("expected taken-back entry");
        seen = tombstone.number;
      }
      const answer = await host.request(
        takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174061", seen),
      );
      expect(answer.kind === "choices" ? answer.results : []).toEqual([
        { chatId: "chat-a", status: "too-late" },
      ]);
    },
  );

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

  it.each([
    ["unequal thread parent", "parent-mismatch"],
    ["destination in same request", "own-destination"],
    ["standing agent destination", "agent-destination"],
    ["standing thread destination", "thread-destination"],
  ])("refuses an invalid destination: %s", async (_name, scenario) => {
    const host = new ChatChoicesHostDouble();
    const thread = (botChatId: string, parentChatId: string) => ({
      kind: "thread" as const,
      botChatId,
      parentChatId,
    });
    let standingResult: ChatChoiceResult | null = null;
    if (scenario === "agent-destination" || scenario === "thread-destination") {
      const standing = await host.request(
        save("destination", "123e4567-e89b-42d3-a456-426614174030", 0),
      );
      standingResult =
        standing.kind === "choices" ? (standing.results[0] ?? null) : null;
      const destinationPlace =
        scenario === "agent-destination"
          ? { kind: "agent" as const, botChatId: "worker" }
          : thread("worker", "worker");
      await host.request(
        contract.requestSchema.parse({
          kind: "save",
          epicId: "epic-1",
          life: "life-1",
          requestId: "123e4567-e89b-42d3-a456-426614174031",
          place: destinationPlace,
          chats: [{ chatId: "destination", seen: 1, threadsTold: false }],
        }),
      );
    }
    expect(standingResult).toEqual(
      scenario === "agent-destination" || scenario === "thread-destination"
        ? { chatId: "destination", status: "saved", number: 1 }
        : null,
    );
    const chats =
      scenario === "own-destination"
        ? [
            { chatId: "chat-a", seen: 0, threadsTold: false },
            { chatId: "destination", seen: 0, threadsTold: false },
          ]
        : [{ chatId: "chat-a", seen: 0, threadsTold: false }];
    const place =
      scenario === "parent-mismatch"
        ? thread("destination", "different-parent")
        : thread("destination", "destination");
    const answer = await host.request(
      contract.requestSchema.parse({
        kind: "save",
        epicId: "epic-1",
        life: "life-1",
        requestId: "123e4567-e89b-42d3-a456-426614174032",
        place,
        chats,
      }),
    );
    const expectedIds =
      scenario === "own-destination" ? ["chat-a", "destination"] : ["chat-a"];
    expect(answer.kind === "choices" ? answer.results : []).toEqual(
      expectedIds.map((chatId) => ({
        chatId,
        status: "refused",
        reason: "not-a-bot",
        connections: [],
      })),
    );
  });

  it("allows a destination with a standing bot choice", async () => {
    const host = new ChatChoicesHostDouble();
    const bot = await host.request(
      contract.requestSchema.parse({
        kind: "save",
        epicId: "epic-1",
        life: "life-1",
        requestId: "123e4567-e89b-42d3-a456-426614174033",
        place: { kind: "bot" },
        chats: [{ chatId: "destination", seen: 0, threadsTold: false }],
      }),
    );
    expect(bot.kind === "choices" ? bot.results[0] : null).toEqual({
      chatId: "destination",
      status: "saved",
      number: 1,
    });
    const answer = await host.request(
      contract.requestSchema.parse({
        kind: "save",
        epicId: "epic-1",
        life: "life-1",
        requestId: "123e4567-e89b-42d3-a456-426614174034",
        place: { kind: "agent", botChatId: "destination" },
        chats: [{ chatId: "chat-a", seen: 0, threadsTold: false }],
      }),
    );
    expect(answer.kind === "choices" ? answer.results : []).toEqual([
      { chatId: "chat-a", status: "saved", number: 2 },
    ]);
  });

  it.each([
    ["A before B", ["chat-a", "chat-b"]],
    ["B before A", ["chat-b", "chat-a"]],
  ])(
    "rechecks destinations after stale rows are removed: %s",
    async (_name, chats) => {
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
    },
  );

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

  it.each([false, true])(
    "keeps a pre-take-back mark safe across hand moves (hand move: %s)",
    async (withHandMove) => {
      const handMove = "hand-move";
      const events = [
        "save",
        "end",
        "preview",
        "take-back",
        "repeat",
        "change",
        ...(withHandMove ? [handMove] : []),
      ];
      const before: Array<readonly [string, string]> = [
        ["save", "end"],
        ["end", "preview"],
        ["preview", "take-back"],
        ["take-back", "repeat"],
        ["repeat", "change"],
      ];
      if (withHandMove) before.push(["end", handMove]);
      const orders = interleavings(events, before);
      for (const order of orders) {
        const host = new ChatChoicesHostDouble();
        const press = save("chat-a", requestId, 0);
        let mark: string | null = null;
        let repeated: Answer | null = null;
        let ordinaryResult: "changed" | "changed-since-asked" | null = null;
        for (const event of order) {
          if (event === "save") await host.request(press);
          if (event === "end") host.endMigration();
          if (event === "preview") mark = host.mark("chat-a");
          if (event === "take-back")
            await host.request(
              takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174020", 1),
            );
          if (event === "repeat")
            repeated = await host.request(
              takeBack("chat-a", "123e4567-e89b-42d3-a456-426614174020", 1),
            );
          if (event === handMove)
            host.moveChatByHand("chat-a", {
              kind: "agent",
              botChatId: "hand-bot",
            });
          if (event === "change") {
            const answer = repeated;
            if (answer === null)
              throw new Error("take-back repeat was not delivered");
            const result = answer.kind === "choices" ? answer.results[0] : null;
            if (result?.status === "taken-back") {
              const askedMark = mark;
              if (askedMark === null)
                throw new Error("preview mark was not kept");
              ordinaryResult = host.receiveOrdinaryChange(
                "chat-a",
                { kind: "agent", botChatId: "change-bot" },
                askedMark,
              );
            }
          }
        }
        const back = repeated?.kind === "choices" ? repeated.results[0] : null;
        expect(back).toEqual(
          order.indexOf(handMove) >= 0 &&
            order.indexOf(handMove) < order.indexOf("take-back")
            ? {
                chatId: "chat-a",
                status: "refused",
                reason: "changed-since-asked",
                connections: [],
              }
            : { chatId: "chat-a", status: "taken-back", number: 3 },
        );
        const handMoveAt = order.indexOf(handMove);
        const previewAt = order.indexOf("preview");
        const changeAt = order.indexOf("change");
        const handBeforePreview = handMoveAt >= 0 && handMoveAt < previewAt;
        const handAfterChange = handMoveAt > changeAt;
        const handMoveKeepsPlace =
          withHandMove &&
          (back?.status !== "taken-back" || handMoveAt > previewAt);
        const expectedPlace = handMoveKeepsPlace
          ? { kind: "agent" as const, botChatId: "hand-bot" }
          : { kind: "agent" as const, botChatId: "change-bot" };
        expect(host.whereChatStands("chat-a")).toEqual(expectedPlace);
        const changeApplies =
          back?.status === "taken-back" &&
          (!withHandMove || handBeforePreview || handAfterChange);
        expect(host.ordinaryChanges).toHaveLength(Number(changeApplies));
        expect(ordinaryResult).toBe(
          changeApplies
            ? "changed"
            : back?.status === "taken-back"
              ? "changed-since-asked"
              : null,
        );
        expect(host.savedChoicesMade).toEqual([]);
      }
      expect(orders.length).toBeGreaterThan(0);
    },
  );

  it("shows the harm from taking an ordinary-change mark after the repeat", async () => {
    const host = new ChatChoicesHostDouble();
    await host.request(save("chat-a", requestId, 0));
    host.endMigration();
    const request = takeBack(
      "chat-a",
      "123e4567-e89b-42d3-a456-426614174021",
      1,
    );
    await host.request(request);
    const repeated = await host.request(request);
    host.moveChatByHand("chat-a", { kind: "agent", botChatId: "hand-bot" });
    if (
      repeated.kind !== "choices" ||
      repeated.results[0]?.status !== "taken-back"
    )
      throw new Error("expected repeated take-back");
    const lateMark = host.mark("chat-a");
    expect(
      host.receiveOrdinaryChange(
        "chat-a",
        { kind: "agent", botChatId: "change-bot" },
        lateMark,
      ),
    ).toBe("changed");
    expect(host.whereChatStands("chat-a")).toEqual({
      kind: "agent",
      botChatId: "change-bot",
    });
  });

  it("rejects reusing a request id for other content", async () => {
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
