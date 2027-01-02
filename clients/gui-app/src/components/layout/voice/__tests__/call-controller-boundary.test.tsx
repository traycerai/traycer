import {
  CALL,
  advance,
  appendedTexts,
  botSays,
  chat,
  dial,
  dialLive,
  dialLiveExpiringIn,
  endCall,
  events,
  hearVoiceWithLevelDetection,
  okMint,
  remoteSpeaking,
  sentTexts,
  setUpCall,
  settle,
  speak,
  tearDownCall,
  untilQuiet,
  voiceSays,
  world,
} from "./call-controller-harness";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VoiceSessionMintFetchResult } from "@traycer-clients/shared/host-client/voice-sessions";

import {
  FIRST_HAND_OVER_DELAY_MS,
  REMINT_BEFORE_EXPIRY_MS,
} from "@/lib/voice/call";
import { OWED_LINE_QUIET_MS } from "@/lib/voice/scheduler";
import { LATE_WORD_WAIT_MS } from "@/lib/voice/utterance-boundary";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

type Step =
  | { readonly person: string }
  | { readonly voice: string }
  /** The bot says this to the person, and the voice is given it. */
  | { readonly reply: string }
  | { readonly wait: number }
  | { readonly speaking: boolean }
  | { readonly quiet: true };

const BUILD_AND_DEPLOY = "The build passed. The deployment is still running.";
const STILL_RUNNING = "The build passed and the deployment is still running.";
const LONG_REPLY = `The release summary starts with ${"deployment status remains healthy ".repeat(80)}and the rollout is complete.`;
const UNFINISHED = "end the call with the vendor tomorrow.";
/** The person goes on: the first word of a next utterance is never sooner after the line began. */
const GOES_ON: Step = { wait: 600 };
/** The voice was given a line to say after an interruption, and has not said it. */
const ASKED_LINE_UNSAID_MS = 10_000;

let replies = 0;

async function run(steps: ReadonlyArray<Step>): Promise<void> {
  for (const step of steps) {
    if ("person" in step) speak(step.person);
    else if ("voice" in step) voiceSays(step.voice);
    else if ("wait" in step) await advance(step.wait);
    else if ("speaking" in step) remoteSpeaking(step.speaking);
    else if ("quiet" in step) await untilQuiet();
    else {
      const given = appendedTexts().length;
      replies += 1;
      botSays(chat(CALL.chatId), `reply-${replies}`, step.reply);
      await settle();
      // The voice holds the reply before anything is read from it.
      expect(appendedTexts().length).toBeGreaterThan(given);
    }
    await settle();
  }
  // What the last line closes waits for the person's last word.
  await advance(LATE_WORD_WAIT_MS);
}

function sent(): ReadonlyArray<string> {
  return sentTexts(chat(CALL.chatId));
}

function phase(): string {
  return useVoiceSessionStore.getState().phase;
}

function openSpan(): string {
  return useVoiceSessionStore.getState().openSpan;
}

function mintNaming(
  id: string,
  lines: ReadonlyArray<string>,
): Promise<VoiceSessionMintFetchResult> {
  const minted = okMint(id);
  if (minted.kind !== "ok") throw new Error("expected a minted session");
  return Promise.resolve({
    ...minted,
    session: { ...minted.session, acknowledgementLines: [...lines] },
  });
}

beforeEach(setUpCall);
afterEach(tearDownCall);

interface Boundary {
  readonly name: string;
  readonly steps: ReadonlyArray<Step>;
  readonly sent: ReadonlyArray<string>;
}

