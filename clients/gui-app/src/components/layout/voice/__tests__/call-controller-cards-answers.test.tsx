import {
  CALL,
  botSays,
  cardActions,
  advance,
  appendedTexts,
  dialLive,
  hearVoiceWithLevelDetection,
  phase,
  publish,
  remoteSpeaking,
  say,
  sentTexts,
  setUpCall,
  speak,
  tearDownCall,
  voiceReads,
  voiceSays,
  world,
  okMint,
  LINES,
  utteranceCloses,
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
  toolCall,
} from "./call-controller-cards-support";
import { estimateSpeechMs, READING_PAUSE_MS } from "@/lib/voice/scheduler";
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

async function sendsAfterAYes(): Promise<void> {
  expect(await hear()).toBe(MIGRATION_READ_BACK);
  expect(cardActions(bot())).toEqual(SENT_NOTHING);
  await say("yes");
  expect(cardActions(bot())).toMatchObject([APPROVED]);
}

describe("the yes to a read-back", () => {
  // The person speaks over the read-back; the voice then finishes it and
  // falls quiet, and only after that acknowledges what they said.
  it.each(["yes", "yep, that's the one"])(
    "reads it back again for %s said while it was read",
    async (words) => {
      await dialLive(CALL);
      bot().pendingApprovals = [MIGRATION];
      publish(bot());
      await hear();
      await answer("let it run", ALLOW);
      await soon();
      routes(YES);

      remoteSpeaking(true);
      voiceSays(`Allow: ${MIGRATION_ASKS}`);
      speak(words);
      voiceSays(" Is that right?");
      await advance(estimateSpeechMs(MIGRATION_READ_BACK));
      remoteSpeaking(false);
      await quiet();
      voiceSays("Okay.");
      await utteranceCloses();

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
    await answer("number one", picked(["1"], null, true));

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
        await voiceReads(questionReading("r1"));
        await quiet();
      }
      voiceSays("Okay.");
      await utteranceCloses();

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
      await answer("number one", picked(["1"], null, true));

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
      await utteranceCloses();

      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      expect(world().answer).toHaveBeenCalledTimes(2);
      expect(sentTexts(bot())).toEqual(
        toBot ? ["I don't think you should go ahead"] : [],
      );
    },
  );

  it("sends nothing for a yes to one the voice put Don't in front of", async () => {
    await awaitingReadBack();
    const said = `Don't allow${MIGRATION_READ_BACK.slice("Allow".length)}`;
    remoteSpeaking(true);
    voiceSays(said);
    await advance(estimateSpeechMs(said));
    remoteSpeaking(false);
    await soon();

    await answer("yes", YES);
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it.each([
    { mint: "the usual lines", more: [], sends: 0 },
    { mint: "that line too", more: ["Sure."], sends: 1 },
  ])(
    "takes a yes to one with Sure. in front, the mint naming $mint: $sends",
    async ({ more, sends }) => {
      const minted = okMint("vs-lines");
      if (minted.kind !== "ok") throw new Error("the mint was refused");
      world().mint.mockResolvedValueOnce({
        ...minted,
        session: {
          ...minted.session,
          acknowledgementLines: [...LINES, ...more],
        },
      });
      await awaitingReadBack();
      await voiceReads(`Sure. ${MIGRATION_READ_BACK}`);
      await soon();

      await answer("yes", YES);

      expect(cardActions(bot())).toHaveLength(sends);
    },
  );

  it("counts no yes when only the closing was said, and reads it back again", async () => {
    await awaitingReadBack();
    const given = appendedTexts().length;
    voiceSays("Is that right?");
    await advance(READING_PAUSE_MS - 1);
    expect(appendedTexts()).toHaveLength(given);
    await advance(1);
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
    await utteranceCloses();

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
    await answer("number two", picked(["2"], null, true));
    await soon();

    await answer("number one", picked(["1"], null, true));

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

describe("a short read-back read quickly", () => {
  const PUSH = toolCall("approval-1", "Push the branch", "");
  const PUSH_READ_BACK = "Allow: Push the branch. Is that right?";

  /** A detector reports the end of a sound half a second late. */
  const REPORTED_LATE_MS = 500;

  /** The approval allowed in words, its read-back given and not yet said. */
  async function givenReadBack(): Promise<void> {
    await raiseApproval(PUSH);
    await hear();
    routes(ALLOW);
    speak("let it run");
    // Its acknowledgement sounds, and is no part of what comes after.
    remoteSpeaking(true);
    voiceSays("Okay.");
    await advance(400 + REPORTED_LATE_MS);
    remoteSpeaking(false);
    await utteranceCloses();
    await soon();
    expectLast(PUSH_READ_BACK);
  }

  /** Its words at speaking pace, the sound beginning 300 ms after the first. */
  async function saysUpToBranch(): Promise<void> {
    voiceSays("Allow:");
    await advance(250);
    voiceSays(" Push");
    await advance(50);
    remoteSpeaking(true);
    await advance(200);
    voiceSays(" the branch.");
    await advance(400);
    voiceSays(" Is that right?");
  }

  function timesReadBack(): number {
    return appendedTexts().filter((line) => line === PUSH_READ_BACK).length;
  }

  it("sends the approval on a yes after it sounded to its end", async () => {
    await givenReadBack();

    // 1,400 ms of sound for 29 letters, ending 800 ms after the last word.
    await saysUpToBranch();
    await advance(800 + REPORTED_LATE_MS);
    remoteSpeaking(false);
    await advance(2_000);
    await answer("yes", YES);
    await soon();

    expect(cardActions(bot())).toMatchObject([APPROVED]);
    expect(timesReadBack()).toBe(1);
  });

  it("reads it back again where its sound stopped early and the voice then said Okay.", async () => {
    await givenReadBack();

    // 800 ms of sound, then 1,200 ms of quiet and an "Okay." of 400 ms.
    await saysUpToBranch();
    await advance(200 + REPORTED_LATE_MS);
    remoteSpeaking(false);
    await advance(1_200 - REPORTED_LATE_MS);
    remoteSpeaking(true);
    voiceSays(" Okay.");
    await advance(400 + REPORTED_LATE_MS);
    remoteSpeaking(false);
    await advance(2_000);
    await answer("yes", YES);
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(timesReadBack()).toBe(2);
  });
});
