import {
  CALL,
  appendedTexts,
  botSays,
  cardActions,
  chat,
  events,
  hearVoiceWithLevelDetection,
  remoteSpeaking,
  settle,
  setUpCall,
  speak,
  tearDownCall,
  voiceSays,
} from "./call-controller-harness";
import {
  bot,
  holdRequests,
  picked,
  question,
  questionReading,
  routes,
} from "./call-controller-cards-support";
import {
  QUIET,
  SPEECH,
  dialHearing,
  hearLevels,
  installMicrophone,
  readAloud,
} from "./call-controller-microphone-support";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LATE_WORD_WAIT_MS } from "@/lib/voice/utterance-boundary";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const REPLY = "Deploy finished";
const NEXT = "Tests passed";
const SHORT = "Done.";

beforeEach(async () => {
  await setUpCall();
  installMicrophone();
});
afterEach(tearDownCall);

function reply(id: string, text: string): void {
  botSays(chat(CALL.chatId), id, text);
}

function inputActiveUntil(): number | null {
  return useVoiceSessionStore.getState().activity.inputActiveUntil;
}

function speakingOn(ms: number): Promise<void> {
  return hearLevels(SPEECH, ms);
}

/**
 * The voice says {@link SHORT}, or its owed line, in 800 ms, `pass` giving the
 * microphone's levels meanwhile.
 */
async function sayShortly(
  line: string,
  pass: () => Promise<void>,
): Promise<void> {
  remoteSpeaking(true);
  voiceSays(line);
  await pass();
  remoteSpeaking(false);
}

/**
 * Hands nothing over until the person has been quiet for 1.2 s, counted from
 * their last loud level, which the case has just given.
 */
async function expectHandedOverAfterTheQuiet(
  before: ReadonlyArray<string>,
  line: string,
): Promise<void> {
  await hearLevels(QUIET, 1_100);
  expect(appendedTexts()).toEqual(before);

  await hearLevels(QUIET, 100);
  expect(appendedTexts()).toEqual([...before, line]);
}

/** {@link REPLY} held for 2 s, the quiet that ends the hold included, and read. */
async function holdAndReadReply(): Promise<void> {
  await dialHearing();
  await speakingOn(200);
  reply("one", REPLY);
  await speakingOn(800);
  await expectHandedOverAfterTheQuiet([], REPLY);
  await readAloud(REPLY, (ms) => hearLevels(QUIET, ms));
}

/**
 * The person speaks as the voice ends {@link REPLY}: it counts as said, and a
 * line is owed for their words.
 */
async function readAsThePersonCutsIn(): Promise<void> {
  await readAloud(REPLY, async (ms) => {
    await hearLevels(QUIET, ms);
    speak("Wait, stop.");
  });
}

/** Up to when the owed line is due, 3 s after the word, with a sound on by then. */
async function soundAsTheLineComesDue(): Promise<void> {
  await hearLevels(QUIET, 2_700);
  await speakingOn(300);
}

/** The connection is lost, and the new session's voice is watched. */
async function loseTheConnection(): Promise<void> {
  act(() => events().onClosed("connection"));
  await settle();
  hearVoiceWithLevelDetection();
}

