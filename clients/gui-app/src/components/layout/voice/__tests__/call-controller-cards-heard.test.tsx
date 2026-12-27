import {
  CALL,
  advance,
  appendedTexts,
  botSays,
  cardActions,
  closeForGood,
  dialLive,
  disconnect,
  endCall,
  events,
  hearVoiceWithLevelDetection,
  remoteSpeaking,
  say,
  sentTexts,
  setUpCall,
  speak,
  tearDownCall,
  voiceReads,
  voiceSays,
  world,
  utteranceCloses,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_READ_BACK,
  answer,
  bot,
  expectSpoken,
  hear,
  picked,
  question,
  questionReading,
  quiet,
  raise,
  raiseApproval,
  routes,
  soon,
  fieldCard,
  toolCall,
} from "./call-controller-cards-support";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VoiceAnswerOutcome } from "@traycer-clients/shared/host-client/voice-sessions";
import { CALL_HOLD_LINE } from "@/lib/voice/call";
import { MORE_ON_SCREEN_LINE } from "@/lib/voice/spoken-reply";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];
const OPTION_B = "Option B. Is that right?";
const YES: VoiceAnswerOutcome = { outcome: "confirm", yes: true };

/** The route answers only after `ms`. */
function routesAfter(ms: number, outcome: VoiceAnswerOutcome): void {
  world().answer.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        window.setTimeout(() => resolve({ kind: "ok", answer: outcome }), ms);
      }),
  );
}

/** The question read out, answered in other words, and that read back. */
async function awaitingOptionB(): Promise<void> {
  await raise([question("r1")]);
  await hear();
  await answer("the other one", picked(["2"], null, false));
  expect(await hear()).toBe(OPTION_B);
}

/**
 * The voice says `words` with `ms` of sound, the person says yes, and the
 * route takes it as one.
 */
async function saysThenYes(words: string, ms: number): Promise<void> {
  remoteSpeaking(true);
  voiceSays(words);
  // A detector reports the end of a sound half a second late.
  await advance(ms + 500);
  remoteSpeaking(false);
  await advance(2_000);
  await answer("yes", YES);
  await soon();
}

/** How often the voice was given `line`. */
function timesGiven(line: string): number {
  return appendedTexts().filter((given) => given === line).length;
}

