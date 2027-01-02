import {
  CALL,
  advance,
  appendedTexts,
  cardActions,
  dialLive,
  driver,
  endCall,
  events,
  hearVoiceWithLevelDetection,
  publish,
  remoteSpeaking,
  renew,
  sessionNow,
  setUpCall,
  speak,
  tearDownCall,
  utteranceCloses,
  voiceSays,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_READ_BACK,
  MIGRATION_READING,
  answer,
  bot,
  fieldCard,
  hear,
  picked,
  raise,
  raiseApproval,
  routes,
  soon,
  speakAt,
  toolCall,
} from "./call-controller-cards-support";
import {
  NOTHING_COUNTED,
  QUIET,
  SPEECH,
  dialHearing,
  hearLevels,
  installMicrophone,
  watchCounts,
} from "./call-controller-microphone-support";
import { SPEAKING_HANGOVER_MS } from "@/lib/voice/audio-level";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];
const ALLOW = { outcome: "decision", decision: "allow" } as const;
const YES = { outcome: "confirm", yes: true } as const;
const NO = { outcome: "confirm", yes: false } as const;
/** How long before a word sounds the vendor transcribes it. */
const WORDS_LEAD_MS = 300;

interface WordTimes {
  readonly beganAt: number | null;
  readonly endedAt: number | null;
}

/** How the voice reads a text: its words, their times and its sound. */
interface Delivery {
  /** The pace the words are transcribed at. */
  readonly wordsMsPerLetter: number;
  /** The pace the times on the words run at. */
  readonly timesMsPerLetter: number;
  readonly soundMsPerLetter: number;
  /** The end of the text that is transcribed and never sounds. */
  readonly unsaid: string;
  /** How much later than usual the transcript comes. */
  readonly lateMs: number;
  /**
   * A silence after so many letters. The rest sounds after it, or, where that
   * piece is lost, at its own time.
   */
  readonly pause: {
    readonly afterLetters: number;
    readonly ms: number;
    readonly lost: boolean;
  } | null;
  readonly alter: (times: WordTimes, place: number) => WordTimes;
}

function atPace(msPerLetter: number): Delivery {
  return {
    wordsMsPerLetter: msPerLetter,
    timesMsPerLetter: msPerLetter,
    soundMsPerLetter: msPerLetter,
    unsaid: "",
    lateMs: 0,
    pause: null,
    alter: (times) => times,
  };
}

/** The pace of a long card. */
const LONG_PACE = atPace(75);
/** The pace of a card of at most 50 letters. */
const SHORT_PACE = atPace(90);

function lettersIn(text: string): number {
  return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
}

/**
 * The voice reads `line` as `delivery` has it, until its level has fallen.
 * Returns when its last word ends on the session's clock.
 */
async function readsAloud(line: string, delivery: Delivery): Promise<number> {
  hearVoiceWithLevelDetection();
  const { pause } = delivery;
  const from = sessionNow() + WORDS_LEAD_MS;
  const steps: Array<{ readonly at: number; readonly run: () => void }> = [];
  const sounds = (start: number, end: number): void => {
    steps.push(
      { at: WORDS_LEAD_MS + start, run: () => remoteSpeaking(true) },
      {
        at: WORDS_LEAD_MS + end + SPEAKING_HANGOVER_MS,
        run: () => remoteSpeaking(false),
      },
    );
  };
  const soundsFor =
    (lettersIn(line) - lettersIn(delivery.unsaid)) * delivery.soundMsPerLetter;
  if (pause === null) sounds(0, soundsFor);
  else {
    const stopsAt = pause.afterLetters * delivery.soundMsPerLetter;
    sounds(0, stopsAt);
    sounds(stopsAt + pause.ms, pause.lost ? soundsFor : soundsFor + pause.ms);
  }
  let letters = 0;
  let endsAt = from;
  for (const [place, word] of (line.match(/\S+\s*/g) ?? []).entries()) {
    const before = letters;
    letters += lettersIn(word);
    const times = delivery.alter(
      {
        beganAt: from + before * delivery.timesMsPerLetter,
        endedAt: from + letters * delivery.timesMsPerLetter,
      },
      place,
    );
    endsAt = from + letters * delivery.timesMsPerLetter;
    steps.push({
      at: before * delivery.wordsMsPerLetter + delivery.lateMs,
      run: () =>
        act(() =>
          events().onOutputTranscriptDelta(word, times.beganAt, times.endedAt),
        ),
    });
  }
  let now = 0;
  for (const step of steps.toSorted((one, other) => one.at - other.at)) {
    await advance(step.at - now);
    now = step.at;
    step.run();
  }
  return endsAt;
}

