import {
  advance,
  appendedTexts,
  cardActions,
  events,
  remoteSpeaking,
  say,
  sentTexts,
  settle,
  setUpCall,
  tearDownCall,
  voiceSays,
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
import { estimateSpeechMs } from "@/lib/voice/scheduler";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VOICE_ANSWER_LIMITS } from "@traycer-clients/shared/host-client/voice-sessions";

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
  remoteSpeaking(true);
  voiceSaysAt(line, 9_000);
  await advance(estimateSpeechMs(line));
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
      await settle();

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
      await settle();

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