describe("a read-back that did not sound for long enough", () => {
  const SHORT = "Your answer is Production";
  // 121 letters with "Is that right?": 53 ms each is more than 6,040.
  const LONG =
    "Deploy the release candidate to the staging cluster, then promote it to production once every one of the smoke tests has passed";

  const KANA = "日本語の設定を変更してから再起動する";
  // The "Okay." before a read-back, not sounded yet, takes its sound first.
  const OKAY_MS = 4 * 84;

  it.each([
    { label: SHORT, said: SHORT, sounded: 1_200, sends: 0, given: 2 },
    { label: SHORT, said: SHORT, sounded: 2_200, sends: 1, given: 1 },
    { label: LONG, said: LONG, sounded: 6_040, sends: 0, given: 2 },
    // The sound of the line in front, and no more.
    { label: "B", said: "One moment. B", sounded: 900, sends: 0, given: 2 },
    {
      label: "Set gain=-5",
      said: "Set gain equals five",
      sounded: 2_200,
      sends: 0,
      given: 2,
    },
    // Counted as it is said: each would pass on a count of its characters.
    {
      label: "Pay 1,275,350 dollars",
      said: "Pay 1,275,350 dollars",
      sounded: OKAY_MS + 1_485,
      sends: 0,
      given: 2,
    },
    {
      label: "Pay 1,275,350 dollars",
      said: "Pay 1,275,350 dollars",
      sounded: OKAY_MS + 4_600,
      sends: 1,
      given: 1,
    },
    { label: KANA, said: KANA, sounded: OKAY_MS + 1_591, sends: 0, given: 2 },
    { label: KANA, said: KANA, sounded: OKAY_MS + 3_600, sends: 1, given: 1 },
    // A minus left out makes another amount.
    {
      label: "Adjust by -$500",
      said: "Adjust by $500",
      sounded: 4_000,
      sends: 0,
      given: 2,
    },
    {
      label: "Adjust by -$500",
      said: "Adjust by minus five hundred dollars",
      sounded: 4_000,
      sends: 1,
      given: 1,
    },
    // A minus by its own sign, by an en dash, and with a space after "by".
    // And a bound in front of an amount.
    ...[
      { label: "Adjust by − $500", said: "Adjust by $500" },
      { label: "Set offset to –5", said: "Set offset to 5" },
      { label: "Adjust by - $500", said: "Adjust by $500" },
      { label: "Adjust by – $500", said: "Adjust by $500" },
      { label: "Offset: – 5", said: "Offset: 5" },
      { label: "Orders > $1,000", said: "Orders one thousand dollars" },
    ].map((row) => ({ ...row, sounded: 4_000, sends: 0, given: 2 })),
    {
      label: "10–20 seats",
      said: "10 to 20 seats",
      sounded: 4_000,
      sends: 1,
      given: 1,
    },
    // Capitals said as a word: 14 letters at the usual 67.5 ms, and 15.
    {
      label: "DEV",
      said: "DEV",
      sounded: OKAY_MS + 945,
      sends: 1,
      given: 1,
    },
    {
      label: "JSON",
      said: "JSON",
      sounded: OKAY_MS + 1_013,
      sends: 1,
      given: 1,
    },
    // A picture has no sound.
    {
      label: "✅ Approve",
      said: "Approve",
      sounded: 2_000,
      sends: 1,
      given: 1,
    },
  ])(
    "takes a yes to $label heard as $said with $sounded ms of sound: $sends",
    async ({ label, said, sounded, sends, given }) => {
      const readBack = `${label}. Is that right?`;
      await raise([fieldCard("Where", [label, "Staging"])]);
      hearVoiceWithLevelDetection();
      await hear();
      await answer("the first", picked(["1"], null, false));
      await soon();
      expect(appendedTexts().at(-1)).toBe(readBack);

      await saysThenYes(`${said}. Is that right?`, sounded);

      expect(cardActions(bot())).toHaveLength(sends);
      expect(timesGiven(readBack)).toBe(given);
    },
  );

  const PATH = "src/lib/voice/call.ts";
  const PATH_EDIT = {
    description: `Edit ${PATH}`,
    written: PATH,
    said: "src slash lib slash voice slash call dot ts",
  };

  it.each([
    { ...PATH_EDIT, sounded: OKAY_MS + 1_962, sends: 0, given: 2 },
    { ...PATH_EDIT, sounded: OKAY_MS + 5_700, sends: 1, given: 1 },
    // Initials take longer to say than a word of as many letters.
    ...[
      { description: "Delete the API key", short: 1_665, whole: 2_600 },
      { description: "Call the AWS IAM API", short: 1_720, whole: 3_500 },
      { description: "Rotate the api key", short: 1_665, whole: 2_600 },
      { description: "Rotate the OIDC key", short: 1_710, whole: 2_700 },
    ].flatMap(({ description, short, whole }) => {
      const inFull = { description, written: "API", said: "API" };
      return [
        { ...inFull, sounded: OKAY_MS + short, sends: 0, given: 2 },
        { ...inFull, sounded: OKAY_MS + whole, sends: 1, given: 1 },
      ];
    }),
    // A bound left out.
    ...["$500", "US$500"].map((amount) => ({
      description: `Auto-approve refunds < ${amount}`,
      written: `< ${amount}`,
      said: amount,
      sounded: 4_000,
      sends: 0,
      given: 2,
    })),
    // Capitals said as a word: 30 letters at the usual 67.5 ms, and 32.
    ...[
      { description: "DROP TABLE USERS", sounded: OKAY_MS + 2_025 },
      { description: "Parse the JSON file", sounded: OKAY_MS + 2_160 },
    ].map(({ description, sounded }) => ({
      description,
      written: description,
      said: description,
      sounded,
      sends: 1,
      given: 1,
    })),
    {
      description: "Push with --force",
      written: "--force",
      said: "force",
      sounded: 4_000,
      sends: 1,
      given: 1,
    },
  ])(
    "takes a yes to an approval to $description, said with $said and $sounded ms of sound: $sends",
    async ({ description, written, said, sounded, sends, given }) => {
      // Not a shell's: nothing is said of a command behind the description.
      await raiseApproval({
        ...toolCall("approval-1", description, ""),
        toolName: "editor",
      });
      await hear();
      await answer("allow it", { outcome: "decision", decision: "allow" });
      await soon();
      const readBack = `Allow: ${description}. Is that right?`;
      expect(appendedTexts().at(-1)).toBe(readBack);

      await saysThenYes(readBack.replace(written, said), sounded);

      expect(cardActions(bot())).toHaveLength(sends);
      expect(timesGiven(readBack)).toBe(given);
    },
  );

  // The numbers of the options add 12 letters to the list's 65: at 53 ms each,
  // 4,081 ms of sound and not 3,445.
  it.each([
    { sounded: 3_750, sends: 0, given: 2 },
    { sounded: 5_500, sends: 1, given: 1 },
  ])(
    "takes an exact answer to a list read with $sounded ms of sound: $sends",
    async ({ sounded, sends, given }) => {
      await raise([
        fieldCard("Which", ["Development", "Staging", "Production"]),
      ]);
      await soon();
      const reading = appendedTexts().at(-1) ?? "";
      remoteSpeaking(true);
      voiceSays(reading);
      await advance(sounded + 500);
      remoteSpeaking(false);
      await advance(4_000);
      expect(timesGiven(reading)).toBe(given);

      await answer("number two", picked(["2"], null, true));
      await soon();

      expect(cardActions(bot())).toHaveLength(sends);
    },
  );

  it("is asked again where the voice takes its answer back after the question", async () => {
    await raise([fieldCard("Where", ["Production", "Staging"])]);
    await hear();
    await answer("the first", picked(["1"], null, false));
    await soon();
    const readBack = "Production. Is that right?";

    await saysThenYes(`${readBack} Sorry, I mean Staging.`, 5_000);

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(timesGiven(readBack)).toBe(2);
  });

  /**
   * The route decides about the question while a line that asks for it again is
   * said, so the read-back is handed over in a pause of that line.
   */
  it.each([
    { pause: 590, whose: "the line before", sends: 0 },
    { pause: 1_300, whose: "its own", sends: 1 },
  ])(
    "takes sound that begins $pause ms after the line before as $whose: $sends",
    async ({ pause, sends }) => {
      await raise([fieldCard("Which", ["A", "B"])]);
      await hear();
      let decide: () => void = () => undefined;
      world().answer.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            decide = () =>
              resolve({ kind: "ok", answer: picked(["2"], null, false) });
          }),
      );
      await say("the second");
      botSays(bot(), "m1", "I didn't get that. Can you say it again?");
      await soon();
      const before = appendedTexts().at(-1) ?? "";
      remoteSpeaking(true);
      voiceSays(before);
      await advance(1_660 + 500);
      decide();
      await advance(0);
      remoteSpeaking(false);
      await advance(pause - 500);
      const readBack = "B. Is that right?";
      expect(appendedTexts().at(-1)).toBe(readBack);

      remoteSpeaking(true);
      voiceSays(readBack);
      await advance(890 + 500);
      remoteSpeaking(false);
      await advance(4_000);
      await answer("yes", YES);
      await soon();

      expect(cardActions(bot())).toHaveLength(sends);
    },
  );
});

