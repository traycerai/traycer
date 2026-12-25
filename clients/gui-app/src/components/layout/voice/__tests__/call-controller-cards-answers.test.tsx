import {
  CALL,
  botSays,
  cardActions,
  dialLive,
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
  voiceSays,
  world,
} from "./call-controller-harness";
import {
  MIGRATION,
  answer,
  bot,
  hear,
  picked,
  question,
  questionReading,
  quiet,
  raiseApproval,
  raise,
  routes,
  soon,
} from "./call-controller-cards-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VoiceAnswerOutcome } from "@traycer-clients/shared/host-client/voice-sessions";

beforeEach(setUpCall);
afterEach(tearDownCall);

const ALLOW: VoiceAnswerOutcome = { outcome: "decision", decision: "allow" };
const READ_BACK = "Allow: Apply the migration. Is that right?";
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
  expect(await hear()).toBe(READ_BACK);
  expect(cardActions(bot())).toEqual(SENT_NOTHING);
  await say("yes");
  expect(cardActions(bot())).toMatchObject([APPROVED]);
}

describe("the yes to a read-back", () => {
  // The person speaks over the read-back; the voice then finishes it and
  // falls quiet, and only after that acknowledges what they said.
  it.each([
    { level: false, words: "yes", outcome: null },
    { level: true, words: "yes", outcome: null },
    {
      level: false,
      words: "yep, that's the one",
      outcome: { outcome: "confirm", yes: true } as const,
    },
  ])(
    "reads it back again for $words said while it was read, sound level detected: $level",
    async ({ level, words, outcome }) => {
      await dialLive(CALL);
      if (level) hearVoiceWithLevelDetection();
      bot().pendingApprovals = [MIGRATION];
      publish(bot());
      await hear();
      await answer("let it run", ALLOW);
      await soon();
      if (outcome !== null) routes(outcome);

      if (level) remoteSpeaking(true);
      voiceSays("Allow: Apply the migration.");
      speak(words);
      voiceSays(" Is that right?");
      if (level) remoteSpeaking(false);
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

    await say("yes");

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await sendsAfterAYes();
  });

  it("does not count a yes after a reply of the bot was read in between", async () => {
    await allowTheMigration();
    await hear();
    botSays(bot(), "reply-1", "The build passed.");
    expect(await hear()).toBe("The build passed.");

    await say("yes");

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await sendsAfterAYes();
  });

  it("does not count a yes after the person's words went to the bot", async () => {
    await allowTheMigration();
    await hear();
    await answer("how is the build", { outcome: "other" });
    await quiet();

    await say("yes");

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
        candidate: "Allow: Apply the migration",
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

  it.each([
    { when: "acknowledged before the card was read out", over: false },
    { when: "begun before the card was read out", over: true },
  ])("gives the bot words $when", async ({ over }) => {
    await raise([question("r1")]);
    await soon();

    speak("check the logs");
    if (over) voiceSays(questionReading("r1"));
    voiceSays("Okay.");
    await settle();

    expect(sentTexts(bot())).toEqual(["check the logs"]);
    expect(world().answer).not.toHaveBeenCalled();
  });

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
