import {
  advance,
  appendedTexts,
  cardActions,
  events,
  remoteSpeaking,
  say,
  sessionNow,
  sentTexts,
  setUpCall,
  tearDownCall,
  speak,
  voiceSays,
  readingMs,
  utteranceCloses,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_READ_BACK,
  answer,
  bot,
  hear,
  picked,
  question,
  questionReading,
  quiet,
  raise,
  raiseApproval,
  routes,
  soon,
  speakAt,
  voiceSaysAt,
} from "./call-controller-cards-support";
import { SPEAKING_HANGOVER_MS } from "@/lib/voice/audio-level";
import { estimateSpeechMs } from "@/lib/voice/scheduler";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VOICE_ANSWER_LIMITS } from "@traycer-clients/shared/host-client/voice-sessions";
import {
  choiceField,
  inputRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];
const ALLOW = { outcome: "decision", decision: "allow" } as const;
const YES = { outcome: "confirm", yes: true } as const;
const SKIP = { outcome: "skip" } as const;
const OPTION_A = "Option A. Is that right?";
const SKIP_READ_BACK = "Skip this question. Is that right?";

async function awaitingReadBack(): Promise<void> {
  await raiseApproval(MIGRATION);
  await hear();
  await answer("let it run", ALLOW);
  await soon();
}

/** The voice's last line, heard to its end at 9000 on the session's clock. */
async function heardAt9000(line: string): Promise<void> {
  const takes = estimateSpeechMs(line);
  remoteSpeaking(true);
  voiceSaysAt(line, 9_000 + SPEAKING_HANGOVER_MS - takes);
  await advance(takes);
  remoteSpeaking(false);
  await advance(3_000);
}

describe("words are after a hearing only by the time on them", () => {
  it.each([
    { stamped: 10_504, sent: 0 },
    { stamped: 10_505, sent: 1 },
  ])(
    "takes a yes stamped $stamped to a read-back heard to its end at 9000: $sent",
    async ({ stamped, sent }) => {
      await awaitingReadBack();
      await heardAt9000(MIGRATION_READ_BACK);

      routes(YES);
      speakAt("yes", stamped);
      voiceSaysAt("Okay.", 12_000);
      await utteranceCloses();

      expect(cardActions(bot())).toHaveLength(sent);
    },
  );

  it.each([
    { stamped: 10_639, sent: 0 },
    { stamped: 10_640, sent: 1 },
  ])(
    "takes an exact answer stamped $stamped to a reading heard to its end at 9000: $sent",
    async ({ stamped, sent }) => {
      await raise([question("r1")]);
      await soon();
      await heardAt9000(questionReading("r1"));

      routes(picked(["1"], null, true));
      speakAt("number one", stamped);
      voiceSaysAt("Okay.", 12_000);
      await utteranceCloses();

      expect(cardActions(bot())).toHaveLength(sent);
    },
  );

  it("reads it back again for a yes with no time on it, however late", async () => {
    await awaitingReadBack();
    await hear();
    await quiet();

    routes(YES);
    act(() => events().onInputTranscriptDelta("yes", null));
    voiceSays("Okay.");
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(appendedTexts().slice(-2)).toEqual([
      MIGRATION_READ_BACK,
      MIGRATION_READ_BACK,
    ]);
  });

  it("reads it back again for words begun before the fence and finished after it", async () => {
    await awaitingReadBack();
    await heardAt9000(MIGRATION_READ_BACK);

    routes(YES);
    speakAt("yes, ", 10_000);
    speakAt("yes", 20_000);
    voiceSaysAt("Okay.", 21_000);
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(appendedTexts().slice(-2)).toEqual([
      MIGRATION_READ_BACK,
      MIGRATION_READ_BACK,
    ]);
  });
});

/**
 * The voice's last line is said, its closing arriving just long enough before
 * the sound ends and stamped with that end. Returns the stamp.
 */
async function saidWithWordsAtTheEnd(closing: string): Promise<number> {
  const line = appendedTexts().at(-1) ?? "";
  remoteSpeaking(true);
  await advance(estimateSpeechMs(line));
  voiceSays(line.slice(0, -closing.length));
  await advance(300);
  const stamped = sessionNow() + 400;
  voiceSaysAt(closing, stamped);
  await advance(400 + SPEAKING_HANGOVER_MS);
  remoteSpeaking(false);
  await advance(3_000);
  return stamped;
}

