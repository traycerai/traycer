import {
  CALL,
  advance,
  appendedTexts,
  cardActions,
  dialLive,
  disconnect,
  endCall,
  hearVoiceWithLevelDetection,
  onBothLists,
  openChat,
  phase,
  say,
  serveList,
  sentTexts,
  settle,
  setUpCall,
  tearDownCall,
  untilQuiet,
  voiceSays,
  world,
  engines,
  events,
  nextSessionExpiresIn,
  remoteSpeaking,
  sessionNow,
  speak,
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
  MIGRATION,
  MIGRATION_READING,
  MIGRATION_READ_BACK,
  raiseApproval,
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
  REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS,
  REMINT_BEFORE_EXPIRY_MS,
} from "@/lib/voice/call";
import { act } from "@testing-library/react";
import { NOT_SENT_LINE } from "@/lib/voice/spoken-card";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];
const OTHER = { outcome: "other" } as const;
const ALLOW = { outcome: "decision", decision: "allow" } as const;
const OPTION_TWO = picked(["2"], null, true);

/** The next words' route answers only when the test says so. */
function holdRoute(): (outcome: VoiceAnswerOutcome | null) => Promise<void> {
  let decide: (result: VoiceAnswerFetchResult) => void = () => undefined;
  world().answer.mockReturnValueOnce(
    new Promise((resolve) => {
      decide = resolve;
    }),
  );
  return async (outcome) => {
    decide(
      outcome === null
        ? { kind: "unavailable" }
        : { kind: "ok", answer: outcome },
    );
    await settle();
  };
}

async function comeBack(requests: ReadonlyArray<ChatRequest>): Promise<void> {
  openHolding(requests);
  await quiet();
}

onBothLists("words said while the chat is away ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  /** A question read to its end on a chat that opens again only with its cards. */
  async function questionRead(): Promise<void> {
    bot().autoOpen = false;
    await dialLive(CALL);
    hearVoiceWithLevelDetection();
    openHolding([question("r1")]);
    await say("what’s waiting");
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
    (outcome: VoiceAnswerOutcome | null) => Promise<void>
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

  it("reads the next card at once, and takes the answer to it after them", async () => {
    const decide = await routing();

    holdRequests([question("r2")]);
    expect(await hear()).toBe(questionReading("r2"));
    await answer("option two", OPTION_TWO);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await decide(OPTION_TWO);

    expect(cardActions(bot())).toMatchObject([{ requestId: "r2" }]);
  });

  it.each([
    {
      finds: "they were for the bot",
      found: OTHER,
      sent: ["option two", "and also this", "and that"],
    },
    {
      finds: "nothing",
      found: null,
      sent: ["option two", "and also this", "and that"],
    },
    {
      finds: "they were for the card",
      found: OPTION_TWO,
      sent: ["and also this", "and that"],
    },
  ])(
    "gives the bot what is its, in the order it was said, once the route finds $finds",
    async ({ found, sent }) => {
      const decide = await routing();
      await say("and also this");
      holdRequests([]);
      await settle();
      await say("and that");
      expect(sentTexts(bot())).toEqual(SENT_NOTHING);

      await decide(found);

      expect(sentTexts(bot())).toEqual(sent);
    },
  );

  it("holds nothing when the route has no words", async () => {
    await raise([question("r1")]);
    await hear();

    holdRequests([]);
    await settle();
    await say("and that");

    expect(sentTexts(bot())).toEqual(["and that"]);
  });

  it("ends the call after its limit when the chat went away with words behind them", async () => {
    const decide = await routing();
    holdRequests([]);
    await settle();
    await say("and that");
    disconnect(bot());
    await decide(OPTION_TWO);

    await advance(CALL_AWAY_LIMIT_MS);
    await untilQuiet();
    voiceSays(callUnreachableLine("CI bot"));
    await untilQuiet();
    expect(phase()).toBe("idle");
    openChat(bot());
    await settle();

    expect(sentTexts(bot())).toEqual(["and that"]);
  });

  it("sends all of it as last words, once, when the call ends before the route answers", async () => {
    const decide = await routing();
    holdRequests([]);
    await settle();
    await say("and that");

    await endCall();
    await decide(OTHER);

    expect(sentTexts(bot())).toEqual(["option two", "and that"]);
  });
});

/** How long after it is minted a call's first session is due to be replaced. */
const DUE_MS = 200_000;