describe("asking to hear it again", () => {
  it("reads the whole card again for its choices, without asking the route", async () => {
    await raise([question("r1")]);
    await hear();

    await say("What are my choices?");

    expect(await hear()).toBe(questionReading("r1"));
    expect(world().answer).not.toHaveBeenCalled();
  });

  it("repeats a read-back that waits, and takes the yes to it", async () => {
    await awaitingOptionB();

    await say("say that again");
    expect(await hear()).toBe(OPTION_B);
    expect(world().answer).toHaveBeenCalledTimes(1);
    await answer("yes", YES);

    expect(cardActions(bot())).toMatchObject([{ kind: "requestAnswer" }]);
  });

  it("reads the card again over a read-back when its options are asked for, and takes the next words as its answer", async () => {
    await awaitingOptionB();

    await say("what are my options");
    expect(await hear()).toBe(questionReading("r1"));
    await answer("number one", picked(["1"], null, true));

    expect(cardActions(bot())).toMatchObject([{ kind: "requestAnswer" }]);
  });

  it("reads back an exact answer begun while the card was read a second time", async () => {
    await raise([question("r1")]);
    await hear();
    await say("say that again");
    await soon();

    speak("number ");
    await voiceReads(questionReading("r1"));
    await quiet();
    speak("two");
    routes(picked(["2"], null, true));
    voiceSays("Okay.");
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(appendedTexts().at(-1)).toBe(OPTION_B);
  });

  it("reads back an exact answer begun while the choices were read again after a no", async () => {
    await awaitingOptionB();
    await say("no");
    await soon();
    const choices = appendedTexts().at(-1) ?? "";

    // Begun before the voice had said them.
    speak("number two");
    await voiceReads(choices);
    await quiet();
    routes(picked(["2"], null, true));
    voiceSays("Okay.");
    await soon();

    expect(choices).toBe(
      "The choices are: 1. Option A, recommended; 2. Option B. Which one?",
    );
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(appendedTexts().at(-1)).toBe(OPTION_B);
  });

  it("takes no yes to a read-back asked for again and not yet given again", async () => {
    await awaitingOptionB();

    await answer("again", { outcome: "repeat" });
    await answer("yes", YES);

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });
});

