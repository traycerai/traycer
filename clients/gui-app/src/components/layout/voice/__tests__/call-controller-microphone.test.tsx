import {
  CALL,
  appendedTexts,
  botSays,
  cardActions,
  chat,
  remoteSpeaking,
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LATE_WORD_WAIT_MS } from "@/lib/voice/utterance-boundary";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const REPLY = "Deploy finished";
const NEXT = "Tests passed";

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
    reply("one", REPLY);
    reply("two", NEXT);
    await speakingOn(400);
    await hearLevels(QUIET, 800);
    await speakingOn(800);
    // The quiet lets the first reply go, 3.2 s after both were queued.
    await expectHandedOverAfterTheQuiet([], REPLY);

    // The second sound begins under the voice and counts from its end.
    await readAloud(REPLY, async (ms) => {
      await hearLevels(QUIET, ms - 200);
      await speakingOn(200);
    });
    await speakingOn(100);
    expect(appendedTexts()).toEqual([REPLY]);
    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY, NEXT]);
  });

  it("starts the limit anew with each word, so a person who speaks on is not spoken over", async () => {
    await dialHearing();
    await speakingOn(200);
    reply("one", REPLY);
    await speakingOn(1_800);
    speak("and");
    await speakingOn(2_000);
    speak(" then");
    await speakingOn(2_000);
    speak(" the rest");
    await speakingOn(3_300);
    expect(appendedTexts()).toEqual([]);

    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY]);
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