/**
 * The voice's last line, and `more` after it, read so, and the wait for what
 * comes of it.
 */
async function readsLast(delivery: Delivery, more: string): Promise<number> {
  const line = appendedTexts().at(-1);
  if (line === undefined) throw new Error("the voice was given nothing");
  const endsAt = await readsAloud(`${line}${more}`, delivery);
  await soon();
  return endsAt;
}

const GO_READING = "Go? The choices are: 1. Yes; 2. No. Which one?";

async function raiseGo(): Promise<void> {
  await raise([fieldCard("Go?", ["Yes", "No"])]);
  await soon();
}

async function raiseMigration(): Promise<void> {
  await raiseApproval(MIGRATION);
  await soon();
}

interface CardCase {
  readonly card: string;
  readonly raised: () => Promise<void>;
  readonly reading: string;
  readonly pace: Delivery;
  readonly closing: string;
  readonly approve: () => Promise<void>;
}

const CARDS: ReadonlyArray<CardCase> = [
  {
    card: "permission",
    raised: raiseMigration,
    reading: MIGRATION_READING,
    pace: LONG_PACE,
    closing: "Allow or deny?",
    approve: async () => {
      await answer("let it run", ALLOW);
      await hear();
      await answer("yes", YES);
    },
  },
  {
    card: "short question",
    raised: raiseGo,
    reading: GO_READING,
    pace: SHORT_PACE,
    closing: "Which one?",
    approve: () => answer("yes", picked(["1"], null, true)),
  },
];