describe("the latest stamp on a reading's words holds the fence", () => {
  // "Which ones?" is taken to last 405 ms, more than the 400 ms of sound after
  // its words arrive, so the stamp on them is the later. "Which one?" is 360.
  const ASKS_FOR_SEVERAL = inputRequest(
    "r1",
    questionInput(null, [
      choiceField("field", { type: "multiChoice", pick: null }),
    ]),
    {},
  );
  const PERMISSION = {
    card: "a permission read back",
    reading: awaitingReadBack,
    closing: "Is that right?",
    words: "yes",
    outcome: YES,
  };
  const QUESTION = {
    card: "a question",
    reading: async () => {
      await raise([ASKS_FOR_SEVERAL]);
      await soon();
    },
    closing: "Which ones?",
    words: "number one",
    outcome: picked(["1"], null, true),
  };
  const A_SKIP = { ...QUESTION, words: "skip it", outcome: SKIP };

  it.each([
    { ...PERMISSION, after: 1_510, sent: 0 },
    { ...PERMISSION, after: 1_999, sent: 0 },
    { ...PERMISSION, after: 2_000, sent: 1 },
    { ...QUESTION, after: 1_700, sent: 0 },
    { ...QUESTION, after: 1_999, sent: 0 },
    { ...QUESTION, after: 2_000, sent: 1 },
    { ...A_SKIP, after: 1_700, sent: 0 },
    { ...A_SKIP, after: 2_000, sent: 1 },
  ])(
    "$card takes $words stamped $after ms after its last word: $sent",
    async ({ reading, closing, words, outcome, after, sent }) => {
      await reading();
      const stamped = await saidWithWordsAtTheEnd(closing);

      routes(outcome);
      speakAt(words, stamped + after);
      voiceSays("Okay.");
      await utteranceCloses();

      expect(cardActions(bot())).toHaveLength(sent);
    },
  );

  it("does not hold back the answer to the next reading, stamped far ahead", async () => {
    await raise([ASKS_FOR_SEVERAL]);
    await soon();
    const reading = appendedTexts().at(-1) ?? "";
    remoteSpeaking(true);
    voiceSaysAt(reading, sessionNow() + 600_000);
    await advance(estimateSpeechMs(reading));
    remoteSpeaking(false);
    await quiet();
    await say("say that again");
    await soon();
    const stamped = await saidWithWordsAtTheEnd("Which ones?");

    routes(picked(["1"], null, true));
    speakAt("number one", stamped + 2_000);
    voiceSays("Okay.");
    await utteranceCloses();

    expect(cardActions(bot())).toHaveLength(1);
  });
});

describe("a yes the voice does not acknowledge by itself", () => {
  it("is sent once, when the voice says the line it was handed for it", async () => {
    await awaitingReadBack();
    remoteSpeaking(true);
    voiceSays(MIGRATION_READ_BACK);
    await advance(readingMs(MIGRATION_READ_BACK) - 100);
    // Blank deltas: the person is heard, over the reading and on, without a
    // word, until "yes" begins well after it.
    speak(" ");
    await advance(100);
    remoteSpeaking(false);
    await advance(1_000);
    speak(" ");
    await advance(1_100);

    routes(YES);
    speak("yes");
    await soon();
    expect(appendedTexts().at(-1)).toBe("Okay.");
    voiceSays("Okay.");
    await utteranceCloses();
    await soon();

    expect(cardActions(bot())).toHaveLength(1);
    expect(
      appendedTexts().filter((line) => line === MIGRATION_READ_BACK),
    ).toHaveLength(1);
  });
});

describe("a read-back disarmed while it was being said", () => {
  it.each([
    { words: "what time is it", routed: true },
    {
      words: "tell me ".repeat(VOICE_ANSWER_LIMITS.said / 8 + 1).trim(),
      routed: false,
    },
  ])(
    "stays disarmed once heard whole, for words for the bot (routed: $routed)",
    async ({ words, routed }) => {
      await awaitingReadBack();
      if (routed) routes({ outcome: "other" });
      await say(words);
      expect(sentTexts(bot())).toEqual([words]);
      await hear();

      routes(YES);
      await say("yes");
      await soon();

      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      expect(appendedTexts().slice(-2)).toEqual([
        MIGRATION_READ_BACK,
        MIGRATION_READ_BACK,
      ]);
    },
  );
});

describe("a skip", () => {
  it("is read back when said before the reading was heard, and a yes to that skips", async () => {
    await raise([question("r1")]);
    await soon();

    await answer("skip it", SKIP);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(await hear()).toBe(SKIP_READ_BACK);
    await say("yes");

    expect(cardActions(bot())).toHaveLength(1);
  });

  it("of an approval not heard is read back, and a yes leaves it on screen", async () => {
    await raiseApproval(MIGRATION);
    await soon();

    await answer("later", SKIP);
    expect(await hear()).toBe("Leave it on screen. Is that right?");
    await say("yes");
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(appendedTexts().at(-1)).toBe("I'll leave it on screen.");
  });

  it("is read back after another read-back on a card whose reading was never heard", async () => {
    await raise([question("r1")]);
    await soon();
    await answer("number one", picked(["1"], null, true));
    expect(await hear()).toBe(OPTION_A);

    await answer("skip it", SKIP);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(await hear()).toBe(SKIP_READ_BACK);
    await answer("skip it", SKIP);

    expect(cardActions(bot())).toHaveLength(1);
  });

  it("is read back when begun while a heard card was being read again", async () => {
    await raise([question("r1")]);
    await hear();
    await say("say that again");
    await soon();

    await answer("skip it", SKIP);

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(await hear()).toBe(SKIP_READ_BACK);
  });

  it("is done at once when said to a reading that was heard", async () => {
    await raise([question("r1")]);
    await hear();

    await answer("skip it", SKIP);

    expect(cardActions(bot())).toHaveLength(1);
  });
});