describe("what waits while the microphone hears the person", () => {
  it("holds a bot's reply until the person has been quiet for 1.2 s", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await speakingOn(800);
    expect(appendedTexts()).toEqual([]);

    await expectHandedOverAfterTheQuiet([], REPLY);
  });

  it("holds a card's reading until the person has been quiet for 1.2 s", async () => {
    await dialHearing();
    await speakingOn(200);
    holdRequests([question("r1")]);
    await speakingOn(800);
    expect(appendedTexts()).toEqual([]);

    await expectHandedOverAfterTheQuiet([], questionReading("r1"));
  });

  it("holds the owed line that comes due while the person sounds", async () => {
    await dialHearing();
    reply("one", REPLY);
    voiceSays("Deploy");
    speak("Wait, stop.");
    await hearLevels(QUIET, 2_500);
    await speakingOn(500);
    expect(appendedTexts()).toEqual([REPLY]);

    await expectHandedOverAfterTheQuiet([REPLY], "Okay.");
  });

  it.each([
    { sound: "a single loud level, as a key press is", ms: 100, held: false },
    { sound: "two loud levels in a row", ms: 200, held: true },
  ])("takes $sound as a sound: $held", async ({ ms, held }) => {
    await dialHearing();
    await speakingOn(ms);

    reply("one", REPLY);

    expect(appendedTexts()).toEqual(held ? [] : [REPLY]);
  });

  it("gives up on a steady sound without a word within 3.4 s, and holds nothing for it after", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await speakingOn(3_300);
    expect(appendedTexts()).toEqual([]);
    await speakingOn(100);
    expect(appendedTexts()).toEqual([REPLY]);

    await readAloud(REPLY, speakingOn);
    await speakingOn(3_000);
    reply("two", NEXT);

    expect(appendedTexts()).toEqual([REPLY, NEXT]);
  });

  // The new sound's first loud level is not a sound yet, so it is the tenth
  // level of the quiet as the watch reports it.
  it.each([
    { quietMs: 800, held: false },
    { quietMs: 900, held: true },
  ])(
    "holds for a sound that begins $quietMs ms of quiet after a steady one was given up on: $held",
    async ({ quietMs, held }) => {
      await dialHearing();
      await speakingOn(4_000);
      await hearLevels(QUIET, quietMs);
      await speakingOn(200);

      reply("one", REPLY);

      expect(appendedTexts()).toEqual(held ? [] : [REPLY]);
    },
  );

  it("counts a steady sound again from a word transcribed after it was given up on", async () => {
    await dialHearing();
    await speakingOn(4_000);
    speak("and");
    await speakingOn(1_300);

    reply("one", REPLY);

    await speakingOn(2_000);
    expect(appendedTexts()).toEqual([]);
    await speakingOn(100);
    expect(appendedTexts()).toEqual([REPLY]);
  });

  it("holds no reply for more than 3.4 s in all, over several sounds", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", SHORT);
    reply("two", NEXT);
    await speakingOn(200);
    await hearLevels(QUIET, 400);
    await speakingOn(200);
    // The quiet lets the first reply go, 2 s after both were queued.
    await expectHandedOverAfterTheQuiet([], SHORT);

    // The second sound begins under the voice and counts from its end.
    await sayShortly(SHORT, async () => {
      await hearLevels(QUIET, 600);
      await speakingOn(200);
    });
    await speakingOn(1_300);
    expect(appendedTexts()).toEqual([SHORT]);
    await speakingOn(100);

    expect(appendedTexts()).toEqual([SHORT, NEXT]);
  });

  it("gives a queued reply no more time for a word", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await speakingOn(1_800);
    speak("and");
    // 1.8 s held before the word, its 1.2 s, then the 1.6 s that were left.
    await speakingOn(2_700);
    expect(appendedTexts()).toEqual([]);

    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY]);
  });

  it("ends a hold that is going on 4.9 s after the reply was first held", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await speakingOn(1_000);
    speak("and");
    await speakingOn(1_500);
    speak(" then");
    await speakingOn(2_300);
    expect(appendedTexts()).toEqual([]);

    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY]);
  });

  it("gives a reply once, after the word its 4.9 s passed in, while a television talks", async () => {
    const wordsEveryTwoSeconds = async (count: number): Promise<void> => {
      for (let word = 0; word < count; word += 1) {
        speak(" news");
        await speakingOn(2_000);
      }
    };
    await dialHearing();
    await speakingOn(200);
    reply("one", SHORT);
    await speakingOn(600);
    await wordsEveryTwoSeconds(2);
    speak(" news");
    // The third word came 4.6 s after the reply was first held.
    await speakingOn(1_100);
    expect(appendedTexts()).toEqual([]);
    await speakingOn(100);
    expect(appendedTexts()).toEqual([SHORT]);

    await sayShortly(SHORT, () => speakingOn(800));
    await wordsEveryTwoSeconds(27);

    expect(appendedTexts()).toEqual([SHORT]);
  });

  it("stops holding the owed line once the reply behind it has waited 3.4 s in all", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    reply("two", NEXT);
    await speakingOn(800);
    // Both waited 2 s; the first goes, and the second stays queued.
    await expectHandedOverAfterTheQuiet([], REPLY);
    await readAsThePersonCutsIn();
    await soundAsTheLineComesDue();
    await speakingOn(1_300);
    expect(appendedTexts()).toEqual([REPLY]);

    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY, "Okay."]);
    await sayShortly("Okay.", () => speakingOn(800));
    await speakingOn(100);
    expect(appendedTexts()).toEqual([REPLY, "Okay.", NEXT]);
  });

  it("gives the owed line once while a television talks, 4.9 s after it first waited", async () => {
    const wordsApart = async (count: number): Promise<void> => {
      for (let word = 0; word < count; word += 1) {
        speak(" news");
        await speakingOn(3_300);
      }
    };
    await dialHearing();
    reply("one", REPLY);
    await readAsThePersonCutsIn();
    // The line first waits 3 s after the word, so its 4.9 s are over at 7.9 s.
    await speakingOn(3_300);
    await wordsApart(1);
    speak(" news");
    await speakingOn(2_900);
    expect(appendedTexts()).toEqual([REPLY]);
    await speakingOn(100);
    expect(appendedTexts()).toEqual([REPLY, "Okay."]);

    await sayShortly("Okay.", () => speakingOn(800));
    await wordsApart(16);

    expect(appendedTexts()).toEqual([REPLY, "Okay."]);
  });

  it("starts a waiting reply's 4.9 s anew when another is handed over", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    reply("two", NEXT);
    await speakingOn(200);
    // While the words hold, nothing adds to what the two have waited.
    speak("and");
    await speakingOn(1_000);
    speak(" then");
    await speakingOn(1_000);
    await expectHandedOverAfterTheQuiet([], REPLY);

    // The voice ends 5.3 s after both first waited, as the person sounds again.
    await readAloud(REPLY, async (ms) => {
      await hearLevels(QUIET, ms - 200);
      await speakingOn(200);
    });
    await speakingOn(500);
    expect(appendedTexts()).toEqual([REPLY]);

    await expectHandedOverAfterTheQuiet([REPLY], NEXT);
  });

  it("gives a reply that goes again its 4.9 s anew", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await expectHandedOverAfterTheQuiet([], REPLY);
    // The voice says nothing of it, so it is due again 8 s after it went.
    await hearLevels(QUIET, 7_500);

    await speakingOn(1_000);
    expect(appendedTexts()).toEqual([REPLY]);
    await expectHandedOverAfterTheQuiet([REPLY], REPLY);

    await readAloud(REPLY, (ms) => hearLevels(QUIET, ms));
    await hearLevels(QUIET, 20_000);
    expect(appendedTexts()).toEqual([REPLY, REPLY]);
  });

  it("forgets how long ago the owed line first waited once it goes out", async () => {
    await dialHearing();
    reply("one", REPLY);
    await readAsThePersonCutsIn();
    await soundAsTheLineComesDue();
    await speakingOn(500);
    await expectHandedOverAfterTheQuiet([REPLY], "Okay.");
    await hearLevels(QUIET, 2_000);

    // Lost before the voice said it, so the new one is owed it.
    await loseTheConnection();
    await speakingOn(1_600);
    expect(appendedTexts()).toEqual([]);

    await expectHandedOverAfterTheQuiet([], "Okay.");
  });

  it("forgets how long ago the owed line first waited once no line is owed", async () => {
    await dialHearing();
    reply("one", REPLY);
    await readAsThePersonCutsIn();
    await soundAsTheLineComesDue();
    await speakingOn(500);
    // The voice's own line closes their words, and they sound on.
    voiceSays("Okay.");
    await speakingOn(2_400);
    speak("And another thing.");
    await hearLevels(QUIET, 1_000);
    expect(appendedTexts()).toEqual([REPLY]);

    await loseTheConnection();
    await speakingOn(2_200);
    expect(appendedTexts()).toEqual([]);

    await expectHandedOverAfterTheQuiet([], "Okay.");
  });

  it("gives a later reply its own 3.4 s, whatever earlier ones waited", async () => {
    await holdAndReadReply();
    await hearLevels(QUIET, 1_100);
    await speakingOn(200);
    reply("two", NEXT);
    await speakingOn(3_300);
    expect(appendedTexts()).toEqual([REPLY]);

    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY, NEXT]);
  });

  it("counts the owed line's limit from the person's last word", async () => {
    await holdAndReadReply();
    reply("two", NEXT);
    voiceSays("Tests");
    speak("Wait, stop.");
    await hearLevels(QUIET, 2_700);
    // The line is due 3 s after the word, and is held for 2 s from then.
    await speakingOn(2_300);
    expect(appendedTexts()).toEqual([REPLY, NEXT]);

    await expectHandedOverAfterTheQuiet([REPLY, NEXT], "Okay.");
  });

  it("holds the owed line for 3.4 s in all, over two holds", async () => {
    await dialHearing();
    reply("one", REPLY);
    await readAsThePersonCutsIn();
    await soundAsTheLineComesDue();
    // Held for 1.5 s once it is due.
    await speakingOn(1_500);
    // The voice's sound ends the hold, and the person's counts anew after it.
    remoteSpeaking(true);
    await speakingOn(300);
    remoteSpeaking(false);
    await speakingOn(1_800);
    expect(appendedTexts()).toEqual([REPLY]);

    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY, "Okay."]);
  });

  it("gives a card that came during the hold first, and the reply after it, once each", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await speakingOn(500);
    holdRequests([question("r1")]);
    await speakingOn(300);
    expect(appendedTexts()).toEqual([]);
    const card = questionReading("r1");
    await expectHandedOverAfterTheQuiet([], card);

    await readAloud(card, (ms) => hearLevels(QUIET, ms));
    await hearLevels(QUIET, 1_000);

    expect(appendedTexts()).toEqual([card, REPLY]);
    await readAloud(REPLY, (ms) => hearLevels(QUIET, ms));
    await hearLevels(QUIET, 20_000);
    expect(appendedTexts()).toEqual([card, REPLY]);
  });

  it("does not hold a reply for the voice's own sound in the microphone", async () => {
    await dialHearing();
    remoteSpeaking(true);
    await speakingOn(1_000);
    reply("one", REPLY);
    // The voice's level is reported quiet half a second after its sound ends.
    await hearLevels(QUIET, 500);
    expect(appendedTexts()).toEqual([]);

    remoteSpeaking(false);

    expect(appendedTexts()).toEqual([REPLY]);
  });

  it("holds a reply for the person's sound that goes on after the voice has ended", async () => {
    await dialHearing();
    remoteSpeaking(true);
    await speakingOn(1_000);
    reply("one", REPLY);

    remoteSpeaking(false);
    await speakingOn(500);

    expect(appendedTexts()).toEqual([]);
    await expectHandedOverAfterTheQuiet([], REPLY);
  });

  it("shows the person as speaking until they have been quiet for 1.2 s", async () => {
    await dialHearing();
    expect(inputActiveUntil()).toBeNull();
    await speakingOn(500);
    expect(inputActiveUntil()).not.toBeNull();

    await hearLevels(QUIET, 1_100);
    expect(inputActiveUntil()).not.toBeNull();
    await hearLevels(QUIET, 100);
    expect(inputActiveUntil()).toBeNull();
  });

  it("stops showing the person as speaking for a steady sound at its limit", async () => {
    await dialHearing();
    await speakingOn(3_500);
    expect(inputActiveUntil()).not.toBeNull();

    await speakingOn(100);
    expect(inputActiveUntil()).toBeNull();
    await speakingOn(2_000);
    expect(inputActiveUntil()).toBeNull();
  });

  it("takes the answer to a card read through while a wordless sound went on", async () => {
    await dialHearing();
    holdRequests([question("r1")]);
    const reading = questionReading("r1");
    expect(appendedTexts()).toEqual([reading]);
    await readAloud(reading, speakingOn);
    await speakingOn(20_000);
    routes(picked(["1"], null, true));
    speak("number one");
    voiceSays("Okay.");
    expect(cardActions(bot())).toEqual([]);

    await speakingOn(LATE_WORD_WAIT_MS);

    expect(cardActions(bot())).toMatchObject([
      { kind: "requestAnswer", requestId: "r1" },
    ]);
    expect(appendedTexts()).toEqual([reading]);
  });
});

describe("in a hidden window, whose timers run once a second", () => {
  let restore = (): void => undefined;

  beforeEach(() => {
    const timeout = window.setTimeout;
    const interval = window.setInterval;
    const inSeconds = (ms: number): number => Math.ceil(ms / 1_000) * 1_000;
    const replace = (name: string, value: unknown): void => {
      Object.defineProperty(window, name, {
        configurable: true,
        writable: true,
        value,
      });
    };
    replace("setTimeout", (run: () => void, ms: number) =>
      timeout(run, inSeconds(ms)),
    );
    replace("setInterval", (run: () => void, ms: number) =>
      interval(run, inSeconds(ms)),
    );
    restore = () => {
      replace("setTimeout", timeout);
      replace("setInterval", interval);
    };
  });
  afterEach(() => restore());

  it("holds a reply for a sound and still gives up on it within 3.4 s", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await speakingOn(3_300);
    expect(appendedTexts()).toEqual([]);

    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY]);
  });
});
