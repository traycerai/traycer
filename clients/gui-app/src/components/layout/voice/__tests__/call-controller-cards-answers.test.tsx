import {
  CALL,
  botSays,
  cardActions,
  advance,
  appendedTexts,
  dialLive,
  events,
  hearVoiceWithLevelDetection,
  phase,
  publish,
  remoteSpeaking,
  say,
  sentTexts,
  setUpCall,
  settle,
  speak,
  tearDownCall,
  voiceReads,
  voiceSays,
  world,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_ASKS,
  MIGRATION_READ_BACK,
  answer,
  bot,
  expectSpoken,
  hear,
  holdRequests,
  picked,
  question,
  questionReading,
  quiet,
  raiseApproval,
  raise,
  routes,
  soon,
  speakAt,
  voiceSaysAt,
} from "./call-controller-cards-support";
import { estimateSpeechMs } from "@/lib/voice/scheduler";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VoiceAnswerOutcome } from "@traycer-clients/shared/host-client/voice-sessions";
import {
  choiceField,
  inputRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";

beforeEach(setUpCall);
afterEach(tearDownCall);

const ALLOW: VoiceAnswerOutcome = { outcome: "decision", decision: "allow" };
/** What the route makes of a yes to a read-back. */
const YES: VoiceAnswerOutcome = { outcome: "confirm", yes: true };
const APPROVED = {
  kind: "approvalDecision",
  approvalId: "approval-1",
  decision: { approved: true },
};
const SENT_NOTHING: ReadonlyArray<never> = [];

/** The approval read out and allowed in words; its read-back not yet heard. */
async function allowTheMigration(): Promise<void> {
  await raiseApproval(MIGRATION);
  await hear();
  await answer("let it run", ALLOW);
}

/** The read-back is read out to its end, and a yes to it sends the decision. */
async function sendsAfterAYes(): Promise<void> {
  expect(await hear()).toBe(MIGRATION_READ_BACK);
  expect(cardActions(bot())).toEqual(SENT_NOTHING);
  await say("yes");
  expect(cardActions(bot())).toMatchObject([APPROVED]);
}

describe("the yes to a read-back", () => {
  // The person speaks over the read-back; the voice then finishes it and
  // falls quiet, and only after that acknowledges what they said.
  it.each([
    { level: false, words: "yes" },
    { level: true, words: "yes" },
    { level: false, words: "yep, that's the one" },
  ])(
    "reads it back again for $words said while it was read, sound level detected: $level",
    async ({ level, words }) => {
      await dialLive(CALL);
      if (level) hearVoiceWithLevelDetection();
      bot().pendingApprovals = [MIGRATION];
      publish(bot());
      await hear();
      await answer("let it run", ALLOW);
      await soon();
      routes(YES);

      if (level) remoteSpeaking(true);
      voiceSays(`Allow: ${MIGRATION_ASKS}`);
      speak(words);
      voiceSays(" Is that right?");
      if (level) {
        await advance(estimateSpeechMs(MIGRATION_READ_BACK));
        remoteSpeaking(false);
      }
      await quiet();
      voiceSays("Okay.");
      await settle();

      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      await sendsAfterAYes();
    },
  );

  it("does not count a yes acknowledged before the read-back was heard", async () => {
    await allowTheMigration();
    await soon();

    await answer("yes", YES);

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await sendsAfterAYes();
  });

  it("does not count a yes after a reply of the bot was read in between", async () => {
    await allowTheMigration();
    await hear();
    botSays(bot(), "reply-1", "The build passed.");
    expect(await hear()).toBe("The build passed.");

    await answer("yes", YES);

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await sendsAfterAYes();
  });

  it("does not count a yes after the person's words went to the bot", async () => {
    await allowTheMigration();
    await hear();
    await answer("how is the build", { outcome: "other" });
    await quiet();

    await answer("yes", YES);

    expect(sentTexts(bot())).toEqual(["how is the build"]);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await sendsAfterAYes();
  });

  it("takes a yes in other words for the candidate it was asked about", async () => {
    await allowTheMigration();
    await hear();

    await answer("yep, that's the one", { outcome: "confirm", yes: true });

    expect(world().answer.mock.calls.at(-1)?.[2]).toEqual({
      card: {
        kind: "confirm",
        title: null,
        fields: [],
        summary: null,
        candidate: "Allow: Apply the migration. The full command is on screen.",
      },
      said: "yep, that's the one",
    });
    expect(cardActions(bot())).toMatchObject([APPROVED]);
  });

  it.each([
    { words: "no", outcome: null },
    {
      words: "that isn't what I meant",
      outcome: { outcome: "confirm", yes: false } as const,
    },
  ])(
    "sends nothing on $words and reads the choices again",
    async ({ words, outcome }) => {
      await allowTheMigration();
      await hear();
      if (outcome !== null) routes(outcome);

      await say(words);

      expect(await hear()).toBe("Allow or deny?");
      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      expect(world().answer).toHaveBeenCalledTimes(outcome === null ? 1 : 2);
    },
  );

  it("asks again for a decision the card does not offer", async () => {
    await raiseApproval(MIGRATION);
    await hear();

    await answer("always allow it", {
      outcome: "decision",
      decision: "allowAlways",
    });

    expect(await hear()).toBe("I didn't get that. Allow or deny?");
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });
});

describe("what is not an answer", () => {
  it("sends other words to the bot, and the card takes the next answer", async () => {
    await raise([question("r1")]);
    await hear();

    await answer("what's the weather", { outcome: "other" });
    expect(sentTexts(bot())).toEqual(["what's the weather"]);
    await answer("one", picked(["1"], null, true));

    expect(sentTexts(bot())).toEqual(["what's the weather"]);
    expect(cardActions(bot())).toMatchObject([
      { kind: "requestAnswer", requestId: "r1" },
    ]);
  });

  it("gives the bot words begun before the card came up, unrouted", async () => {
    await dialLive(CALL);
    speak("check ");
    holdRequests([question("r1")]);
    await soon();

    await say("the logs");

    expect(sentTexts(bot())).toEqual(["check the logs"]);
    expect(world().answer).not.toHaveBeenCalled();
  });

  // Whatever the route calls it, an answer begun before the reading was over
  // is read back.
  it.each([
    { when: "acknowledged while the card was read", over: false },
    { when: "acknowledged once it was read", over: true },
  ])(
    "routes words begun while the card was read and $when, and reads an exact answer back",
    async ({ over }) => {
      await raise([question("r1")]);
      await soon();
      routes(picked(["2"], null, true));

      speak("number two");
      if (over) {
        voiceSays(questionReading("r1"));
        await quiet();
      }
      voiceSays("Okay.");
      await settle();

      expect(world().answer).toHaveBeenCalledTimes(1);
      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      expect(sentTexts(bot())).toEqual(SENT_NOTHING);
      expect(await hear()).toBe("Option B. Is that right?");
    },
  );

  it("asks once more for words it cannot place, then leaves the card on screen", async () => {
    await raise([question("r1")]);
    await hear();

    await answer("hmm", { outcome: "unclear" });
    expect(await hear()).toBe(
      "I didn't get that. The choices are: 1. Option A, recommended; 2. Option B. Which one?",
    );
    await answer("mm", { outcome: "unclear" });
    expect(await hear()).toBe(
      "I still didn't get that. It's on screen for you.",
    );
    await say("never mind that");

    expect(sentTexts(bot())).toEqual(["never mind that"]);
    expect(world().answer).toHaveBeenCalledTimes(2);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it("ends the call on an end phrase, and never routes it", async () => {
    await raise([question("r1")]);
    await hear();

    await say("goodbye");

    expect(phase()).toBe("idle");
    expect(world().answer).not.toHaveBeenCalled();
    expect(sentTexts(bot())).toEqual(SENT_NOTHING);
  });

  it.each([
    {
      name: "does not answer",
      fail: () => world().answer.mockResolvedValueOnce({ kind: "unavailable" }),
    },
    {
      name: "throws",
      fail: () => world().answer.mockRejectedValueOnce(new Error("offline")),
    },
  ])(
    "asks for the words again when the route $name, and takes the next answer",
    async ({ fail }) => {
      await raise([question("r1")]);
      await hear();
      fail();

      await say("one");
      expect(await hear()).toBe(
        "I didn't get that. Say it again, or tap it on screen.",
      );
      await answer("one", picked(["1"], null, true));

      expect(cardActions(bot())).toMatchObject([
        { kind: "requestAnswer", requestId: "r1" },
      ]);
    },
  );
});

/** The migration allowed in words, its read-back given to the voice and not said. */
async function awaitingReadBack(): Promise<void> {
  await raiseApproval(MIGRATION);
  hearVoiceWithLevelDetection();
  await hear();
  await answer("let it run", ALLOW);
  await soon();
  expectLast(MIGRATION_READ_BACK);
}

function expectLast(line: string): void {
  expect(appendedTexts().at(-1)).toBe(line);
}

describe("only words begun after a whole hearing settle a card", () => {
  it.each([
    { route: { outcome: "other" } as const, toBot: true },
    { route: YES, toBot: false },
  ])(
    "sends nothing for a refusal over the read-back with go ahead after it, routed as $route.outcome",
    async ({ route, toBot }) => {
      await awaitingReadBack();
      remoteSpeaking(true);
      voiceSays(MIGRATION_READ_BACK);
      speak("I don't think you should ");
      await advance(estimateSpeechMs(MIGRATION_READ_BACK));
      remoteSpeaking(false);
      await advance(3_000);
      speak("go ahead");
      routes(route);
      voiceSays("Okay.");
      await settle();

      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      expect(world().answer).toHaveBeenCalledTimes(2);
      expect(sentTexts(bot())).toEqual(
        toBot ? ["I don't think you should go ahead"] : [],
      );
    },
  );

  // The session's clock puts the person's words 1.5 s after they were said.
  it.each([
    { stamped: 10_400, sends: SENT_NOTHING },
    { stamped: 10_600, sends: [APPROVED] },
  ])(
    "takes a yes stamped $stamped to a read-back that ended at 9000 only if it was said after it",
    async ({ stamped, sends }) => {
      await awaitingReadBack();
      remoteSpeaking(true);
      voiceSaysAt(MIGRATION_READ_BACK, 9_000);
      await advance(estimateSpeechMs(MIGRATION_READ_BACK));
      remoteSpeaking(false);
      await advance(3_000);

      routes(YES);
      speakAt("yes", stamped);
      voiceSaysAt("Okay.", 12_000);
      await settle();

      expect(cardActions(bot())).toMatchObject(sends);
      expect(cardActions(bot())).toHaveLength(sends.length);
    },
  );

  it("takes a yes on a replaced session, whose clock starts over", async () => {
    await awaitingReadBack();
    remoteSpeaking(true);
    voiceSaysAt(MIGRATION_READ_BACK, 20_000);
    await advance(estimateSpeechMs(MIGRATION_READ_BACK));
    remoteSpeaking(false);
    await quiet();

    act(() => events().onClosed("connection"));
    await settle();
    speakAt("yes", 500);
    voiceSaysAt("Okay.", 900);
    await settle();

    expect(cardActions(bot())).toMatchObject([APPROVED]);
  });

  it("counts no yes when only the closing was said, and reads it back again", async () => {
    await awaitingReadBack();
    const given = appendedTexts().length;
    voiceSays("Is that right?");
    await advance(2_000);
    expect(appendedTexts()).toHaveLength(given + 1);

    await answer("yes", YES);

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await sendsAfterAYes();
  });

  it.each([
    {
      name: "said while the closing still sounds",
      said: "option two",
      over: () => {
        voiceSays(questionReading("r1"));
        speak("option two");
      },
      after: () => undefined,
    },
    {
      name: "begun before the closing and ended after it",
      said: "the second one please",
      over: () => {
        speak("the second one ");
        voiceSays(questionReading("r1"));
      },
      after: () => speak("please"),
    },
  ])("reads back an answer $name", async ({ said, over, after }) => {
    await raise([question("r1")]);
    hearVoiceWithLevelDetection();
    await soon();
    remoteSpeaking(true);
    over();
    await advance(estimateSpeechMs(questionReading("r1")));
    remoteSpeaking(false);
    await advance(2_000);
    after();
    routes(picked(["2"], null, true));
    voiceSays("Okay.");
    await settle();

    expect(world().answer.mock.calls.at(-1)?.[2].said).toBe(said);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(await hear()).toBe("Option B. Is that right?");
  });

  it("reads the whole card again when the route fails for words said before the reading was over", async () => {
    await raise([question("r1")]);
    await soon();

    await say("two");
    await quiet();

    expectLast(`I didn't get that. ${questionReading("r1")}`);
  });

  it("disarms a read-back with a message too long to route", async () => {
    await awaitingReadBack();
    await voiceReads(MIGRATION_READ_BACK);
    await advance(3_000);
    await say("word ".repeat(500));
    expect(sentTexts(bot())).toHaveLength(1);
    expect(world().answer).toHaveBeenCalledTimes(1);

    await answer("yes", YES);

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await sendsAfterAYes();
  });

  it("reads an exact answer to the next field back when it was begun before that field was read", async () => {
    await raise([
      inputRequest(
        "r1",
        questionInput(null, [
          choiceField("first", {}),
          choiceField("second", { pick: null }),
        ]),
        {},
      ),
    ]);
    await hear();
    await answer("two", picked(["2"], null, true));
    await soon();

    await answer("one", picked(["1"], null, true));

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(await hear()).toBe("Option A. Is that right?");
  });

  it("never says a text of the route's own, and asks again", async () => {
    await raise([
      inputRequest(
        "t",
        questionInput(null, [
          choiceField("f", { type: "text", options: [], pick: null }),
        ]),
        {},
      ),
    ]);
    await hear();

    await answer("Monday", picked([], "Friday, instead", false));
    await soon();

    expectSpoken([
      "Question f. What's your answer?",
      "I didn't get that. What's your answer?",
    ]);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });
});
