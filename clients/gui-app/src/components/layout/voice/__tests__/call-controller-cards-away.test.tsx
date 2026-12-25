import {
  CALL,
  advance,
  appendedTexts,
  cardActions,
  dialLive,
  disconnect,
  endCall,
  hearVoiceWithLevelDetection,
  openChat,
  phase,
  say,
  sentTexts,
  settle,
  setUpCall,
  tearDownCall,
  untilQuiet,
  voiceSays,
  world,
} from "./call-controller-harness";
import {
  answer,
  bot,
  fieldCard,
  hear,
  holdRequests,
  openHolding,
  picked,
  question,
  questionReading,
  quiet,
  raise,
  routes,
  soon,
} from "./call-controller-cards-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  VoiceAnswerFetchResult,
  VoiceAnswerOutcome,
} from "@traycer-clients/shared/host-client/voice-sessions";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CALL_AWAY_LIMIT_MS,
  CALL_HOLD_LINE,
  callUnreachableLine,
} from "@/lib/voice/call";
import { NOT_SENT_LINE } from "@/lib/voice/spoken-card";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];
const OTHER = { outcome: "other" } as const;
const OPTION_TWO = picked(["2"], null, true);

/** The next words' route answers only when the test says so. */
function holdRoute(): (outcome: VoiceAnswerOutcome) => Promise<void> {
  let decide: (result: VoiceAnswerFetchResult) => void = () => undefined;
  world().answer.mockReturnValueOnce(
    new Promise((resolve) => {
      decide = resolve;
    }),
  );
  return async (outcome) => {
    decide({ kind: "ok", answer: outcome });
    await settle();
  };
}

async function comeBack(requests: ReadonlyArray<ChatRequest>): Promise<void> {
  openHolding(requests);
  await quiet();
}

describe.each([
  { view: "full", focused: false },
  { view: "Focused", focused: true },
])("words said while a chat on its $view list is away", ({ focused }) => {
  /** A question read to its end on a chat that opens again only with its cards. */
  async function questionRead(): Promise<void> {
    bot().autoOpen = false;
    bot().focused = focused;
    await dialLive(CALL);
    hearVoiceWithLevelDetection();
    openHolding([question("r1")]);
    await hear();
  }

  it("are routed once it is back with the question, and the answer is sent once", async () => {
    await questionRead();
    disconnect(bot());
    routes(OPTION_TWO);

    await say("option two");
    expect(world().answer).not.toHaveBeenCalled();
    await comeBack([question("r1")]);

    expect(world().answer).toHaveBeenCalledTimes(1);
    expect(cardActions(bot())).toHaveLength(1);
    expect(appendedTexts()).not.toContain(NOT_SENT_LINE);
  });

  it.each([
    { then: "gone", requests: [] },
    { then: "changed", requests: [fieldCard("Where", ["Here", "There"])] },
  ])(
    "go to the bot, unrouted, when the question is $then on its return",
    async ({ requests }) => {
      await questionRead();
      disconnect(bot());

      await say("option two");
      await comeBack(requests);

      expect(sentTexts(bot())).toEqual(["option two"]);
      expect(world().answer).not.toHaveBeenCalled();
      expect(cardActions(bot())).toEqual(SENT_NOTHING);
    },
  );

  it("are routed again, once, when the chat dropped while the route thought", async () => {
    await questionRead();
    const decide = holdRoute();
    await say("option two");

    disconnect(bot());
    await decide(OPTION_TWO);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    routes(OPTION_TWO);
    await comeBack([question("r1")]);

    expect(world().answer).toHaveBeenCalledTimes(2);
    expect(cardActions(bot())).toHaveLength(1);
  });

  it.each([
    { when: "said while it was away", route: false },
    { when: "routed when it dropped", route: true },
  ])(
    "end the call after its limit and go as last words, once, when $when",
    async ({ route }) => {
      await questionRead();
      const decide = route ? holdRoute() : null;
      if (decide === null) disconnect(bot());
      await say("option two");
      if (decide !== null) {
        disconnect(bot());
        await decide(OPTION_TWO);
      }

      await advance(CALL_AWAY_LIMIT_MS - 1);
      expect(phase()).toBe("live");
      await advance(1);
      await untilQuiet();
      voiceSays(callUnreachableLine("CI bot"));
      await untilQuiet();
      expect(phase()).toBe("idle");
      openChat(bot());
      await settle();

      expect(sentTexts(bot())).toEqual(["option two"]);
    },
  );

  it("are taken in the order they were said", async () => {
    await questionRead();
    disconnect(bot());
    routes(OTHER);
    routes(OTHER);

    await say("first thing");
    await say("second thing");
    await comeBack([question("r1")]);

    expect(sentTexts(bot())).toEqual(["first thing", "second thing"]);
  });
});

describe("a card settled on screen while the route thinks", () => {
  /** A read question, and words for it that the route has. */
  async function routing(): Promise<
    (outcome: VoiceAnswerOutcome) => Promise<void>
  > {
    await raise([question("r1")]);
    await hear();
    const decide = holdRoute();
    await say("option two");
    return decide;
  }

  it("takes no hold line for it, and sends nothing when the answer comes late", async () => {
    const decide = await routing();
    await advance(2_000);

    holdRequests([]);
    await soon();
    await decide(OPTION_TWO);

    expect(appendedTexts()).not.toContain(CALL_HOLD_LINE);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(sentTexts(bot())).toEqual(SENT_NOTHING);
  });

  it("takes the words that waited behind the ones the route has", async () => {
    await routing();
    await say("and also this");
    expect(sentTexts(bot())).toEqual(SENT_NOTHING);

    holdRequests([]);
    await settle();

    expect(sentTexts(bot())).toEqual(["and also this"]);
  });

  it("reads the next card at once, and takes an answer to it", async () => {
    await routing();

    holdRequests([question("r2")]);
    expect(await hear()).toBe(questionReading("r2"));
    await answer("option two", OPTION_TWO);

    expect(cardActions(bot())).toHaveLength(1);
  });

  it.each([
    { found: OTHER, sent: ["option two"] },
    { found: OPTION_TWO, sent: [] },
  ])(
    "gives the bot the words the route finds were $found.outcome: $sent",
    async ({ found, sent }) => {
      const decide = await routing();
      holdRequests([]);

      await decide(found);

      expect(sentTexts(bot())).toEqual(sent);
    },
  );

  it("sends them as last words, once, when the call ends before the route answers", async () => {
    const decide = await routing();
    holdRequests([]);

    await endCall();
    await decide(OTHER);

    expect(sentTexts(bot())).toEqual(["option two"]);
  });
});