describe.each([
  {
    session: "a lost one",
    replaced: async () => {
      act(() => events().onClosed("connection"));
      await settle();
    },
  },
  {
    session: "a planned one",
    replaced: () => advance(DUE_MS - sessionNow()),
  },
])("a card on a session that replaced $session", ({ replaced }) => {
  beforeEach(() => {
    nextSessionExpiresIn(REMINT_BEFORE_EXPIRY_MS + DUE_MS);
  });

  async function replace(): Promise<void> {
    await replaced();
    expect(engines).toHaveLength(2);
    await soon();
  }

  /** The migration allowed in words, and its read-back heard. */
  async function readBackHeard(): Promise<void> {
    await raiseApproval(MIGRATION);
    await hear();
    await answer("let it run", ALLOW);
    await hear();
  }

  it("takes nothing for a yes whose start the old one heard", async () => {
    await readBackHeard();
    speak("I never said ");

    await replace();
    // The words are one utterance, and the route takes it for a yes.
    routes({ outcome: "confirm", yes: true });
    await say("yes");
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it("is read back again, and takes a yes to that once", async () => {
    await readBackHeard();

    await replace();
    expect(appendedTexts()).toEqual([MIGRATION_READ_BACK]);
    await hear();
    await say("yes");

    expect(cardActions(bot())).toHaveLength(1);
  });

  it.each([
    {
      card: "a question",
      raised: () => raise([question("r1")]),
      whole: questionReading("r1"),
      words: "number one",
      outcome: picked(["1"], null, true),
      readBack: "Option A. Is that right?",
    },
    {
      card: "a permission",
      raised: () => raiseApproval(MIGRATION),
      whole: MIGRATION_READING,
      words: "let it run",
      outcome: ALLOW,
      readBack: MIGRATION_READ_BACK,
    },
  ])(
    "reads $card heard before whole again, and reads back an answer begun before that",
    async ({ raised, whole, words, outcome, readBack }) => {
      await raised();
      await hear();

      await replace();
      expect(appendedTexts()).toEqual([whole]);
      await answer(words, outcome);

      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      expect(await hear()).toBe(readBack);
    },
  );

  it("reads the whole card again for a no to its read-back", async () => {
    await raise([question("r1")]);
    await hear();
    await answer("the other one", picked(["2"], null, false));
    await hear();

    await replace();
    await hear();
    await say("no");
    await soon();

    expect(appendedTexts().at(-1)).toBe(questionReading("r1"));
  });

  it("takes the answer the route still had from the old one, once", async () => {
    await raise([question("r1")]);
    await hear();
    const decide = holdRoute();
    await say("number one");

    await replace();
    await decide(picked(["1"], null, true));

    expect(cardActions(bot())).toHaveLength(1);
  });

  it("asks nothing again of an answer already sent", async () => {
    await raise([question("r1")]);
    await hear();
    await answer("number one", picked(["1"], null, true));

    await replace();
    await quiet();

    expect(appendedTexts()).not.toContain(questionReading("r1"));
    expect(cardActions(bot())).toHaveLength(1);
  });

  it("gives the read-back again, saying so, for words the route makes nothing of", async () => {
    await readBackHeard();
    await replace();
    world().answer.mockResolvedValueOnce({ kind: "unavailable" });

    await say("hmm, the other thing");

    expect(await hear()).toBe(`I didn't get that. ${MIGRATION_READ_BACK}`);
  });
});

describe("a reading still being said when its session is replaced", () => {
  it.each([
    {
      session: "lost",
      replaced: async () => {
        act(() => events().onClosed("connection"));
        await settle();
      },
    },
    {
      session: "due",
      replaced: () =>
        advance(
          DUE_MS +
            REMINT_BEFORE_EXPIRY_MS -
            REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS -
            sessionNow(),
        ),
    },
  ])(
    "is said once on the new one, and answered, the old one $session",
    async ({ replaced }) => {
      nextSessionExpiresIn(REMINT_BEFORE_EXPIRY_MS + DUE_MS);
      await raise([question("r1")]);
      await soon();
      const whole = questionReading("r1");
      remoteSpeaking(true);
      // All but its last sentence, long since: a reply would go on from there.
      voiceSays(whole.slice(0, whole.indexOf("Which one?")));
      await advance(10_000);

      await replaced();
      expect(engines).toHaveLength(2);
      await hear();
      expect(appendedTexts()).toEqual([questionReading("r1")]);
      await answer("number one", picked(["1"], null, true));

      expect(cardActions(bot())).toHaveLength(1);
    },
  );
});