describe("what a card does not take for a yes, a no or a choice", () => {
  it("routes a no said over the read-back, and gives it to the bot when the route says so", async () => {
    await raiseApproval(MIGRATION);
    await hear();
    await answer("let it run", { outcome: "decision", decision: "allow" });
    await soon();
    routes({ outcome: "other" });

    speak("no");
    await voiceReads(MIGRATION_READ_BACK);
    await quiet();
    voiceSays("Okay.");
    await utteranceCloses();

    expect(world().answer.mock.calls.at(-1)?.[2]).toMatchObject({
      card: { kind: "confirm" },
      said: "no",
    });
    expect(sentTexts(bot())).toEqual(["no"]);
  });

  it("reads the whole card again for words it cannot place, said before the reading was over", async () => {
    await raise([question("r1")]);
    await soon();

    await answer("mm", { outcome: "unclear" });
    await quiet();

    expect(appendedTexts().at(-1)).toBe(
      `I didn't get that. ${questionReading("r1")}`,
    );
  });

  it.each([
    { part: "label", card: fieldCard("\u2014", ["Staging", "Production"]) },
    { part: "option", card: fieldCard("Where", ["Staging", "\u2014"]) },
  ])(
    "only announces a question whose $part has nothing to say",
    async ({ card }) => {
      await raise([card]);

      expect(await hear()).toBe("There's a question for you on screen.");
    },
  );
});

describe("the hold line while the route thinks", () => {
  async function answerSlowly(ms: number): Promise<void> {
    await raise([question("r1")]);
    await hear();
    routesAfter(ms, picked(["2"], null, false));
    await say("the other one");
  }

  it("is said once when the route takes long, before the read-back", async () => {
    await answerSlowly(5_000);

    await advance(5_000);
    voiceSays(CALL_HOLD_LINE);
    await soon();

    expect(appendedTexts().slice(1)).toEqual([CALL_HOLD_LINE, OPTION_B]);
  });

  it("is not said when the route answers soon", async () => {
    await answerSlowly(1_000);

    await advance(5_000);

    expect(appendedTexts().slice(1)).toEqual([OPTION_B]);
  });

  it("is not said once the call has ended, nor on the next one", async () => {
    await answerSlowly(5_000);
    await endCall();
    await advance(10_000);

    expect(appendedTexts()).not.toContain(CALL_HOLD_LINE);
    await dialLive(CALL);
    await hear();

    expectSpoken([questionReading("r1")]);
  });

  it("is not said of a chat gone for good, and the words stay as Not sent", async () => {
    await answerSlowly(5_000);

    closeForGood(bot());
    await advance(10_000);
    await voiceReads(appendedTexts().at(-1) ?? "");
    await quiet();

    expect(appendedTexts()).not.toContain(CALL_HOLD_LINE);
    const kept = Object.values(useUnsentMessageStore.getState().messages);
    expect(kept).toMatchObject([{ spoken: true }]);
    expect(JSON.stringify(kept[0].content)).toContain("the other one");
  });

  it("is said for words that wait for the chat while a card is open", async () => {
    await raise([question("r1")]);
    await hear();
    disconnect(bot());

    await answer("check the logs", { outcome: "other" });
    await advance(5_000);

    expect(appendedTexts()).toContain(CALL_HOLD_LINE);
    expect(world().answer).not.toHaveBeenCalled();
  });
});