describe("a card whose closing question was transcribed and never sounded", () => {
  it.each(CARDS)(
    "has a $card read again, and answered once that reading sounds whole",
    async ({ raised, reading, pace, closing, approve }) => {
      await raised();

      await readsLast({ ...pace, unsaid: closing }, "");
      expect(appendedTexts()).toEqual([reading, reading]);
      await readsLast(pace, "");
      expect(appendedTexts()).toEqual([reading, reading]);
      await approve();

      expect(cardActions(bot())).toHaveLength(1);
    },
  );

  it("sends nothing for a yes to a short question cut so", async () => {
    await raiseGo();
    await readsLast({ ...SHORT_PACE, unsaid: "Which one?" }, "");

    await answer("yes", picked(["1"], null, true));

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it("is not made whole by an Okay said after the cut", async () => {
    await raiseMigration();
    await readsAloud(MIGRATION_READING, {
      ...LONG_PACE,
      unsaid: "Allow or deny?",
    });
    await advance(400);

    await readsAloud("Okay.", LONG_PACE);
    await soon();

    expect(appendedTexts()).toEqual([MIGRATION_READING, MIGRATION_READING]);
  });

  it("is not made whole by a piece without a letter or a time", async () => {
    await raiseMigration();
    await readsAloud(MIGRATION_READING, {
      ...LONG_PACE,
      unsaid: "Allow or deny?",
    });

    act(() => events().onOutputTranscriptDelta(" ", null, null));
    await soon();

    expect(appendedTexts()).toEqual([MIGRATION_READING, MIGRATION_READING]);
  });

  it("is refused where the session's first words had no times", async () => {
    await dialLive(CALL);
    hearVoiceWithLevelDetection();
    await soon();
    act(() => events().onOutputTranscriptDelta("Hello.", null, null));
    await soon();
    bot().pendingApprovals = [MIGRATION];
    publish(bot());
    await soon();

    await readsLast({ ...LONG_PACE, unsaid: "Allow or deny?" }, "");

    expect(appendedTexts()).toEqual([MIGRATION_READING, MIGRATION_READING]);
  });

  it("is read again where the voice left the question out altogether", async () => {
    await raiseMigration();

    await readsAloud(
      MIGRATION_READING.replace(" Allow or deny?", ""),
      LONG_PACE,
    );
    await soon();

    expect(appendedTexts()).toEqual([MIGRATION_READING, MIGRATION_READING]);
  });

  it("is counted as cut when the session is replaced before it is judged", async () => {
    const counts = watchCounts();
    await raiseMigration();
    await readsAloud(MIGRATION_READING, {
      ...LONG_PACE,
      unsaid: "Allow or deny?",
    });

    await renew();
    await endCall();

    expect(counts()).toEqual([{ ...NOTHING_COUNTED, cutReadings: 1 }]);
  });

  it("is still refused on the session that replaces a lost one", async () => {
    await raiseMigration();
    await readsAloud(MIGRATION_READING, {
      ...LONG_PACE,
      unsaid: "command is on screen. Allow or deny?",
    });
    await renew();
    await soon();

    await readsLast({ ...LONG_PACE, unsaid: "Allow or deny?" }, "");

    expect(appendedTexts()).toEqual([MIGRATION_READING, MIGRATION_READING]);
  });

  it("is counted as one reading cut in the call's log line", async () => {
    const counts = watchCounts();
    await raiseMigration();
    await readsLast({ ...LONG_PACE, unsaid: "Allow or deny?" }, "");

    await endCall();

    expect(counts()).toEqual([{ ...NOTHING_COUNTED, cutReadings: 1 }]);
  });
});

describe("a card that sounded whole", () => {
  it.each(
    CARDS.flatMap((each) => [0, 1_000].map((lateMs) => ({ ...each, lateMs }))),
  )(
    "takes the answer to a $card at its first reading, transcribed $lateMs ms late",
    async ({ raised, reading, pace, approve, lateMs }) => {
      await raised();

      await readsLast({ ...pace, lateMs }, "");
      expect(appendedTexts()).toEqual([reading]);
      await approve();

      expect(cardActions(bot())).toHaveLength(1);
    },
  );

  it("counts though an Okay, twice after it, is transcribed and never sounds", async () => {
    await raiseMigration();

    await readsLast({ ...LONG_PACE, unsaid: "Okay. Okay." }, " Okay. Okay.");

    expect(appendedTexts()).toEqual([MIGRATION_READING]);
  });

  it("counts after the end of an earlier line and a pause", async () => {
    await raiseGo();
    remoteSpeaking(true);
    await advance(1_500 + SPEAKING_HANGOVER_MS);
    remoteSpeaking(false);
    await advance(1_500 - SPEAKING_HANGOVER_MS - WORDS_LEAD_MS);

    await readsLast(SHORT_PACE, "");

    expect(appendedTexts()).toEqual([GO_READING]);
  });
});

describe("a card whose words' times make no sense", () => {
  it.each<{ times: string; delivery: Partial<Delivery> }>([
    {
      times: "leave a word without any",
      delivery: {
        alter: (times, place) =>
          place === 3 ? { beganAt: null, endedAt: null } : times,
      },
    },
    {
      times: "give no word any",
      delivery: { alter: () => ({ beganAt: null, endedAt: null }) },
    },
    {
      times: "leave a word without its begin",
      delivery: {
        alter: (times, place) =>
          place === 3 ? { beganAt: null, endedAt: times.endedAt } : times,
      },
    },
    {
      times: "leave a word without its end",
      delivery: {
        alter: (times, place) =>
          place === 3 ? { beganAt: times.beganAt, endedAt: null } : times,
      },
    },
    {
      times: "run backwards at one word",
      delivery: {
        alter: ({ beganAt, endedAt }, place) =>
          place === 3 && beganAt !== null && endedAt !== null
            ? { beganAt: beganAt - 1_000, endedAt: endedAt - 1_000 }
            : { beganAt, endedAt },
      },
    },
    {
      times: "give a letter over 140 ms",
      delivery: atPace(150),
    },
    {
      times: "give a letter under 30 ms",
      delivery: { wordsMsPerLetter: 25, timesMsPerLetter: 25 },
    },
    {
      times: "run 1.5 times as fast as the clock",
      delivery: { timesMsPerLetter: 112 },
    },
    {
      times: "run half as fast as the clock",
      delivery: { timesMsPerLetter: 37.5 },
    },
  ])(
    "counts as its sound's length says where they $times",
    async ({ delivery }) => {
      const counts = watchCounts();
      await raiseMigration();

      await readsLast(
        {
          ...LONG_PACE,
          ...delivery,
          unsaid: "Allow or deny?",
        },
        "",
      );
      await answer("let it run", ALLOW);
      await soon();
      await endCall();

      expect(appendedTexts()).toEqual([MIGRATION_READING, MIGRATION_READ_BACK]);
      expect(counts()).toEqual([{ ...NOTHING_COUNTED, untimedReadings: 1 }]);
    },
  );
});

describe("a card whose sound stops in the middle", () => {
  const LONG_APPROVAL = toolCall(
    "approval-1",
    "Apply the migration to the staging database and then restart every worker",
    "psql -f 0042.sql",
  );
  const pause = { afterLetters: 40, ms: 1_500, lost: false };

  it.each([
    {
      then: "goes on to its end",
      delivery: { pause },
      readings: 1,
    },
    {
      then: "goes on and stops before its closing question",
      delivery: { pause, unsaid: "Allow or deny?" },
      readings: 2,
    },
    {
      then: "comes back with that piece lost",
      delivery: { pause: { ...pause, lost: true } },
      readings: 2,
    },
  ])(
    "is given $readings time(s) in all when the sound $then",
    async ({ delivery, readings }) => {
      await raiseApproval(LONG_APPROVAL);
      await soon();

      await readsLast({ ...LONG_PACE, ...delivery }, "");

      expect(appendedTexts()).toHaveLength(readings);
    },
  );
});

describe("a card given as several texts", () => {
  const sentence = (start: string): string =>
    `${start} ${"wörd ".repeat(57)}end.`;
  const LONG_CARD = fieldCard(
    sentence("Label"),
    ["A1", "B2", "C3", "D4", "E5", "F6", "G7", "H8"].map(sentence),
  );

  /** The card raised; `count` of its texts read whole. */
  async function readWhole(count: number): Promise<void> {
    for (let text = 0; text < count; text += 1) await readsLast(LONG_PACE, "");
  }

  async function raiseLong(): Promise<void> {
    await raise([LONG_CARD]);
    await soon();
  }

  it("takes the answer once each of its texts sounded whole", async () => {
    await raiseLong();
    await readWhole(3);
    expect(appendedTexts()).toHaveLength(3);

    await answer("number one", picked(["1"], null, true));

    expect(cardActions(bot())).toHaveLength(1);
  });

  it.each([
    { text: "first", before: 0, unsaid: "wörd wörd end.; 4." },
    { text: "second", before: 1, unsaid: "wörd wörd end.; 8." },
    { text: "last", before: 2, unsaid: "Which one?" },
  ])(
    "is read again from the start when the end of its $text text never sounded",
    async ({ before, unsaid }) => {
      await raiseLong();
      await readWhole(before);

      await readsLast({ ...LONG_PACE, unsaid }, "");

      expect(appendedTexts()).toHaveLength(before + 2);
      expect(appendedTexts().at(-1)).toBe(appendedTexts()[0]);
    },
  );
});

describe("a yes to a read-back heard whole", () => {
  it.each([
    {
      said: "yes just after it",
      outcome: YES,
      after: 500,
      fencedYeses: 1,
      sent: 0,
      last: MIGRATION_READ_BACK,
    },
    {
      said: "no just after it",
      outcome: NO,
      after: 500,
      fencedYeses: 0,
      sent: 0,
      last: "Allow or deny?",
    },
    {
      said: "yes long after it",
      outcome: YES,
      after: 5_000,
      fencedYeses: 0,
      sent: 1,
      last: MIGRATION_READ_BACK,
    },
  ])(
    "adds $fencedYeses to the yeses held back for a $said",
    async ({ outcome, after, fencedYeses, sent, last }) => {
      const counts = watchCounts();
      await raiseMigration();
      await readsLast(LONG_PACE, "");
      await answer("let it run", ALLOW);
      await soon();
      const endsAt = await readsLast(LONG_PACE, "");

      routes(outcome);
      speakAt("yes", endsAt + after);
      voiceSays("Okay.");
      await utteranceCloses();
      await soon();
      expect(cardActions(bot())).toHaveLength(sent);
      if (sent === 0) expect(appendedTexts().at(-1)).toBe(last);
      await endCall();

      expect(counts()).toEqual([{ ...NOTHING_COUNTED, fencedYeses }]);
    },
  );

  it("is not given when the read-back's own closing question never sounded", async () => {
    await raiseMigration();
    await readsLast(LONG_PACE, "");
    await answer("let it run", ALLOW);
    await soon();
    await readsLast({ ...LONG_PACE, unsaid: "Is that right?" }, "");

    await answer("yes", YES);
    await soon();
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(appendedTexts()).toEqual([
      MIGRATION_READING,
      MIGRATION_READ_BACK,
      MIGRATION_READ_BACK,
      MIGRATION_READ_BACK,
    ]);
    await readsLast(LONG_PACE, "");
    await answer("yes", YES);

    expect(cardActions(bot())).toHaveLength(1);
  });

  it("does not count a yes whose words came before it was heard", async () => {
    const counts = watchCounts();
    await raiseMigration();
    await readsLast(LONG_PACE, "");
    await answer("let it run", ALLOW);
    await soon();

    await answer("yes", YES);
    await endCall();

    expect(counts()).toEqual([NOTHING_COUNTED]);
  });
});

describe("a sound at the microphone that outlasts the voice", () => {
  beforeEach(installMicrophone);

  it.each([
    {
      then: "ends without a word",
      counted: 1,
      after: () => hearLevels(QUIET, 1_500),
    },
    {
      then: "brings a word",
      counted: 0,
      after: async () => {
        await hearLevels(SPEECH, 200);
        speak("hello");
        await hearLevels(QUIET, 1_500);
      },
    },
    {
      then: "goes on for four seconds before a word comes",
      counted: 1,
      after: async () => {
        await hearLevels(SPEECH, 4_000);
        speak("hello");
        await hearLevels(QUIET, 1_500);
      },
    },
    {
      then: "is lost to muting the microphone",
      counted: 0,
      after: async () => {
        act(() => driver().setMuted(true));
        act(() => driver().setMuted(false));
        await hearLevels(QUIET, 2_000);
      },
    },
    {
      then: "is spoken over by the voice again",
      counted: 0,
      after: async () => {
        await hearLevels(SPEECH, 500);
        remoteSpeaking(true);
        await hearLevels(QUIET, 1_500);
        remoteSpeaking(false);
      },
    },
  ])("adds $counted to the count when it $then", async ({ counted, after }) => {
    const counts = watchCounts();
    await dialHearing();
    remoteSpeaking(true);
    await hearLevels(SPEECH, 500);
    remoteSpeaking(false);

    await after();
    await endCall();

    expect(counts()).toEqual([
      expect.objectContaining({ soundsPastVoice: counted }),
    ]);
  });

  it("is not counted when the microphone was quiet as the voice ended", async () => {
    const counts = watchCounts();
    await dialHearing();
    remoteSpeaking(true);
    await hearLevels(SPEECH, 500);
    await hearLevels(QUIET, 200);
    remoteSpeaking(false);

    await hearLevels(SPEECH, 300);
    await hearLevels(QUIET, 1_500);
    await endCall();

    expect(counts()).toEqual([expect.objectContaining({ soundsPastVoice: 0 })]);
  });
});