const STAYS_LIVE: ReadonlyArray<Boundary> = [
  {
    name: "a follow-up acknowledged 1.9 seconds after the last acknowledgement",
    steps: [
      { person: "First request." },
      { voice: "Okay." },
      { wait: 800 },
      { person: "Cancel" },
      { wait: 200 },
      { person: " that." },
      { wait: 900 },
      { voice: "Okay." },
    ],
    sent: ["First request.", "Cancel that."],
  },
  {
    name: "a second line inside the wait, before the last words",
    steps: [
      { person: "Ship the release" },
      { voice: "Okay." },
      { wait: 100 },
      { voice: " Got it." },
      { wait: 200 },
      { person: " only if CI passes" },
    ],
    sent: ["Ship the release only if CI passes"],
  },
  {
    name: "two lines in one delta, before the last words",
    steps: [
      { person: "Ship the release" },
      { voice: "Okay. Got it." },
      { wait: 300 },
      { person: " only if CI passes" },
    ],
    sent: ["Ship the release only if CI passes"],
  },
  {
    name: "the person's words over a reply the voice is cut off in",
    steps: [
      { reply: "The release has passed checks and is ready to ship." },
      { voice: "The release has passed" },
      { person: "Cancel the release" },
      { voice: "Okay." },
    ],
    sent: ["Cancel the release"],
  },
  {
    name: "unfinished words between two sentences of a reply",
    steps: [
      { reply: BUILD_AND_DEPLOY },
      { voice: "The build passed." },
      { person: "end the call" },
      { voice: " The deployment is still running." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "a reply's closing mark arriving during unfinished words",
    steps: [
      { reply: "The build passed." },
      { voice: "The build passed" },
      { person: "end the call" },
      { voice: "." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "an acknowledgement whose start equals the last reply",
    steps: [
      { reply: "One." },
      { voice: "One." },
      { quiet: true },
      { person: "First request." },
      { voice: "One" },
      GOES_ON,
      { person: "Actually cancel" },
      { voice: " moment." },
      { person: " the release." },
      { voice: "Okay." },
    ],
    sent: ["First request.", "Actually cancel the release."],
  },
  {
    name: "words that interrupt the first chunk of a long reply",
    steps: [
      { reply: LONG_REPLY },
      { voice: "The release summary starts with" },
      { person: "Cancel the rollout." },
      { voice: "Okay." },
    ],
    sent: ["Cancel the rollout."],
  },
  {
    name: "an acknowledgement between two replies being read",
    steps: [
      { reply: "The deploy finished." },
      { voice: "The deploy finished." },
      { quiet: true },
      { reply: BUILD_AND_DEPLOY },
      { person: "Cancel that" },
      { voice: "Okay." },
      { voice: "The build passed." },
      GOES_ON,
      { person: "end the call" },
      { voice: " The deployment is still running." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: ["Cancel that", UNFINISHED],
  },
  {
    name: "an acknowledgement that shares the pending reply's start",
    steps: [
      { reply: "One deployment is still running." },
      { person: "First request." },
      { voice: "One" },
      GOES_ON,
      { person: "end the call" },
      { voice: " moment." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: ["First request.", UNFINISHED],
  },
  {
    name: "an acknowledgement's tail running into a reading",
    steps: [
      { reply: BUILD_AND_DEPLOY },
      { person: "First request." },
      { voice: "One" },
      { voice: " moment. The build passed." },
      GOES_ON,
      { person: "end the call" },
      { voice: " The deployment is still running." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: ["First request.", UNFINISHED],
  },
  {
    name: "the first words of a reading over unfinished words",
    steps: [
      { reply: "The build passed." },
      { wait: 500 },
      { person: "end the call" },
      { wait: 100 },
      { voice: "The build" },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "a reply that is itself an acknowledgement, read over unfinished words",
    steps: [
      { reply: "One moment." },
      { voice: "One" },
      { person: "end the call" },
      { voice: " moment." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "a whole reply read after unfinished words began",
    steps: [
      { reply: "The build passed." },
      { person: "end the call" },
      { voice: "The build passed." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "a reply's paragraphs read with other spacing than given",
    steps: [
      { reply: "The build passed.\n\nThe deployment is running." },
      { voice: "The build passed." },
      { person: "end the call" },
      { voice: " The deployment is running." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "a later reply starting with I, after an earlier partial reading",
    steps: [
      { reply: STILL_RUNNING },
      { voice: "The build passed" },
      { person: "end the call" },
      { quiet: true },
      { wait: ASKED_LINE_UNSAID_MS },
      { reply: "I will check the deployment." },
      { voice: "I will check the deployment." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "a later reply starting with a name, after an earlier partial reading",
    steps: [
      { reply: STILL_RUNNING },
      { voice: "The build passed" },
      { person: "end the call" },
      { quiet: true },
      { wait: ASKED_LINE_UNSAID_MS },
      { reply: "Maya will check the deployment." },
      { voice: "Maya will check the deployment." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "a capitalised acknowledgement after one word of a reading",
    steps: [
      { reply: STILL_RUNNING },
      { voice: "The" },
      { person: "Cancel it." },
      { voice: "Okay." },
    ],
    sent: ["Cancel it."],
  },
  {
    name: "a lowercase acknowledgement after several read words",
    steps: [
      { reply: STILL_RUNNING },
      { voice: "The build passed" },
      { person: "Cancel it." },
      { voice: " okay." },
    ],
    sent: ["Cancel it."],
  },
  {
    name: "two acknowledgements that the pending reply also holds",
    steps: [
      { reply: "Got it, the build passed." },
      { person: "First request." },
      { voice: "Got it." },
      { wait: 800 },
      { person: "Cancel that." },
      { voice: "Okay." },
    ],
    sent: ["First request.", "Cancel that."],
  },
  {
    name: "a lowercase start shared with the pending reply",
    steps: [
      { reply: "One deployment is still running." },
      { person: "First request." },
      { voice: "one" },
      GOES_ON,
      { person: "end the call" },
      { voice: " moment." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: ["First request.", UNFINISHED],
  },
  {
    name: "a capitalised continuation of a shared start",
    steps: [
      { reply: "One deployment is still running." },
      { person: "First request." },
      { voice: "One" },
      GOES_ON,
      { person: "Second request." },
      { voice: " Moment." },
      { voice: "Okay." },
    ],
    sent: ["First request.", "Second request."],
  },
  {
    name: "a decimal in a reading",
    steps: [
      { reply: "The ratio is 3.5 and I asked Maya to check it." },
      { person: "end the call" },
      { voice: "The ratio is 3.5" },
      { voice: " and I asked Maya to check it." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "names and I at the starts of a reading's chunks",
    steps: [
      { reply: "Maya and I have reviewed it. Ivan will deploy it." },
      { voice: "Maya and" },
      { person: "end the call" },
      { voice: " I have reviewed it." },
      { voice: " Ivan will deploy it." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ],
    sent: [UNFINISHED],
  },
  {
    name: "words begun during an acknowledgement, kept once across the next two",
    steps: [
      { person: "First request." },
      { voice: "One" },
      GOES_ON,
      { person: "Second" },
      { voice: " moment." },
      { person: " request." },
      { voice: "Okay. Got it." },
    ],
    sent: ["First request.", "Second request."],
  },
  {
    name: "a three-delta acknowledgement after a cut-off reading",
    steps: [
      { reply: "The deployment passed all checks." },
      { voice: "The deployment" },
      { person: "First request." },
      { voice: " O" },
      GOES_ON,
      { person: "end the call" },
      { voice: "ka" },
      { voice: "y." },
      { person: " with the vendor tomorrow." },
      { voice: "Got it." },
    ],
    sent: ["First request.", UNFINISHED],
  },
  {
    name: "an acknowledgement and a reading's start in one delta",
    steps: [
      { person: "First request." },
      { voice: "Okay. The deployment" },
      GOES_ON,
      { person: "end the call" },
      { voice: " passed all checks." },
      { person: " with the vendor tomorrow." },
      { voice: "One moment." },
    ],
    sent: ["First request.", UNFINISHED],
  },
  {
    name: "a line the transcription ends with another mark",
    steps: [{ person: "Cancel that." }, { voice: "Got it!" }],
    sent: ["Cancel that."],
  },
  {
    name: "a line the transcription ends with several marks",
    steps: [{ person: "Cancel that." }, { voice: "One moment..." }],
    sent: ["Cancel that."],
  },
  {
    name: "a line the transcription gives in lowercase",
    steps: [{ person: "Cancel that." }, { voice: "got it." }],
    sent: ["Cancel that."],
  },
  {
    // A known limit: the reading is one of the lines.
    name: "a reading of a reply that is exactly a line",
    steps: [{ reply: "Okay." }, { person: "Cancel that" }, { voice: "Okay." }],
    sent: ["Cancel that"],
  },
  {
    // A known limit: lowercase and unspaced, the line is not heard to start.
    name: "two utterances, the first acknowledged after an unspaced cut-off",
    steps: [
      { reply: "The deployment passed all checks." },
      { voice: "The deployment" },
      { person: "Cancel that. " },
      { voice: "okay." },
      { wait: 1_900 },
      { person: "Check the logs." },
      { voice: "Got it." },
    ],
    sent: ["Cancel that. Check the logs."],
  },
];

describe("the utterance boundary, told by the voice's own text", () => {
  it.each(STAYS_LIVE)("$name", async (boundary) => {
    await dialLive(CALL);

    await run(boundary.steps);
    await advance(10_000);

    expect(sent()).toEqual(boundary.sent);
    expect(phase()).toBe("live");
  });

  it.each([
    {
      name: "an end phrase acknowledged 1.9 seconds after the last acknowledgement",
      steps: [
        { person: "First request." },
        { voice: "Okay." },
        { wait: 800 },
        { person: "bye" },
        { wait: 1_100 },
        { voice: "Okay." },
      ],
      sent: ["First request."],
    },
    {
      name: "bye acknowledged in lowercase after an interrupted reading",
      steps: [
        { reply: STILL_RUNNING },
        { voice: "The build passed" },
        { person: "bye" },
        { voice: " okay." },
      ],
      sent: [],
    },
    {
      // A known limit: the reading's last words are a line.
      name: "an end phrase before a reading's last words that are a line",
      steps: [
        { reply: "I asked for the report and I got it." },
        { voice: "I asked for the report and I" },
        { person: "end the call" },
        { voice: " got it." },
      ],
      sent: [],
    },
    {
      // A known limit: the delta begins a word.
      name: "a line that begins a delta right after a reading's words",
      steps: [
        { reply: "I forgot it." },
        { voice: "I " },
        { person: "end the call" },
        { voice: "got it." },
      ],
      sent: [],
    },
  ] satisfies ReadonlyArray<Boundary>)(
    "ends the call on $name",
    async (boundary) => {
      await dialLive(CALL);

      await run(boundary.steps);

      expect(phase()).toBe("idle");
      expect(sent()).toEqual(boundary.sent);
    },
  );

  it.each([
    { words: "Ship the release.", audioLeads: true },
    { words: "No.", audioLeads: false },
  ])(
    "sends $words whatever the sound level says, the audio leading: $audioLeads",
    async ({ words, audioLeads }) => {
      await dialLive(CALL);
      hearVoiceWithLevelDetection();

      await run(
        audioLeads
          ? [
              { person: words },
              { wait: 1_000 },
              { speaking: true },
              { wait: 100 },
              { voice: "Okay." },
              { wait: 700 },
              { speaking: false },
            ]
          : [
              { speaking: true },
              { wait: 500 },
              { person: words },
              { wait: 400 },
              { voice: "Okay." },
              { wait: 100 },
              { speaking: false },
            ],
      );

      expect(sent()).toEqual([words]);
    },
  );

  it("does not close on an acknowledgement that begins inside a word of the reading", async () => {
    await dialLive(CALL);

    await run([
      { reply: "I forgot it." },
      { voice: "I for" },
      { person: "end the call" },
      { voice: "got it." },
    ]);

    expect(phase()).toBe("live");
    expect(sent()).toEqual([]);
    expect(openSpan()).toBe("end the call");
  });

  it("closes only on a line the mint named", async () => {
    world().mint.mockImplementation(() => mintNaming("vs1", ["Sure thing."]));
    await dialLive(CALL);

    await run([{ person: "Cancel the release." }, { voice: "Okay." }]);
    expect(sent()).toEqual([]);
    await run([{ voice: "Sure thing." }]);

    expect(sent()).toEqual(["Cancel the release."]);
  });

  it("never closes on a line the mint named that is more than one sentence", async () => {
    world().mint.mockImplementation(() =>
      mintNaming("vs1", ["Got it. On it.", "Okay."]),
    );
    await dialLive(CALL);

    await run([
      { person: "Cancel the release." },
      { voice: "Got it on it." },
      { wait: 30_000 },
    ]);
    expect(sent()).toEqual([]);
    await run([{ voice: "Okay." }]);

    expect(sent()).toEqual(["Cancel the release."]);
  });

  it.each([
    { named: "no line", lines: [] },
    { named: "only a line of two sentences", lines: ["Got it. On it."] },
  ])("refuses a session that names $named, and ends it", async ({ lines }) => {
    world().mint.mockImplementation(() => mintNaming("vs1", lines));

    await dial(CALL);

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      refusal: "unavailable",
    });
    expect(world().endRoute.mock.calls).toEqual([["user-1-token", "vs1"]]);
  });

  it("closes nothing on a reading that begins with the words of a line, however long it is waited on", async () => {
    await dialLive(CALL);

    await run([
      { person: "First request." },
      { voice: "Got it." },
      { quiet: true },
      { reply: "Got it, the build passed." },
      { person: "Second request" },
      { voice: "Got it, the build passed." },
      { wait: 30_000 },
    ]);

    expect(sent()).toEqual(["First request."]);
    expect(openSpan()).toBe("Second request");
    // Read whole, the reply is not given again.
    expect(appendedTexts()).toEqual(["Got it, the build passed."]);
    await run([{ voice: "Okay." }]);
    expect(sent()).toEqual(["First request.", "Second request"]);
  });
});

describe("words no acknowledgement closed", () => {
  it.each([
    { words: "Cancel that.", atEnd: ["Cancel that."] },
    { words: "goodbye", atEnd: [] },
  ])(
    "keeps $words open after an unspaced lowercase cut-off, until the call ends",
    async ({ words, atEnd }) => {
      await dialLive(CALL);
      await run([
        { reply: "The deployment passed all checks." },
        { voice: "The deployment" },
        { person: words },
        { voice: "okay." },
        { wait: 10_000 },
      ]);
      expect(sent()).toEqual([]);
      expect(phase()).toBe("live");

      await endCall();

      expect(sent()).toEqual(atEnd);
    },
  );
});

describe("acknowledgements across engines and calls", () => {
  it("does not carry a partial sentence across an engine replacement", async () => {
    await dialLive(CALL);
    await run([{ person: "Cancel that." }, { voice: "O" }]);
    const old = events();

    act(() => old.onClosed("connection"));
    await settle();
    expect(events()).not.toBe(old);
    act(() => old.onOutputTranscriptDelta("kay.", null, null));
    await run([{ voice: "kay." }]);
    expect(sent()).toEqual([]);
    await run([{ voice: "Okay." }]);

    expect(sent()).toEqual(["Cancel that."]);
  });

  it.each([
    { words: "still open", closed: false, asked: ["Okay."] },
    { words: "already closed", closed: true, asked: [] },
  ])(
    "asks the replacement for a line once for words $words, nobody having cut in",
    async ({ closed, asked }) => {
      await dialLive(CALL);
      await run([{ person: "Check the logs." }]);
      if (closed) await run([{ voice: "Okay." }]);
      const old = events();

      act(() => old.onClosed("connection"));
      await settle();
      expect(events()).not.toBe(old);
      await advance(ASKED_LINE_UNSAID_MS + OWED_LINE_QUIET_MS);
      expect(appendedTexts()).toEqual(asked);
      await run([{ voice: "Okay." }]);

      expect(sent()).toEqual(["Check the logs."]);
    },
  );

  it("closes on the replacement's lines, with the open words kept", async () => {
    await dialLive(CALL);
    await run([{ person: "Cancel that." }, { voice: "Sure" }]);
    world().mint.mockImplementation(() => mintNaming("vs2", ["Sure thing."]));

    act(() => events().onClosed("connection"));
    await settle();
    await run([{ voice: " thing." }, { voice: "Okay." }]);
    expect(sent()).toEqual([]);
    await run([{ voice: "Sure thing." }]);

    expect(sent()).toEqual(["Cancel that."]);
  });

  it("carries neither a partial sentence nor the old lines into a second call", async () => {
    world().mint.mockImplementation(() => mintNaming("one", ["Sure thing."]));
    await dialLive(CALL);
    await run([{ person: "old input" }, { voice: "Sure" }]);
    await endCall();
    world().mint.mockImplementation(() => mintNaming("two", ["Okay."]));
    await dialLive(CALL);

    await run([
      { person: "New input." },
      { voice: " thing." },
      { voice: "Sure thing." },
    ]);
    expect(sent()).toEqual(["old input"]);
    await run([{ voice: "Okay." }]);

    expect(sent()).toEqual(["old input", "New input."]);
  });

  it("does not hang up when a reply held over a replaced engine is read over unfinished words", async () => {
    await dialLive(CALL);
    await run([
      { reply: "The build passed." },
      { voice: "The build passed." },
      { quiet: true },
      { reply: "The deployment is still running." },
    ]);

    act(() => events().onClosed("connection"));
    await advance(FIRST_HAND_OVER_DELAY_MS);
    expect(appendedTexts()).toEqual(["The deployment is still running."]);
    await run([
      { voice: "The deployment" },
      { person: "end the call" },
      { voice: " is still running." },
      { person: " with the vendor tomorrow." },
      { voice: "Okay." },
    ]);

    expect(phase()).toBe("live");
    expect(sent()).toEqual([UNFINISHED]);
  });
});

// Event orders and their times in milliseconds, as the real voice produced them.
describe("the last word transcribed after the voice's line began", () => {
  async function laterLine(): Promise<void> {
    await advance(2_000);
    voiceSays("Okay.");
    await advance(LATE_WORD_WAIT_MS);
  }

  it("keeps a word 320ms behind the line in its utterance", async () => {
    await dialLive(CALL);

    speak("Wait");
    await advance(720);
    speak(". Stop");
    voiceSays("Okay.");
    await advance(320);
    speak(" there");
    await advance(LATE_WORD_WAIT_MS);

    expect(sent()).toEqual(["Wait. Stop there"]);
  });

  it("cuts after the word 379ms behind the line, not the one 661ms behind it", async () => {
    await dialLive(CALL);

    speak("Sorry");
    await advance(293);
    speak(", let me");
    await advance(544);
    speak(" stop");
    voiceSays(" Got it");
    await advance(176);
    voiceSays(".");
    await advance(203);
    speak(" you");
    await advance(282);
    speak(" I");
    await advance(406);
    speak(" only need to know about the price");
    await laterLine();

    expect(sent()).toEqual([
      "Sorry, let me stop you",
      "I only need to know about the price",
    ]);
  });

  it("gives a word 512ms behind the line to the next utterance", async () => {
    await dialLive(CALL);

    speak("look at the login bug");
    await advance(491);
    voiceSays(" One");
    await advance(208);
    voiceSays(" moment.");
    await advance(304);
    speak(" and");
    await advance(197);
    speak(" then send me the log");
    await laterLine();

    expect(sent()).toEqual([
      "look at the login bug",
      "and then send me the log",
    ]);
  });

  it("closes nothing on a line that begins with nothing open", async () => {
    await dialLive(CALL);

    voiceSays("Okay.");
    await advance(100);
    speak(" Open my");
    await advance(700);
    speak(" recent tasks");
    voiceSays("Got it.");
    await advance(LATE_WORD_WAIT_MS);

    expect(sent()).toEqual(["Open my recent tasks"]);
  });

  it("sends everything heard once when End is pressed inside the wait", async () => {
    await dialLive(CALL);

    speak("Ship it");
    voiceSays("Okay.");
    await advance(100);
    speak(" now");
    await endCall();
    await advance(LATE_WORD_WAIT_MS);

    expect(sent()).toEqual(["Ship it now"]);
  });
});

describe("a reading the person cuts short", () => {
  const QUEUE =
    "The support queue is in good shape today. Eleven tickets came in overnight and nine are closed.";
  const READ_SO_FAR =
    " The support queue is in good shape today. Eleven tickets came in";
  const FIRST = "Sorry, let me stop you";
  const SECOND = "I only need to know about the price";

  async function queueBeingRead(): Promise<void> {
    botSays(chat(CALL.chatId), "queue", QUEUE);
    await settle();
    voiceSays(READ_SO_FAR);
  }

  async function readingStarts(): Promise<void> {
    await dialLive(CALL);
    await queueBeingRead();
  }

  /** The voice acknowledges the first half of what cuts in, and not the rest. */
  async function cutInOnIt(): Promise<void> {
    await advance(410);
    speak("Sorry,");
    await advance(490);
    speak(" let me");
    await advance(530);
    speak(" stop");
    voiceSays(" Okay");
    await advance(190);
    speak(" you");
    voiceSays(".");
    await advance(650);
    speak(" I only");
    await advance(1_000);
    speak(" need to know");
    await advance(1_010);
    speak(" about the price");
  }

  async function cutShort(): Promise<void> {
    await readingStarts();
    await cutInOnIt();
  }

  it("asks once for a line, 3 seconds after the last word, and sends all that is open when it is said", async () => {
    await cutShort();

    await advance(OWED_LINE_QUIET_MS - 1);
    expect(sent()).toEqual([FIRST]);
    expect(appendedTexts()).toEqual([QUEUE]);
    await advance(1);
    expect(appendedTexts()).toEqual([QUEUE, "Okay."]);
    speak(" today");
    await advance(30_000);
    expect(appendedTexts()).toEqual([QUEUE, "Okay."]);
    expect(sent()).toEqual([FIRST]);

    voiceSays("Okay.");
    await advance(LATE_WORD_WAIT_MS);
    expect(sent()).toEqual([FIRST, `${SECOND} today`]);
  });

  it("asks for nothing when the voice says its own line first", async () => {
    await cutShort();

    await advance(2_000);
    voiceSays("Got it.");
    await advance(30_000);

    expect(sent()).toEqual([FIRST, SECOND]);
    expect(appendedTexts()).toEqual([QUEUE]);
  });

  it("asks for the line before a reply that waits, then hands the reply over", async () => {
    await cutShort();
    const next = "The billing export is ready.";
    botSays(chat(CALL.chatId), "billing", next);

    await advance(OWED_LINE_QUIET_MS);
    expect(appendedTexts()).toEqual([QUEUE, "Okay."]);
    voiceSays("Okay.");
    await untilQuiet();

    expect(appendedTexts()).toEqual([QUEUE, "Okay.", next]);
    expect(sent()).toEqual([FIRST, SECOND]);
  });

  it("asks for a line although the reading goes on to its end", async () => {
    await readingStarts();

    speak("mm-hm");
    await advance(500);
    voiceSays(" overnight and nine are closed.");
    await advance(30_000);

    expect(appendedTexts()).toEqual([QUEUE, "Okay."]);
  });

  it("asks the old connection for the owed line before a renewal that fell due", async () => {
    // Due between the last word and the line: nobody speaks and nothing is out.
    await dialLiveExpiringIn(CALL, REMINT_BEFORE_EXPIRY_MS + 7_000);
    await queueBeingRead();
    await cutInOnIt();
    const old = events();

    await advance(OWED_LINE_QUIET_MS);
    expect(events()).toBe(old);
    expect(appendedTexts()).toEqual([QUEUE, "Okay."]);
    voiceSays("Okay.");
    await advance(ASKED_LINE_UNSAID_MS);

    expect(events()).not.toBe(old);
    expect(appendedTexts()).toEqual([]);
    expect(sent()).toEqual([FIRST, SECOND]);
  });

  it("asks the new voice once for the line owed when the connection is lost", async () => {
    await cutShort();
    const old = events();

    act(() => old.onClosed("connection"));
    await settle();
    expect(events()).not.toBe(old);
    await advance(ASKED_LINE_UNSAID_MS + OWED_LINE_QUIET_MS);
    expect(appendedTexts()).toEqual(["Okay."]);
    voiceSays("Okay.");
    await advance(ASKED_LINE_UNSAID_MS);

    expect(appendedTexts()).toEqual(["Okay."]);
    expect(sent()).toEqual([FIRST, SECOND]);
  });

  it("keeps a later request apart from words a new voice acknowledged, the old one never having", async () => {
    const held = "Wait, hold that.";
    await readingStarts();
    speak(held);
    await advance(ASKED_LINE_UNSAID_MS);
    expect(appendedTexts()).toEqual([QUEUE, "Okay."]);
    // The line's time runs out unsaid.
    await advance(ASKED_LINE_UNSAID_MS);
    const old = events();

    act(() => old.onClosed("connection"));
    await settle();
    expect(events()).not.toBe(old);
    await advance(ASKED_LINE_UNSAID_MS);
    expect(appendedTexts()).toEqual(["Okay."]);
    voiceSays("Okay.");
    await advance(LATE_WORD_WAIT_MS);
    expect(sent()).toEqual([held]);
    await run([{ person: "Check the logs." }, { voice: "Okay." }]);

    expect(sent()).toEqual([held, "Check the logs."]);
  });
});