describe("a long answer in the person's own words", () => {
  const SENTENCE =
    "We should move the launch to the second week of January, after the team has had a full week to test,";
  const LONG = `${SENTENCE} ${"and then tell everyone, ".repeat(9)}thanks`;
  const JAPANESE = "来週の月曜日まで発表を延期してください。";
  const HALF = "a".repeat(50);

  it.each([
    {
      name: "over 300 characters",
      text: LONG,
      readBack: `${SENTENCE.slice(0, -1)}, and so on, for about 60 words. Is that right?`,
    },
    {
      name: "in a script without spaces",
      text: JAPANESE.repeat(20),
      readBack: `${JAPANESE.repeat(5)}, and so on, for about 400 characters. Is that right?`,
    },
    {
      name: "with its only space halfway to the cut",
      text: `${HALF} ${"b".repeat(300)}`,
      readBack: `${HALF} ${"b".repeat(49)}, and so on, for about 350 characters. Is that right?`,
    },
    {
      name: "with its only space past halfway to the cut",
      text: `${HALF}a ${"b".repeat(300)}`,
      readBack: `${HALF}a, and so on, for about 350 characters. Is that right?`,
    },
    {
      name: "of exactly 300 characters",
      text: `${HALF} ${"b".repeat(249)}`,
      readBack: `${HALF} ${"b".repeat(249)}. Is that right?`,
    },
  ])("reads one $name back, and sends it whole", async ({ text, readBack }) => {
    await raise([fieldCard("Notes", [])]);
    await hear();

    await answer(text, picked([], text, false));
    expect(await hear()).toBe(readBack);
    await answer("yes", YES);

    expect(JSON.stringify(cardActions(bot()))).toContain(text);
  });

  it("is not taken when it has nothing to say", async () => {
    await raise([fieldCard("Notes", [])]);
    await hear();

    await answer("write + there", picked([], "+", false));

    expect(await hear()).toContain("I didn't get that.");
  });

  it("cuts a long label without a space at the limit", async () => {
    await raise([fieldCard("a".repeat(320), [])]);

    const reading = await hear();

    expect(
      reading.startsWith(`${"a".repeat(300)}. ${MORE_ON_SCREEN_LINE}`),
    ).toBe(true);
  });
});

describe("a card's reading cut off by a lost voice connection", () => {
  it.each([
    {
      card: "a question",
      raised: () => raise([question("r1")]),
      words: "number one",
      outcome: picked(["1"], null, true),
      asks: "Option A. Is that right?",
    },
    {
      card: "a permission",
      raised: () => raiseApproval(MIGRATION),
      words: "yes",
      outcome: { outcome: "decision", decision: "allow" } as const,
      asks: MIGRATION_READ_BACK,
    },
  ])(
    "reads $card again whole, and takes no $words before that reading ends",
    async ({ raised, words, outcome, asks }) => {
      await raised();
      await soon();
      const whole = appendedTexts()[0];
      hearVoiceWithLevelDetection();
      remoteSpeaking(true);
      voiceSays(whole.slice(0, 12));

      act(() => events().onClosed("connection"));
      await soon();
      expect(appendedTexts()).toEqual([whole]);
      await answer(words, outcome);
      await soon();

      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      await voiceReads(whole);
      await soon();
      expect(appendedTexts().at(-1)).toBe(asks);
    },
  );
});

describe("words for the bot said over a question's reading", () => {
  it("go to the bot, and the question is read again whole and then answered", async () => {
    await raise([question("r1")]);
    await soon();
    const whole = appendedTexts()[0];
    hearVoiceWithLevelDetection();
    remoteSpeaking(true);
    voiceSays(whole.slice(0, 12));

    routes({ outcome: "other" });
    await say("what is the nightly build doing?");
    remoteSpeaking(false);
    await soon();

    expect(sentTexts(bot())).toEqual(["what is the nightly build doing?"]);
    expect(appendedTexts()).toEqual([whole, whole]);
    await voiceReads(whole);
    await soon();
    await answer("number one", picked(["1"], null, true));
    expect(cardActions(bot())).toHaveLength(1);
  });
});
