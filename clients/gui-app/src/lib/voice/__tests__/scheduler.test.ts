import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  ACK_TIMEOUT_MS,
  CHUNK_MAX_CHARS,
  CONFIRM_WINDOW_MS,
  INPUT_ACTIVE_WINDOW_MS,
  OWED_LINE_QUIET_MS,
  MAX_DELIVERY_ATTEMPTS,
  OUTPUT_HANGOVER_MS,
  OUTPUT_HANGOVER_WITHOUT_LEVEL_MS,
  OWN_LINE_BEGINS_WITHIN_MS,
  OWN_LINE_ENDS_WITHIN_MS,
  READING_PAUSE_MS,
  chunkText,
  estimateSpeechMs,
  confirmationWords,
  createSpeechScheduler,
  type SpeechItem,
  type SpeechPriority,
  type SpeechScheduler,
} from "../scheduler";
import { SPEAKING_HANGOVER_MS } from "../audio-level";

interface Timer {
  readonly handle: number;
  readonly at: number;
  readonly fn: () => void;
}

/** A manual clock: timers fire only when the test advances time. */
interface Clock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (handle: unknown) => void;
  advance: (ms: number) => void;
}

function createClock(): Clock {
  let nowMs = 1_000;
  let nextHandle = 1;
  let timers: Timer[] = [];
  return {
    now: () => nowMs,
    setTimer: (fn: () => void, ms: number): number => {
      const handle = nextHandle++;
      timers.push({ handle, at: nowMs + ms, fn });
      return handle;
    },
    clearTimer: (handle: unknown): void => {
      timers = timers.filter((timer) => timer.handle !== handle);
    },
    advance(ms: number): void {
      const target = nowMs + ms;
      for (;;) {
        const due = timers
          .filter((timer) => timer.at <= target)
          .sort((a, b) => a.at - b.at)
          .at(0);
        if (due === undefined) break;
        timers = timers.filter((timer) => timer !== due);
        nowMs = due.at;
        due.fn();
      }
      nowMs = target;
    },
  };
}

interface Appended {
  readonly text: string;
  readonly delegationId: string | null;
}

let clock: Clock;
let appended: Appended[];
/** What was given to the voice and when it was turned off and on, in order. */
let heard: string[];
/** The scheduler, given a transcript without the vendor's times. */
let scheduler: Omit<SpeechScheduler, "noteOutputTranscript"> & {
  readonly noteOutputTranscript: (text: string) => void;
};

/** A ready scheduler on the test's clock, owing `line` after an interruption. */
function startScheduler(line: string | null): void {
  const created = createSpeechScheduler({
    owedAcknowledgement: () => line,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    append: (text, delegationId) => {
      heard.push(text);
      return `append-${appended.push({ text, delegationId })}`;
    },
    setAudible: (audible) => heard.push(audible ? "audible" : "silent"),
    acknowledgements: () => ["Okay.", "One moment.", "Got it."],
  });
  scheduler = {
    ...created,
    noteOutputTranscript: (text) =>
      created.noteOutputTranscript(text, null, null),
  };
  scheduler.setLevelDetection(true);
  scheduler.setReady(true);
}

beforeEach(() => {
  clock = createClock();
  appended = [];
  heard = [];
  startScheduler(null);
});

/**
 * The voice says `words` as in a call: they are transcribed at speaking pace,
 * ahead of a sound that begins a moment after the first and is still going
 * two seconds after the last.
 */
function voiceReads(words: string): void {
  const pieces = words.match(/\S+\s*/g) ?? [];
  pieces.forEach((piece, index) => {
    scheduler.noteOutputTranscript(piece);
    if (index === 0) {
      clock.advance(250);
      scheduler.noteOutputLevel(true);
    }
    const letters = (estimateSpeechMs(piece) - estimateSpeechMs("")) / 60;
    clock.advance(letters * 52);
  });
  if (pieces.length > 0) clock.advance(2_100);
}

function item(
  id: string,
  overrides: Partial<SpeechItem> & { priority?: SpeechPriority },
): SpeechItem {
  return {
    id,
    priority: "focused",
    text: `reply ${id}`,
    delegationId: `d-${id}`,
    retry: true,
    confirmWords: ["tracy"],
    closing: null,
    onDelivered: null,
    onGivenUp: null,
    ...overrides,
  };
}

/** The least sound `text` counts as said whole with. */
function wholeSoundMs(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) * 53;
}

describe("when an item is appended", () => {
  it("appends a focused item once when nothing holds it back", () => {
    scheduler.enqueue(item("a", {}));
    expect(appended).toEqual([{ text: "reply a", delegationId: "d-a" }]);
  });

  it("holds it while the person is speaking, until the window passes", () => {
    scheduler.noteInputTranscript();
    scheduler.enqueue(item("a", {}));
    expect(appended).toHaveLength(0);

    clock.advance(INPUT_ACTIVE_WINDOW_MS);
    expect(appended).toHaveLength(1);
  });

  it("holds it while the voice is playing, until playback stops", () => {
    scheduler.noteOutputLevel(true);
    scheduler.enqueue(item("a", {}));
    expect(appended).toHaveLength(0);

    scheduler.noteOutputLevel(false);
    expect(appended).toHaveLength(1);
  });

  it("holds it behind a pending acknowledgement until it is spoken through", () => {
    scheduler.noteDelegationCreated();
    scheduler.enqueue(item("a", {}));
    expect(appended).toHaveLength(0);

    scheduler.noteOutputLevel(true);
    scheduler.noteOutputLevel(false);
    expect(appended).toHaveLength(1);
  });

  it("stops waiting for an acknowledgement that never comes", () => {
    scheduler.noteDelegationCreated();
    scheduler.enqueue(item("a", {}));

    clock.advance(ACK_TIMEOUT_MS);
    expect(appended).toHaveLength(1);
  });
});

describe("delivery confirmation", () => {
  interface Answer {
    readonly delivered: () => number;
    /** The `heard` of each time it was given up on. */
    readonly givenUp: () => ReadonlyArray<boolean>;
  }

  function answerOf(botTitle: string | null, text: string): Answer {
    let delivered = 0;
    const givenUp: boolean[] = [];
    scheduler.enqueue(
      item("a", {
        text,
        confirmWords: confirmationWords({ botTitle, threadTitle: null, text }),
        onDelivered: () => delivered++,
        onGivenUp: (heard) => givenUp.push(heard),
      }),
    );
    expect(appended).toHaveLength(1);
    return { delivered: () => delivered, givenUp: () => givenUp };
  }

  function numericAnswer(text: string): Answer {
    return answerOf(null, text);
  }

  it.each([
    { botTitle: null, reply: "-1000", pieces: ["1000."] },
    { botTitle: null, reply: "2026-10-31", pieces: ["2026."] },
    { botTitle: null, reply: "2026-10-31", pieces: ["2026-11-01."] },
    { botTitle: null, reply: "2026-10-31", pieces: ["2026-10-31", "T12:30Z."] },
    {
      botTitle: null,
      reply: "2026-10-31 at 12:30",
      pieces: ["I'm looking at that now."],
    },
    { botTitle: null, reply: "v1.2.3", pieces: ["v1.2.4."] },
    { botTitle: null, reply: "v1.2.3", pieces: ["1.2.3."] },
    { botTitle: null, reply: "-1,000", pieces: ["1000."] },
    {
      botTitle: null,
      reply: "42",
      pieces: ["Give me two seconds.", " Forty, roughly."],
    },
    { botTitle: null, reply: "42", pieces: ["42", ",000"] },
    { botTitle: null, reply: "42", pieces: ["forty two", " thousand."] },
    { botTitle: null, reply: "42", pieces: ["42%"] },
    { botTitle: null, reply: "42", pieces: ["forty-two%."] },
    { botTitle: null, reply: "-5", pieces: ["Five."] },
    { botTitle: null, reply: "-5", pieces: ["5"] },
    { botTitle: null, reply: "3.5", pieces: ["Three."] },
    { botTitle: null, reply: "5", pieces: ["Minus five."] },
    { botTitle: null, reply: "5", pieces: ["Minus 5."] },
    // Speaking as herself, the bot's name is proof the voice never says.
    { botTitle: "Tracy", reply: "Yes.", pieces: ["Yes, give me a moment."] },
    { botTitle: null, reply: "Yes.", pieces: ["Yes", ", one moment."] },
    { botTitle: null, reply: "Yes.", pieces: ["Yes. Right."] },
  ])(
    "gives the answer $reply up once the voice is quiet after $pieces, and does not say it again",
    ({ botTitle, reply, pieces }) => {
      const answer = answerOf(botTitle, reply);
      for (const [index, piece] of pieces.entries()) {
        if (index > 0) clock.advance(OUTPUT_HANGOVER_MS - 1);
        scheduler.noteOutputTranscript(piece);
      }
      expect(answer.givenUp()).toEqual([]);

      clock.advance(CONFIRM_WINDOW_MS);

      expect(answer.givenUp()).toEqual([true]);
      expect(answer.delivered()).toBe(0);
      expect(appended).toHaveLength(1);
    },
  );

  it.each([
    { botTitle: null, reply: "-1000", said: "It is -1,000." },
    { botTitle: null, reply: "2026-10-31", said: "2026-10-31." },
    {
      botTitle: null,
      reply: "2026-10-31 at 12:30",
      said: "2026-10-31 at 12:30.",
    },
    { botTitle: null, reply: "v1.2.3", said: "v1.2.3." },
    { botTitle: null, reply: "-1,000", said: "-1000." },
    { botTitle: null, reply: "42", said: "It is 42." },
    { botTitle: null, reply: "-5", said: "Minus five." },
    { botTitle: null, reply: "-5", said: "Minus 5." },
    { botTitle: null, reply: "-5", said: "-5." },
    { botTitle: null, reply: "3.5", said: "Three point five." },
    { botTitle: null, reply: "5", said: "Just 5." },
    { botTitle: "Tracy", reply: "Yes.", said: "Yes." },
    { botTitle: null, reply: "Yes.", said: "Yes. Yes!" },
  ])(
    "confirms the answer $reply by $said, at the quiet",
    ({ botTitle, reply, said }) => {
      const answer = answerOf(botTitle, reply);
      scheduler.noteOutputTranscript(said);
      expect(answer.delivered()).toBe(0);

      clock.advance(READING_PAUSE_MS);

      expect(answer.delivered()).toBe(1);
      expect(answer.givenUp()).toEqual([]);
    },
  );

  it("confirms a short numeric answer by its complete value, spelled or written, once", () => {
    const answer = numericAnswer("42");
    expect(
      confirmationWords({ botTitle: null, threadTitle: null, text: "42" }),
    ).toEqual(["42", "forty-two", "forty two"]);

    scheduler.noteOutputTranscript("The answer is forty two.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(1);
    clock.advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);

    expect(answer.delivered()).toBe(1);
    expect(appended).toHaveLength(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("confirms an ordinary sentence by its words, a year in it being neither proof nor a bar", () => {
    let delivered = 0;
    const text = "The release shipped in 2026.";
    const words = confirmationWords({
      botTitle: null,
      threadTitle: null,
      text,
    });
    expect(words).toEqual(["release", "shipped"]);
    scheduler.enqueue(
      item("a", { text, confirmWords: words, onDelivered: () => delivered++ }),
    );

    scheduler.noteOutputTranscript("The release");
    clock.advance(READING_PAUSE_MS);
    expect(delivered).toBe(1);
  });

  it("takes a comma between repetitions of the reply as a separator: Yes, yes. confirms Yes.", () => {
    let delivered = 0;
    scheduler.enqueue(
      item("a", {
        text: "Yes.",
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text: "Yes.",
        }),
        onDelivered: () => delivered++,
      }),
    );
    scheduler.noteOutputTranscript("Yes,");
    scheduler.noteOutputTranscript(" yes.");
    clock.advance(READING_PAUSE_MS);
    expect(delivered).toBe(1);
  });

  it("takes a comma between repeated times as a separator, the colon inside them splitting nothing", () => {
    const time = numericAnswer("12:30");
    scheduler.noteOutputTranscript("12:30, 12:30.");
    clock.advance(READING_PAUSE_MS);
    expect(time.delivered()).toBe(1);
  });

  it("keeps a grouping comma inside a number whole: 1,000. confirms 1,000", () => {
    const grouped = numericAnswer("1,000");
    scheduler.noteOutputTranscript("1,000.");
    clock.advance(READING_PAUSE_MS);
    expect(grouped.delivered()).toBe(1);
  });

  it("proves a two-part version by itself whole, its internal dot splitting nothing", () => {
    const short = numericAnswer("v1.2");
    scheduler.noteOutputTranscript("v1.2.");
    clock.advance(READING_PAUSE_MS);
    expect(short.delivered()).toBe(1);
  });

  it("never takes a spoken number on a delta: two then hundred. is not 2, forty-two then percent. is not 42, zero then point five. is not 0", () => {
    for (const [reply, first, rest] of [
      ["2", "two", " hundred."],
      ["42", "forty-two", " percent."],
      ["0", "zero", " point five."],
    ] as const) {
      const answer = numericAnswer(reply);
      scheduler.noteOutputTranscript(first);
      expect(answer.delivered()).toBe(0);
      scheduler.noteOutputTranscript(rest);
      clock.advance(READING_PAUSE_MS);
      expect(answer.delivered()).toBe(0);
      expect(scheduler.pendingCount()).toBe(0);
      appended.length = 0;
    }
  });

  it("proves 2 by two. at the quiet, not before", () => {
    const answer = numericAnswer("2");
    scheduler.noteOutputTranscript("two.");
    expect(answer.delivered()).toBe(0);
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(1);
  });

  it("confirms OK. by Okay., the spelling the transcriber chooses", () => {
    let delivered = 0;
    scheduler.enqueue(
      item("a", {
        text: "OK.",
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text: "OK.",
        }),
        onDelivered: () => delivered++,
      }),
    );

    scheduler.noteOutputTranscript("Okay.");
    clock.advance(READING_PAUSE_MS);
    expect(delivered).toBe(1);
  });

  it("confirms the answer 1 by an output that is exactly it, and not by the acknowledgement one moment", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputTranscript("One moment");
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("One.");
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("does not take a streamed One as the answer 1 before the utterance is complete: One + moment. confirms nothing, One + . does at the quiet", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputTranscript("One");
    clock.advance(OUTPUT_HANGOVER_MS - 1);
    scheduler.noteOutputTranscript(" moment.");
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("One");
    expect(first.delivered()).toBe(0);
    scheduler.noteOutputTranscript(".");
    expect(first.delivered()).toBe(0);
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(1);
  });

  it("matches a complete number only, never the start of a larger one: 42,000 and forty two thousand are not 42", () => {
    const answer = numericAnswer("42");
    scheduler.noteOutputTranscript("About 42,000.");
    scheduler.noteOutputTranscript(" Or forty two thousand.");
    expect(answer.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" So, forty two.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(1);
  });

  it("waits for trusted playback to stop before taking an output as complete: One under speech is not the answer until quiet, and moment. before quiet rejects it", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("One");
    clock.advance(READING_PAUSE_MS);
    // The transcript fell quiet, the detector still hears speech.
    expect(first.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" moment.");
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("One.");
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(0);
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(1);
  });

  it("moves the quiet deadline to the longer hangover from the last delta when the detector's health is lost before it fires, and judges nothing early", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("One");
    clock.advance(500);
    // The detector goes unhealthy (health first, then quiet, as the audio
    // watch reports them).
    scheduler.setLevelDetection(false);
    scheduler.noteOutputLevel(false);
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(0);

    clock.advance(2_000 - 500 - OUTPUT_HANGOVER_MS);
    scheduler.noteOutputTranscript(" moment.");
    clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS - 1);
    expect(first.delivered()).toBe(0);
    clock.advance(1);
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);
  });

  it("judges at the no-detector deadline from the last delta when health is lost while completion waits for quiet, with no further level event", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("One.");
    clock.advance(OUTPUT_HANGOVER_MS);
    // The transcript is quiet, playback goes on: completion waits.
    expect(first.delivered()).toBe(0);
    scheduler.setLevelDetection(false);
    scheduler.noteOutputLevel(false);
    expect(first.delivered()).toBe(0);

    clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS - OUTPUT_HANGOVER_MS - 1);
    expect(first.delivered()).toBe(0);
    clock.advance(1);
    expect(first.delivered()).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("times the transcribed words from when the sound began in silence, if the detector is then lost", () => {
    const text = `Tracy ${"has checked the build ".repeat(17)}`.trim();
    // Longer than the words take, so an older start would already be past.
    clock.advance(30_000);
    scheduler.enqueue(item("a", { text }));
    scheduler.enqueue(item("b", {}));

    scheduler.noteOutputLevel(true);
    clock.advance(200);
    scheduler.noteOutputTranscript(text);
    clock.advance(1_000);
    scheduler.setLevelDetection(false);

    clock.advance(estimateSpeechMs(text) - 1_200 - 1);
    expect(appended.map((entry) => entry.text)).toEqual([text]);
    clock.advance(1);
    expect(appended.map((entry) => entry.text)).toEqual([text, "reply b"]);
  });

  it("does not forget the transcribed words for a pause in the sound, if the detector is then lost", () => {
    const text = `Tracy ${"has checked the build ".repeat(17)}`.trim();
    // Longer than the words take, so an older start would already be past.
    clock.advance(30_000);

    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(text);
    clock.advance(1_000);
    scheduler.noteOutputLevel(false);
    clock.advance(500);
    scheduler.noteOutputLevel(true);
    clock.advance(500);
    scheduler.setLevelDetection(false);
    scheduler.enqueue(item("b", {}));

    clock.advance(estimateSpeechMs(text) - 2_000 - 1);
    expect(appended).toEqual([]);
    clock.advance(1);
    expect(appended.map((entry) => entry.text)).toEqual(["reply b"]);
  });

  it("runs onDelivered once when the transcript holds a confirm word", () => {
    let delivered = 0;
    scheduler.enqueue(item("a", { onDelivered: () => delivered++ }));

    scheduler.noteOutputTranscript("Tracy says");
    scheduler.noteOutputTranscript(" tracy again");
    clock.advance(READING_PAUSE_MS);

    expect(delivered).toBe(1);
  });

  it("does not count a bare backchannel, and re-appends after the window", () => {
    let delivered = 0;
    scheduler.enqueue(item("a", { onDelivered: () => delivered++ }));

    scheduler.noteOutputTranscript("Mm-hmm");
    clock.advance(CONFIRM_WINDOW_MS);

    expect(delivered).toBe(0);
    expect(appended).toHaveLength(2);
  });

  it("drops the item after MAX_DELIVERY_ATTEMPTS unconfirmed appends", () => {
    scheduler.enqueue(item("a", {}));
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS + 2; i++) {
      clock.advance(CONFIRM_WINDOW_MS + 1_000);
    }

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(scheduler.pendingCount()).toBe(0);
  });
});

describe("giving up", () => {
  it("runs onGivenUp once after the last unconfirmed append, and never onDelivered", () => {
    const onGivenUp = vi.fn();
    let delivered = 0;
    scheduler.enqueue(item("a", { onGivenUp, onDelivered: () => delivered++ }));

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS - 1; i++) {
      clock.advance(CONFIRM_WINDOW_MS);
    }
    expect(onGivenUp).not.toHaveBeenCalled();
    clock.advance(CONFIRM_WINDOW_MS);
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
    expect(delivered).toBe(0);
    expect(scheduler.pendingCount()).toBe(0);
  });

  const OTHER = "Let me think about something else.";

  it("tells onGivenUp true for other words, and does not say the item again", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));

    scheduler.noteOutputTranscript(OTHER);
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appended).toHaveLength(1);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("tells onGivenUp false for only a backchannel after each append", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      scheduler.noteOutputTranscript("Mm-hmm.");
      clock.advance(CONFIRM_WINDOW_MS);
    }

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("tells onGivenUp true when words came before a handoff and every append after it is refused", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    voiceReads(OTHER);
    scheduler.handoff();
    scheduler.setReady(true);

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      scheduler.noteAppendRefused(`append-${appended.length}`);
    }

    expect(appended).toHaveLength(1 + MAX_DELIVERY_ATTEMPTS);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });
});

describe("relabel", () => {
  it("changes the delegation of a queued item before it is appended", () => {
    scheduler.noteOutputLevel(true);
    scheduler.enqueue(item("a", {}));
    scheduler.relabel("a", "d-new");
    scheduler.noteOutputLevel(false);

    expect(appended).toEqual([{ text: "reply a", delegationId: "d-new" }]);
  });

  it("is a no-op for the item already in flight", () => {
    scheduler.enqueue(item("a", {}));
    scheduler.relabel("a", "d-new");
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appended).toEqual([
      { text: "reply a", delegationId: "d-a" },
      { text: "reply a", delegationId: "d-a" },
    ]);
  });
});

describe("withdraw", () => {
  it("never appends a queued item", () => {
    scheduler.noteInputTranscript();
    scheduler.enqueue(item("a", {}));
    scheduler.enqueue(item("b", {}));

    expect(scheduler.withdraw("a")).toBe("unappended");
    expect(scheduler.withdraw("a")).toBe("absent");
    clock.advance(INPUT_ACTIVE_WINDOW_MS);

    expect(appended).toEqual([{ text: "reply b", delegationId: "d-b" }]);
  });

  it("never re-appends an item in flight after its confirm window, and runs neither callback", () => {
    const onDelivered = vi.fn();
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onDelivered, onGivenUp }));
    expect(appended).toHaveLength(1);

    expect(scheduler.withdraw("a")).toBe("appended");
    clock.advance(CONFIRM_WINDOW_MS * (MAX_DELIVERY_ATTEMPTS + 1));
    // Even the words it was waiting for prove nothing now.
    scheduler.noteOutputTranscript("Tracy says hello");

    expect(appended).toHaveLength(1);
    expect(onDelivered).not.toHaveBeenCalled();
    expect(onGivenUp).not.toHaveBeenCalled();
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("reports an appended item waiting for retry", () => {
    scheduler.enqueue(item("a", {}));
    scheduler.setReady(false);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(1);
    expect(scheduler.withdraw("a")).toBe("appended");
    scheduler.setReady(true);
    expect(appended).toHaveLength(1);
  });

  it("lets the next item go once the playback facts are clear, without waiting out the confirm window", () => {
    scheduler.enqueue(item("a", {}));
    scheduler.enqueue(item("b", {}));
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("reply a");

    scheduler.withdraw("a");
    expect(appended).toHaveLength(1);

    scheduler.noteOutputLevel(false);
    expect(appended).toHaveLength(1);
    clock.advance(OUTPUT_HANGOVER_MS);

    expect(appended).toEqual([
      { text: "reply a", delegationId: "d-a" },
      { text: "reply b", delegationId: "d-b" },
    ]);
    expect(OUTPUT_HANGOVER_MS).toBeLessThan(CONFIRM_WINDOW_MS);
  });
});

describe("a withdrawn item in flight", () => {
  it("keeps the slot until its own output has come and gone, and that output confirms nothing", () => {
    const onDelivered = vi.fn();
    scheduler.enqueue(item("a", { onDelivered }));
    scheduler.enqueue(item("b", {}));

    scheduler.withdraw("a");
    // Nobody speaks, but a's words are still to come.
    expect(scheduler.isClear()).toBe(false);
    expect(appended).toHaveLength(1);

    scheduler.noteOutputTranscript("Tracy says reply a");
    clock.advance(OUTPUT_HANGOVER_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expect(appended.map((entry) => entry.text)).toEqual(["reply a", "reply b"]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("frees the slot when its confirm window ends with no output", () => {
    scheduler.enqueue(item("a", {}));
    scheduler.enqueue(item("b", {}));

    scheduler.withdraw("a");
    clock.advance(CONFIRM_WINDOW_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expect(appended.map((entry) => entry.text)).toEqual(["reply a", "reply b"]);
  });

  it("does not come back after a handoff", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    scheduler.withdraw("a");

    scheduler.handoff();
    scheduler.setReady(true);
    clock.advance(CONFIRM_WINDOW_MS * (MAX_DELIVERY_ATTEMPTS + 1));

    expect(appended).toEqual([{ text: "reply a", delegationId: "d-a" }]);
    expect(scheduler.pendingCount()).toBe(0);
    expect(onGivenUp).not.toHaveBeenCalled();
  });
});

describe("a bare backchannel", () => {
  it("never confirms an item that itself opens with a backchannel word", () => {
    const text = "Mm-hmm, the deployment completed successfully.";
    const words = confirmationWords({
      botTitle: null,
      threadTitle: null,
      text,
    });
    expect(words).not.toContain("mm-hmm");

    let delivered = 0;
    scheduler.enqueue(
      item("a", {
        text,
        confirmWords: ["mm-hmm", ...words],
        onDelivered: () => delivered++,
      }),
    );

    scheduler.noteOutputTranscript("Mm-hmm.");
    clock.advance(READING_PAUSE_MS);
    expect(delivered).toBe(0);
    expect(scheduler.pendingCount()).toBe(1);

    scheduler.noteOutputTranscript(" The deployment completed successfully.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(delivered).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });
});

describe("single-use speech", () => {
  it("settles an unconfirmed appended item after one deadline without requeueing", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("hold", { retry: false, onGivenUp }));
    scheduler.noteOutputTranscript("One moment.");
    clock.advance(CONFIRM_WINDOW_MS);
    expect(scheduler.pendingCount()).toBe(0);
    expect(scheduler.withdraw("hold")).toBe("absent");
    expect(onGivenUp).toHaveBeenCalledTimes(1);
    clock.advance(CONFIRM_WINDOW_MS * 2);
    expect(appended).toEqual([{ text: "reply hold", delegationId: "d-hold" }]);
  });

  it("keeps a never-appended item through a handoff for its first append", () => {
    scheduler.setReady(false);
    scheduler.enqueue(item("hold", { retry: false }));
    scheduler.handoff();
    expect(appended).toEqual([]);
    scheduler.setReady(true);
    expect(appended).toEqual([{ text: "reply hold", delegationId: null }]);
  });

  it("does not requeue an appended item on handoff", () => {
    scheduler.enqueue(item("hold", { retry: false }));
    scheduler.enqueue(item("reply", {}));
    scheduler.handoff();
    scheduler.setReady(true);
    expect(appended).toEqual([
      { text: "reply hold", delegationId: "d-hold" },
      { text: "reply reply", delegationId: null },
    ]);
  });
});

describe("handoff", () => {
  it("retires old engine facts, requeues the in-flight item unlabelled and waits for ready", () => {
    scheduler.enqueue(item("a", {}));
    scheduler.noteOutputLevel(true);
    expect(appended).toHaveLength(1);
    expect(scheduler.activity().outputPlaying).toBe(true);

    scheduler.handoff();

    expect(scheduler.activity().outputPlaying).toBe(false);
    expect(scheduler.pendingCount()).toBe(1);
    clock.advance(CONFIRM_WINDOW_MS * 2);
    expect(appended).toHaveLength(1);

    scheduler.setReady(true);
    expect(appended).toEqual([
      { text: "reply a", delegationId: "d-a" },
      { text: "reply a", delegationId: null },
    ]);
  });

  it("relabels queued items too and does not dispatch them before ready", () => {
    scheduler.noteOutputLevel(true);
    scheduler.enqueue(item("a", {}));
    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.noteOutputLevel(false);
    expect(appended).toEqual([]);

    scheduler.setReady(true);
    expect(appended).toEqual([{ text: "reply a", delegationId: null }]);
  });
});

describe("a handoff spends delivery attempts", () => {
  it("appends one item at most one time over MAX_DELIVERY_ATTEMPTS across repeated replacements, then drops it", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    for (let cycle = 0; cycle < 5; cycle++) {
      scheduler.handoff();
      scheduler.setReady(true);
    }

    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS + 1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("tells onGivenUp true when words had come in the last attempt", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    // The one replacement that costs no attempt.
    scheduler.handoff();
    scheduler.setReady(true);
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS - 1; i++) {
      clock.advance(CONFIRM_WINDOW_MS);
    }
    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS + 1);
    voiceReads("Let me think about something else.");

    scheduler.handoff();

    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });
});

describe("without a trusted level detector", () => {
  it("holds the next item for the estimated duration of the one in flight", () => {
    scheduler.setLevelDetection(false);
    const longText = "word ".repeat(33).trim();
    scheduler.enqueue(item("a", { priority: "briefing", text: longText }));
    scheduler.enqueue(item("b", {}));
    expect(appended).toHaveLength(1);

    clock.advance(4_000);
    expect(appended).toHaveLength(1);

    clock.advance(estimateSpeechMs(longText) - 4_001);
    expect(appended).toHaveLength(1);

    clock.advance(1);
    expect(appended.map((entry) => entry.text)).toEqual([longText, "reply b"]);
  });
});

describe("the output hangover", () => {
  function afterFirstTranscript(): void {
    scheduler.enqueue(item("a", {}));
    scheduler.noteOutputTranscript("Tracy says reply a");
    scheduler.enqueue(item("b", {}));
    expect(appended).toHaveLength(1);
  }

  it("without a level detector holds the next item well past 700 ms", () => {
    scheduler.setLevelDetection(false);
    afterFirstTranscript();

    clock.advance(OUTPUT_HANGOVER_MS);
    expect(appended).toHaveLength(1);

    clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS - OUTPUT_HANGOVER_MS);
    expect(appended).toHaveLength(2);
  });

  it("with a detector reporting quiet, 700 ms suffices", () => {
    scheduler.setLevelDetection(true);
    afterFirstTranscript();

    clock.advance(OUTPUT_HANGOVER_MS);
    expect(appended).toHaveLength(2);
  });
});

describe("reset", () => {
  it("forgets queued items and every fact, and stays usable", () => {
    scheduler.noteDelegationCreated();
    scheduler.enqueue(item("a", {}));
    expect(scheduler.pendingCount()).toBe(1);

    scheduler.reset();

    expect(scheduler.pendingCount()).toBe(0);
    expect(scheduler.activity()).toEqual({
      inputActiveUntil: null,
      outputPlaying: false,
      ackPending: false,
    });
    scheduler.setReady(true);
    scheduler.enqueue(item("b", {}));
    expect(appended).toEqual([{ text: "reply b", delegationId: "d-b" }]);
  });
});

describe("a reset with the last attempt in flight", () => {
  it("does not say the item was given up on", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS - 1; i++) {
      clock.advance(CONFIRM_WINDOW_MS);
    }
    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);

    scheduler.reset();

    expect(onGivenUp).not.toHaveBeenCalled();
  });
});

describe("one text at a time", () => {
  const TEXT = "The invoice migration is ready for review.";

  function halfRead(): void {
    scheduler.enqueue(item("a", { text: TEXT, confirmWords: ["invoice"] }));
    scheduler.enqueue(item("b", {}));
    scheduler.noteOutputTranscript("The invoice migration");
  }

  it("holds the next item through a silent pause inside a reading, and lets it go soon after the text's end is heard", () => {
    halfRead();
    clock.advance(2_100);
    expect(appended).toHaveLength(1);

    scheduler.noteOutputTranscript(" is ready for review.");
    clock.advance(OUTPUT_HANGOVER_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expect(appended.map((entry) => entry.text)).toEqual([TEXT, "reply b"]);
  });

  it("lets the next item go once a reading cut short has been quiet for the reading pause, not before", () => {
    halfRead();
    scheduler.noteOutputLevel(true);
    clock.advance(1_000);
    scheduler.noteInputTranscript();
    scheduler.noteOutputLevel(false);

    clock.advance(READING_PAUSE_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expect(appended.map((entry) => entry.text)).toEqual([TEXT, "reply b"]);
  });
});

describe("an ending heard before the end", () => {
  const passage = (word: string): string =>
    `${`${word} `.repeat(200).trim()}. Tests passed.`;

  it.each([OUTPUT_HANGOVER_MS, 2_000])(
    "holds the next item until the second text is read, the voice pausing %i ms between two that end alike",
    (pause) => {
      const first = passage("alpha");
      const second = passage("bravo");
      scheduler.enqueue(item("a", { text: `${first} ${second}` }));
      scheduler.enqueue(item("b", {}));

      scheduler.noteOutputTranscript(first);
      clock.advance(pause);
      expect(appended.map((entry) => entry.text)).toEqual([first, second]);

      scheduler.noteOutputTranscript(second);
      clock.advance(OUTPUT_HANGOVER_MS);
      expect(appended.map((entry) => entry.text)).toEqual([
        first,
        second,
        "reply b",
      ]);
    },
  );

  it.each([OUTPUT_HANGOVER_MS, 2_000])(
    "holds the next item through a %i ms pause after words that also end the text",
    (pause) => {
      const text =
        "All tests passed. I then shipped the release, and after the deploy all tests passed.";
      scheduler.enqueue(item("a", { text, confirmWords: ["tests"] }));
      scheduler.enqueue(item("b", {}));

      scheduler.noteOutputTranscript("All tests passed.");
      clock.advance(pause);
      expect(appended).toHaveLength(1);

      scheduler.noteOutputTranscript(
        " I then shipped the release, and after the deploy all tests passed.",
      );
      clock.advance(OUTPUT_HANGOVER_MS);
      expect(appended.map((entry) => entry.text)).toEqual([text, "reply b"]);
    },
  );
});

/** Real readings: each piece of the transcript, with its ms since the hand-over. */
const RECORDINGS: ReadonlyArray<{
  readonly said: string;
  readonly text: string;
  readonly pieces: ReadonlyArray<readonly [number, string]>;
  /** How long after the last piece the voice is done with the text. */
  readonly doneAfterMs: number;
  /** The person speaks as the last piece comes. */
  readonly personCutsIn: boolean;
}> = [
  {
    said: "a permission ask, its symbols spelled out",
    text: "Allow: Clean and build, rm -rf build/old && npm run build -- --no-cache. Is that right?",
    pieces: [
      [624, " Allow:"],
      [843, " Clean"],
      [1035, " and"],
      [1136, " build,"],
      [1872, " rm"],
      [2267, " -rf"],
      [3272, " build/"],
      [3435, "old"],
      [4661, " ampers"],
      [4853, "and"],
      [5275, " ampers"],
      [5451, "and"],
      [6080, " npm"],
      [7072, " run"],
      [7248, " build"],
      [7851, " --"],
      [8864, " --no"],
      [9035, "-cache."],
      [10485, " Is that"],
      [10661, " right?"],
    ],
    doneAfterMs: OUTPUT_HANGOVER_MS,
    personCutsIn: false,
  },
  {
    said: "a question with numbered options",
    text: "Which environment should I restart? The options are: one, Development; two, Staging, recommended; three, Production.",
    pieces: [
      [533, " Which"],
      [704, " environment"],
      [1333, " should"],
      [1520, " I restart"],
      [1701, "?"],
      [2117, " The"],
      [2283, " options"],
      [2699, " are:"],
      [3323, " one,"],
      [3701, " Development;"],
      [4517, " two,"],
      [4923, " Staging"],
      [5099, ","],
      [5712, " recommended;"],
      [6523, " three,"],
      [7109, " Production."],
    ],
    doneAfterMs: OUTPUT_HANGOVER_MS,
    personCutsIn: false,
  },
  {
    said: "a reply the person cut short",
    text: "The support queue is in good shape today. Eleven tickets came in overnight and nine of them are closed. One of the open ones is a refund that needs your approval, and the other is a login problem on an old phone. The average first reply took six minutes. The only thing I would watch is a small rise in questions about the new billing page.",
    pieces: [
      [517, "The support"],
      [923, " queue"],
      [1349, " is in"],
      [1552, " good"],
      [1749, " shape"],
      [1904, " today."],
      [2715, " Eleven"],
    ],
    doneAfterMs: READING_PAUSE_MS,
    personCutsIn: true,
  },
];

describe("recorded readings", () => {
  it.each(RECORDINGS)(
    "holds the next item until the voice is done with $said",
    ({ text, pieces, doneAfterMs, personCutsIn }) => {
      scheduler.enqueue(
        item("a", {
          text,
          confirmWords: confirmationWords({
            botTitle: null,
            threadTitle: null,
            text,
          }),
        }),
      );
      scheduler.enqueue(item("b", {}));

      if (personCutsIn) scheduler.noteOutputLevel(true);
      let at = 0;
      for (const [ms, words] of pieces) {
        clock.advance(ms - at);
        at = ms;
        scheduler.noteOutputTranscript(words);
        expect(appended).toHaveLength(1);
      }
      if (personCutsIn) {
        scheduler.noteInputTranscript();
        scheduler.noteOutputLevel(false);
      }
      clock.advance(doneAfterMs - 1);
      expect(appended).toHaveLength(1);
      clock.advance(1);

      expect(appended.map((entry) => entry.text)).toEqual([text, "reply b"]);
    },
  );
});

describe("a handoff during a reading", () => {
  const first = `${"alpha ".repeat(200).trim()}.`;
  const second = `${"bravo ".repeat(200).trim()}.`;

  function replaceEngine(): void {
    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);
  }

  function longThenShort(onDelivered: () => void): void {
    scheduler.enqueue(item("a", { text: `${first} ${second}`, onDelivered }));
    scheduler.enqueue(item("b", {}));
  }

  const BUILT = "The build is done.";
  const PASSED = "Every test passed on the branch.";
  const ASKED = "I will open the request now.";
  const REPORT = `${BUILT} ${PASSED} ${ASKED}`;
  const NUMBERED = `Version 100 is built. ${PASSED} ${ASKED}`;
  const JAPANESE_REPORT =
    "ビルドが終わりました。テストはすべて通りました。次に依頼を開きます。";

  it.each([
    {
      cut: "at the first word of the second sentence",
      text: REPORT,
      heard: `${BUILT} Every`,
      again: `${PASSED} ${ASKED}`,
    },
    {
      cut: "right after a sentence's last word",
      text: REPORT,
      heard: "The build is done. Every test passed on the branch",
      again: `${PASSED} ${ASKED}`,
    },
    {
      cut: "in the first sentence",
      text: REPORT,
      heard: "The build",
      again: REPORT,
    },
    { cut: "before any of it", text: REPORT, heard: "", again: REPORT },
    {
      cut: "in Japanese, which puts no space after a sentence",
      text: JAPANESE_REPORT,
      heard: "ビルドが終わりました。テストは",
      again: "テストはすべて通りました。次に依頼を開きます。",
    },
    {
      cut: "in the third sentence, past a word of the first read another way",
      text: NUMBERED,
      heard: `Version one hundred is built. ${PASSED} I will open`,
      again: NUMBERED,
    },
    {
      cut: "after a title, whose full stop ends no sentence",
      text: "I spoke to Dr. Patel about it. They agreed to the change.",
      heard: "I spoke to Dr. Patel about",
      again: "I spoke to Dr. Patel about it. They agreed to the change.",
    },
    {
      cut: "after a sentence that ends in a closing quote",
      text: 'The log says "ready to ship." I will open the request.',
      heard: 'The log says "ready to ship." I will',
      again: "I will open the request.",
    },
  ])(
    "goes on from the sentence reached when cut $cut",
    ({ text, heard, again }) => {
      const onDelivered = vi.fn();
      scheduler.enqueue(
        item("a", {
          text,
          confirmWords: confirmationWords({
            botTitle: null,
            threadTitle: null,
            text,
          }),
          onDelivered,
        }),
      );
      scheduler.enqueue(item("b", {}));
      voiceReads(heard);

      replaceEngine();
      expect(appended.map((entry) => entry.text)).toEqual([text, again]);
      readLast();

      expect(appended.map((entry) => entry.text)).toEqual([
        text,
        again,
        "reply b",
      ]);
      expect(onDelivered).toHaveBeenCalledTimes(1);
    },
  );

  it("goes again from its start when it only counts whole, though two sentences of it sounded", () => {
    const text = `${BUILT} ${PASSED} Allow or deny?`;
    scheduler.enqueue(item("a", { text, closing: "Allow or deny?" }));
    voiceReads(`${BUILT} ${PASSED}`);

    replaceEngine();

    expect(appended.map((entry) => entry.text)).toEqual([text, text]);
  });

  it.each([
    {
      sound: "its words came before any of its sound",
      watched: true,
      play: (): void => {
        scheduler.noteOutputTranscript(`${BUILT} Every`);
        scheduler.noteOutputLevel(true);
        clock.advance(1_500);
      },
    },
    {
      sound: "only the voice's own line sounded before its words",
      watched: true,
      play: (): void => {
        scheduler.noteOutputTranscript("One moment.");
        scheduler.noteOutputLevel(true);
        clock.advance(1_100);
        scheduler.noteOutputLevel(false);
        scheduler.noteOutputTranscript(` ${BUILT} Every`);
      },
    },
    {
      sound: "no detector heard any of it",
      watched: false,
      play: (): void => {
        scheduler.noteOutputTranscript(`${BUILT} Every`);
        clock.advance(2_000);
        scheduler.noteOutputTranscript(" test");
      },
    },
    {
      sound: "the detector was lost during it",
      watched: true,
      play: (): void => {
        scheduler.noteOutputTranscript(`${BUILT} Every`);
        scheduler.noteOutputLevel(true);
        clock.advance(1_000);
        scheduler.setLevelDetection(false);
        clock.advance(1_000);
        scheduler.noteOutputTranscript(" test");
      },
    },
    {
      sound: "no detector can tell that its last word was said",
      watched: false,
      play: (): void => {
        scheduler.noteOutputTranscript(`${BUILT} ${PASSED}`);
        clock.advance(2_000);
        scheduler.noteOutputTranscript(` ${ASKED}`);
        clock.advance(500);
      },
    },
  ])("goes again from its start when $sound", ({ watched, play }) => {
    scheduler.setLevelDetection(watched);
    scheduler.enqueue(item("a", { text: REPORT }));
    replyWaiting();
    play();

    replaceEngine();
    expect(appended.map((entry) => entry.text)).toEqual([REPORT, REPORT]);
    readLast();

    expectOnlyTheReplyAfter(REPORT, REPORT);
  });

  it("follows what was left of a text with the item's next chunk, then the next item", () => {
    const sentence = (word: string): string =>
      `${`${word} `.repeat(100).trim()}.`;
    const opening = `${sentence("alpha")} ${sentence("delta")} ${sentence("gamma")}`;
    const onDelivered = vi.fn();
    expect(chunkText(`${opening} ${second}`, CHUNK_MAX_CHARS)).toEqual([
      opening,
      second,
    ]);
    scheduler.enqueue(item("a", { text: `${opening} ${second}`, onDelivered }));
    scheduler.enqueue(item("b", {}));
    voiceReads(`${sentence("alpha")} delta delta`);

    replaceEngine();
    readLast();
    expect(onDelivered).not.toHaveBeenCalled();
    readLast();

    expect(appended.map((entry) => entry.text)).toEqual([
      opening,
      `${sentence("delta")} ${sentence("gamma")}`,
      second,
      "reply b",
    ]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("keeps the hand-over limit across replacements that each get a sentence further", () => {
    const sentences = [
      "Alpha is built.",
      "Bravo is tested.",
      "Delta is merged.",
      "Gamma is shipped.",
      "Omega is watched.",
    ];
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { text: sentences.join(" "), onGivenUp }));
    scheduler.enqueue(item("b", {}));

    for (let cycle = 0; cycle <= MAX_DELIVERY_ATTEMPTS; cycle++) {
      const [nextWord] = sentences[cycle + 1].split(" ");
      voiceReads(`${sentences[cycle]} ${nextWord}`);
      replaceEngine();
    }

    expect(appended.map((entry) => entry.text)).toEqual([
      ...Array.from({ length: 1 + MAX_DELIVERY_ATTEMPTS }, (_, from) =>
        sentences.slice(from).join(" "),
      ),
      "reply b",
    ]);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("does not repeat a text already read through", () => {
    longThenShort(() => {});
    voiceReads(first);

    replaceEngine();
    readLast();

    expect(appended.map((entry) => entry.text)).toEqual([
      first,
      second,
      "reply b",
    ]);
  });

  it("does not take up a text the person had cut short", () => {
    const onDelivered = vi.fn();
    longThenShort(onDelivered);
    voiceReads("alpha alpha alpha");
    scheduler.noteInputTranscript();

    replaceEngine();

    expect(appended.map((entry) => entry.text)).toEqual([first, "reply b"]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });
});

describe("words that come slowly or late", () => {
  // One sentence with no space in it, some 25 s to say by its estimate.
  const JAPANESE = `${"長い文章を読み上げる".repeat(10)}。`;

  function japaneseThenShort(onDelivered: (() => void) | null): void {
    scheduler.enqueue(
      item("a", {
        text: JAPANESE,
        onDelivered,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text: JAPANESE,
        }),
      }),
    );
    scheduler.enqueue(item("b", {}));
  }

  it.each([
    { detector: "with", watched: true },
    { detector: "without", watched: false },
  ])(
    "hands a long Japanese sentence over once while it comes in small pieces, $detector a level detector",
    ({ watched }) => {
      scheduler.setLevelDetection(watched);
      japaneseThenShort(null);
      if (watched) scheduler.noteOutputLevel(true);

      for (let at = 0; at < JAPANESE.length; at += 5) {
        clock.advance(watched ? 600 : 1_050);
        scheduler.noteOutputTranscript(JAPANESE.slice(at, at + 5));
        expect(appended).toHaveLength(1);
      }
      if (watched) scheduler.noteOutputLevel(false);
      // Past the text's estimated time, which ends just after the last piece.
      clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS + 100);

      expect(appended.map((entry) => entry.text)).toEqual([
        JAPANESE,
        "reply b",
      ]);
    },
  );

  it.each([
    { detector: "with", watched: true },
    { detector: "without", watched: false },
  ])(
    "hands a Thai text over once while it is read for longer than its estimate, $detector a level detector",
    ({ watched }) => {
      const thai = "ภาษาไทยเขียนติดกันโดยไม่เว้นวรรค".repeat(20).slice(0, 500);
      const starts = Array.from({ length: 50 }, (_, index) => index * 10);
      expect(starts.length * 1_000).toBeGreaterThan(estimateSpeechMs(thai));
      scheduler.setLevelDetection(watched);
      scheduler.enqueue(item("a", { text: thai }));
      replyWaiting();
      if (watched) scheduler.noteOutputLevel(true);

      for (const start of starts) {
        clock.advance(1_000);
        scheduler.noteOutputTranscript(thai.slice(start, start + 10));
        expect(appended.map((entry) => entry.text)).toEqual([thai]);
      }
      if (watched) scheduler.noteOutputLevel(false);
      clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS);

      expect(appended.map((entry) => entry.text)).toEqual([thai, "reply b"]);
    },
  );

  it("waits out a silent start longer than the confirm window, within the text's estimate", () => {
    japaneseThenShort(null);
    const silence = CONFIRM_WINDOW_MS + 2_000;
    expect(silence).toBeLessThan(estimateSpeechMs(JAPANESE));

    clock.advance(silence);
    scheduler.noteOutputTranscript(JAPANESE);
    clock.advance(OUTPUT_HANGOVER_MS);

    expect(appended.map((entry) => entry.text)).toEqual([JAPANESE, "reply b"]);
  });

  it("counts words that come after its time ran out while the person spoke", () => {
    const onDelivered = vi.fn();
    scheduler.enqueue(item("a", { onDelivered }));
    clock.advance(CONFIRM_WINDOW_MS - 500);
    scheduler.noteInputTranscript();
    clock.advance(500);

    scheduler.noteOutputTranscript("reply a");
    clock.advance(INPUT_ACTIVE_WINDOW_MS);

    expect(appended).toHaveLength(1);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("does not start a Japanese sentence again when the person cuts in within its first clause", () => {
    const onDelivered = vi.fn();
    japaneseThenShort(onDelivered);
    voiceReads(JAPANESE.slice(0, 12));
    scheduler.noteInputTranscript();
    scheduler.noteOutputLevel(false);

    clock.advance(READING_PAUSE_MS);

    expect(appended.map((entry) => entry.text)).toEqual([JAPANESE, "reply b"]);
    expect(onDelivered).not.toHaveBeenCalled();
  });
});

describe("a level detector lost while it reported sound", () => {
  it("lets a waiting item go at once", () => {
    scheduler.noteOutputLevel(true);
    scheduler.enqueue(item("a", {}));
    expect(appended).toHaveLength(0);

    scheduler.setLevelDetection(false);

    expect(appended).toHaveLength(1);
  });
});

/** A sentence of its own word, long enough that two cannot share a text. */
const sentences = (word: string): string => `${`${word} `.repeat(200).trim()}.`;

/** The voice reads the text it was last handed, and falls quiet. */
function readLast(): void {
  scheduler.noteOutputTranscript(appended[appended.length - 1].text);
  clock.advance(OUTPUT_HANGOVER_MS);
}

/** A second reply, waiting behind what the case is about. */
function replyWaiting(): void {
  scheduler.enqueue(item("b", {}));
}

/** The waiting reply went next, is read, and nothing more is ever handed over. */
function expectOnlyTheReplyAfter(...before: ReadonlyArray<string>): void {
  const all = [...before, "reply b"];
  expect(appended.map((entry) => entry.text)).toEqual(all);
  readLast();
  clock.advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);
  expect(appended.map((entry) => entry.text)).toEqual(all);
  expect(scheduler.pendingCount()).toBe(0);
}

describe("a text the voice spoke for", () => {
  function words(said: string): () => void {
    return () => scheduler.noteOutputTranscript(said);
  }

  it.each([
    {
      form: "a number read in words",
      text: "100",
      voice: words("One hundred."),
    },
    {
      form: "a version read out",
      text: "v2.4.1",
      voice: words("Version two point four point one."),
    },
    {
      form: "a name transcribed another way",
      text: "Siobhán",
      voice: words("Shivawn."),
    },
    {
      form: "sound and no transcript",
      text: "The invoice migration is ready.",
      voice: () => {
        scheduler.noteOutputLevel(true);
        clock.advance(2_000);
        scheduler.noteOutputLevel(false);
      },
    },
    {
      form: "a transcript that stops while the sound goes on",
      text: "The invoice migration is ready.",
      voice: () => {
        scheduler.noteOutputLevel(true);
        scheduler.noteOutputTranscript("The");
        clock.advance(2_000);
        scheduler.noteOutputLevel(false);
      },
    },
    {
      form: "the voice's own line and then sound without words",
      text: "The invoice migration is ready.",
      voice: () => {
        scheduler.noteOutputLevel(true);
        scheduler.noteOutputTranscript("Okay.");
        clock.advance(READING_PAUSE_MS + 1);
        scheduler.noteOutputLevel(false);
      },
    },
    {
      form: "a text that is the voice's own line, read as it is",
      text: "Okay, got it.",
      voice: words("Okay, got it."),
    },
  ])("is handed over once and given up as heard: $form", ({ text, voice }) => {
    const onDelivered = vi.fn();
    const onGivenUp = vi.fn();
    scheduler.enqueue(
      item("a", {
        text,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
        onDelivered,
        onGivenUp,
      }),
    );
    replyWaiting();

    voice();
    clock.advance(READING_PAUSE_MS);

    expectOnlyTheReplyAfter(text);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("holds the next reply while a number is still being read another way", () => {
    const text = "The release code is 123. One two three.";
    scheduler.enqueue(
      item("a", {
        text,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
      }),
    );
    replyWaiting();

    scheduler.noteOutputTranscript("The release code is one two three");
    clock.advance(2_000);
    expect(appended).toHaveLength(1);

    scheduler.noteOutputTranscript(". One two three.");
    clock.advance(READING_PAUSE_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expectOnlyTheReplyAfter(text);
  });

  it("is not handed over again by a handoff once it has sounded to its end", () => {
    const onDelivered = vi.fn();
    scheduler.enqueue(
      item("a", {
        text: "42",
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text: "42",
        }),
        onDelivered,
      }),
    );
    replyWaiting();
    voiceReads("Forty-two.");

    scheduler.handoff();
    scheduler.setReady(true);

    expectOnlyTheReplyAfter("42");
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });
});

describe("sound after one of the voice's own lines", () => {
  const TEXT = "The invoice migration is ready.";

  function gotItWithAReplyWaiting(
    onGivenUp: (heard: boolean) => void,
    onDelivered: () => void,
  ): void {
    scheduler.enqueue(
      item("a", {
        text: TEXT,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text: TEXT,
        }),
        onGivenUp,
        onDelivered,
      }),
    );
    replyWaiting();
    scheduler.noteOutputTranscript("Got it.");
  }

  /** Sound with no words, the person speaking during it or not. */
  function soundFor(ms: number, speaking: boolean): void {
    scheduler.noteOutputLevel(true);
    clock.advance(ms / 2);
    if (speaking) scheduler.noteInputTranscript();
    clock.advance(ms / 2);
    scheduler.noteOutputLevel(false);
  }

  function aSecondSound(speaking: boolean): void {
    soundFor(500, false);
    clock.advance(OWN_LINE_BEGINS_WITHIN_MS);
    soundFor(speaking ? 300 : 2_000 + SPEAKING_HANGOVER_MS, speaking);
  }

  function oneLongSound(speaking: boolean): void {
    clock.advance(200);
    soundFor(OWN_LINE_ENDS_WITHIN_MS + 100, speaking);
  }

  it.each([
    {
      sound: "a second sound that begins late",
      play: aSecondSound,
      person: "speaking",
      speaking: true,
    },
    {
      sound: "one sound that ends late",
      play: oneLongSound,
      person: "speaking",
      speaking: true,
    },
    {
      sound: "a second sound that begins late",
      play: aSecondSound,
      person: "silent",
      speaking: false,
    },
    {
      sound: "one sound that ends late",
      play: oneLongSound,
      person: "silent",
      speaking: false,
    },
  ])("takes $sound for the reply, the person $person", ({ play, speaking }) => {
    const onGivenUp = vi.fn();
    const onDelivered = vi.fn();
    gotItWithAReplyWaiting(onGivenUp, onDelivered);

    play(speaking);
    clock.advance(READING_PAUSE_MS);

    expectOnlyTheReplyAfter(TEXT);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("keeps the reply's sound when the voice then says a line of its own", () => {
    const onGivenUp = vi.fn();
    gotItWithAReplyWaiting(onGivenUp, () => {});
    aSecondSound(true);

    scheduler.noteOutputTranscript("Okay.");
    clock.advance(100);
    soundFor(600, false);
    clock.advance(READING_PAUSE_MS);

    expectOnlyTheReplyAfter(TEXT);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each([
    { person: "speaking over it", speaking: true },
    { person: "silent", speaking: false },
  ])(
    "hands the reply over again after the line's own sound, the person $person",
    ({ speaking }) => {
      const onGivenUp = vi.fn();
      gotItWithAReplyWaiting(onGivenUp, () => {});

      clock.advance(200);
      soundFor(1_300, speaking);
      clock.advance(CONFIRM_WINDOW_MS);

      expect(appended.map((entry) => entry.text)).toEqual([TEXT, TEXT]);
      expect(onGivenUp).not.toHaveBeenCalled();
    },
  );
});

describe("a reply the voice did not read", () => {
  const TEXT =
    "The invoice was paid yesterday. The next one is due in March. I set a reminder for it.";
  const SIDEBAR_PLAN =
    "Here is the plan:\nFix the sidebar.\nShip the search change.\nWrite the notes.";
  /** How long after the hand-over a recorded sound begins. */
  const SOUND_BEGINS_MS = 900;
  const LONG_REPLY = "The build finished without any errors. "
    .repeat(31)
    .trim();
  const RUSSIAN =
    "Счет оплатили вчера, а следующий платеж будет только в марте.";
  const RUSSIAN_IN_LATIN =
    "Schet oplatili vchera, a sleduyushchiy platezh budet tolko v marte.";

  function replyThenAnother(
    text: string,
    onDelivered: (() => void) | null,
    onGivenUp: (heard: boolean) => void,
  ): void {
    scheduler.enqueue(
      item("a", {
        text,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
        onDelivered,
        onGivenUp,
      }),
    );
    replyWaiting();
  }

  function appendedTexts(): string[] {
    return appended.map((entry) => entry.text);
  }

  /** The voice says `words`, and its sound is over. */
  function voiceSays(words: string): void {
    scheduler.noteOutputTranscript(words);
    scheduler.noteOutputLevel(true);
    clock.advance(300 + SPEAKING_HANGOVER_MS);
    scheduler.noteOutputLevel(false);
  }

  interface Recording {
    readonly heardAs: string;
    readonly text: string;
    /** Each piece of the transcript, with its ms since the hand-over. */
    readonly pieces: ReadonlyArray<readonly [number, string]>;
    readonly soundMs: number;
    readonly personSpeaks: boolean;
  }

  /** Plays a recording on the test's clock; returns when its last event was. */
  function play({ pieces, soundMs, personSpeaks }: Recording): number {
    const events = pieces.map(([at, words]) => ({
      at,
      run: () => scheduler.noteOutputTranscript(words),
    }));
    events.push(
      {
        at: SOUND_BEGINS_MS,
        run: () => scheduler.noteOutputLevel(true),
      },
      {
        at: SOUND_BEGINS_MS + soundMs + SPEAKING_HANGOVER_MS,
        run: () => scheduler.noteOutputLevel(false),
      },
    );
    if (personSpeaks) {
      events.push({
        at: SOUND_BEGINS_MS,
        run: () => scheduler.noteInputTranscript(),
      });
    }
    let now = 0;
    for (const event of events.sort((a, b) => a.at - b.at)) {
      clock.advance(event.at - now);
      now = event.at;
      event.run();
    }
    return now;
  }

  /** The whole of `text` sounds, and is transcribed as `heardAs`. */
  function soundedWhole(text: string, heardAs: string): Recording {
    return {
      heardAs,
      text,
      pieces: [[600, heardAs]],
      soundMs: text.normalize("NFC").length * 67,
      personSpeaks: false,
    };
  }

  /** A moment's sound, transcribed as `words`. */
  function onlySaid(text: string, words: string): Recording {
    return {
      heardAs: words,
      text,
      pieces: [[600, words]],
      soundMs: 300,
      personSpeaks: false,
    };
  }

  it.each<Recording>([
    {
      heardAs: "a question of the voice's own",
      text: SIDEBAR_PLAN,
      pieces: [
        [600, "Mm. So, what do I do next?"],
        [2_800, " Okay."],
      ],
      soundMs: 2_300,
      personSpeaks: false,
    },
    {
      heardAs: "two words to the person, who speaks",
      text: "Nobody has replied to the survey yet. It went out only this morning. I would wait until Wednesday.",
      pieces: [
        [581, "Could you"],
        [813, " ask"],
        [4_229, "One moment."],
      ],
      soundMs: 400,
      personSpeaks: true,
    },
    {
      heardAs: "a long answer to something else",
      text: "The fix is in settings.json. It is one line. You can see it on screen.",
      pieces: [
        [523, "Hey."],
        [1_300, " I think I messed something."],
        [2_700, " My build keeps failing,"],
        [4_300, " and I've got this error"],
        [5_909, " about a missing dependency."],
        [7_707, " Okay."],
      ],
      soundMs: 6_800,
      personSpeaks: false,
    },
    {
      heardAs: "sound without words, too short for it",
      text: SIDEBAR_PLAN,
      pieces: [],
      soundMs: 1_200,
      personSpeaks: false,
    },
    {
      heardAs: "lines of the voice's own, the person speaking",
      text: "I read the contract. The price is fixed for two years. Either side can leave with a month's notice.",
      pieces: [
        [517, "Yeah."],
        [4_309, "One moment."],
      ],
      soundMs: 200,
      personSpeaks: true,
    },
    {
      heardAs: "its first words alone",
      text: TEXT,
      pieces: [[779, " The invoice"]],
      soundMs: 100,
      personSpeaks: false,
    },
    {
      heardAs: "a greeting and an acknowledgement",
      text: "The report is ready. It covers the last four weeks. The short version is on the first page.",
      pieces: [
        [699, "Hey."],
        [2_008, " Got it."],
      ],
      soundMs: 300,
      personSpeaks: false,
    },
    {
      heardAs: "a greeting and an okay",
      text: "Two tickets are still open. One is about a refund and the other is a login problem. I can draft answers to both.",
      pieces: [
        [587, " Hi."],
        [2_000, " Okay."],
      ],
      soundMs: 300,
      personSpeaks: false,
    },
    {
      heardAs: "a single yeah",
      text: SIDEBAR_PLAN,
      pieces: [[357, " Yeah."]],
      soundMs: 130,
      personSpeaks: false,
    },
    {
      heardAs: "a single hi",
      text: "Word for word, the note says this: the office is closed on Monday. I read it twice.",
      pieces: [[429, "Hi."]],
      soundMs: 300,
      personSpeaks: false,
    },
    {
      heardAs: "its first two fifths and no more",
      text: TEXT,
      pieces: [[600, "The invoice was paid yesterday. The next"]],
      soundMs: 2_300,
      personSpeaks: false,
    },
    {
      heardAs: "a hi, to a reply of four words",
      text: "Nothing changed since yesterday.",
      pieces: [[429, "Hi."]],
      soundMs: 300,
      personSpeaks: false,
    },
    {
      heardAs: "a hi, to a reply of five words",
      text: "Nothing important changed since yesterday.",
      pieces: [[429, "Hi."]],
      soundMs: 300,
      personSpeaks: false,
    },
  ])(
    "goes again before any other reply when all that was heard is $heardAs",
    (recording) => {
      const { text } = recording;
      const onDelivered = vi.fn();
      const onGivenUp = vi.fn();
      replyThenAnother(text, onDelivered, onGivenUp);

      const lastAt = play(recording);
      const dueAt = Math.max(CONFIRM_WINDOW_MS, lastAt + READING_PAUSE_MS);
      clock.advance(dueAt - lastAt);
      expect(appendedTexts()).toEqual([text, text]);

      readLast();
      expectOnlyTheReplyAfter(text, text);
      expect(onDelivered).toHaveBeenCalledTimes(1);
      expect(onGivenUp).not.toHaveBeenCalled();
    },
  );

  it("is given up as unheard after every attempt drew only a greeting", () => {
    const onGivenUp = vi.fn();
    replyThenAnother(TEXT, null, onGivenUp);

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      scheduler.noteOutputTranscript(" Hi.");
      clock.advance(CONFIRM_WINDOW_MS);
    }

    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
    expectOnlyTheReplyAfter(
      ...Array.from({ length: MAX_DELIVERY_ATTEMPTS }, () => TEXT),
    );
  });

  it("goes again when the person speaks only after the voice had stopped", () => {
    replyThenAnother(TEXT, null, () => {});
    voiceSays("The invoice");
    clock.advance(READING_PAUSE_MS);

    scheduler.noteInputTranscript();
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appendedTexts()).toEqual([TEXT, TEXT]);
  });

  it("is handed over once when its reading stalls and then goes on to its end", () => {
    const opening = "The invoice";
    replyThenAnother(TEXT, null, () => {});
    scheduler.noteOutputTranscript(opening);
    clock.advance(READING_PAUSE_MS + 1_000);
    expect(appendedTexts()).toEqual([TEXT]);

    scheduler.noteOutputTranscript(TEXT.slice(opening.length));
    clock.advance(OUTPUT_HANGOVER_MS);

    expectOnlyTheReplyAfter(TEXT);
  });

  it("is not read twice when its numbers are transcribed in digits", () => {
    const text = "Two million four hundred thousand dollars were paid today.";
    replyThenAnother(text, null, () => {});

    scheduler.noteOutputTranscript("$2,400,000 were paid today.");
    clock.advance(CONFIRM_WINDOW_MS);

    expectOnlyTheReplyAfter(text);
  });

  it("goes again with no level detector", () => {
    scheduler.setLevelDetection(false);
    replyThenAnother(TEXT, null, () => {});

    scheduler.noteOutputTranscript("Yeah.");
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appendedTexts()).toEqual([TEXT, TEXT]);
  });

  it("goes again from the one text of two that was not read", () => {
    const first = sentences("alpha");
    const second = sentences("bravo");
    const onDelivered = vi.fn();
    replyThenAnother(`${first} ${second}`, onDelivered, () => {});
    readLast();

    scheduler.noteOutputTranscript(" Hi.");
    clock.advance(estimateSpeechMs(second));
    expect(appendedTexts()).toEqual([first, second, second]);
    expect(onDelivered).not.toHaveBeenCalled();

    readLast();
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expectOnlyTheReplyAfter(first, second, second);
  });

  it("goes again after a lost connection, and is given up as unheard once every later append is refused", () => {
    const onGivenUp = vi.fn();
    replyThenAnother(TEXT, null, onGivenUp);
    voiceSays("Yeah.");
    scheduler.noteInputTranscript();

    scheduler.handoff();
    scheduler.setReady(true);
    expect(appendedTexts()).toEqual([TEXT, TEXT]);

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      scheduler.noteAppendRefused(`append-${appended.length}`);
    }

    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
    expectOnlyTheReplyAfter(
      ...Array.from({ length: 1 + MAX_DELIVERY_ATTEMPTS }, () => TEXT),
    );
  });

  it("lets the next reply go as soon as a line said after a reply cut short is over", () => {
    replyThenAnother(TEXT, null, () => {});
    scheduler.noteOutputLevel(true);
    clock.advance(1_000);
    scheduler.noteOutputTranscript("The invoice");
    scheduler.noteOutputLevel(false);

    clock.advance(2_000);
    scheduler.noteInputTranscript();
    clock.advance(READING_PAUSE_MS - 2_000 + 100);
    scheduler.noteOutputTranscript("Okay.");
    clock.advance(OUTPUT_HANGOVER_MS - 1);
    expect(appendedTexts()).toEqual([TEXT]);
    clock.advance(1);

    expect(appendedTexts()).toEqual([TEXT, "reply b"]);
  });

  it.each([
    {
      way: "days in full",
      text: "Mon 9am, Tue 2pm, Wed 3pm: standup.",
      heardAs: "Monday 9 a.m., Tuesday 2 p.m., Wednesday 3 p.m.: stand-up.",
    },
    {
      way: "a schedule as it is said",
      text: "Mon 9am: standup. Tue 2pm: review.",
      heardAs: "Monday, 9 a.m., stand-up. Tuesday, 2 p.m., review.",
    },
    {
      way: "names in words",
      text: "useCallState, callController, readAloud, voiceStore",
      heardAs: "use call state, call controller, read aloud, voice store",
    },
    {
      way: "words in two",
      text: "Login, signup, logout, checkout.",
      heardAs: "Log in, sign up, log out, check out.",
    },
    {
      way: "words run together",
      text: "Read aloud button, voice store cache.",
      heardAs: "useReadAloudButton, useVoiceStoreCache.",
    },
    {
      way: "short forms in full",
      text: "Approx config: prod, staging, min replicas.",
      heardAs:
        "Approximately configuration, production, staging, minimum replicas.",
    },
    {
      way: "accents in their letters",
      text: "Él está aquí. Después habrá café también.".normalize("NFD"),
      heardAs: "Él está aquí. Después habrá café también.".normalize("NFC"),
    },
  ])(
    "is handed over once when its words are transcribed another way: $way",
    ({ text, heardAs }) => {
      const onGivenUp = vi.fn();
      replyThenAnother(text, null, onGivenUp);

      play(soundedWhole(text, heardAs));
      clock.advance(READING_PAUSE_MS);

      expectOnlyTheReplyAfter(text);
      expect(onGivenUp).not.toHaveBeenCalledWith(false);
    },
  );

  it("goes again once when it sounds whole and is transcribed in another script", () => {
    const onGivenUp = vi.fn();
    replyThenAnother(RUSSIAN, null, onGivenUp);

    play(soundedWhole(RUSSIAN, RUSSIAN_IN_LATIN));
    clock.advance(READING_PAUSE_MS);
    expect(appendedTexts()).toEqual([RUSSIAN, RUSSIAN]);
    play(soundedWhole(RUSSIAN, RUSSIAN_IN_LATIN));
    clock.advance(READING_PAUSE_MS);

    expectOnlyTheReplyAfter(RUSSIAN, RUSSIAN);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("goes a third time when its second reading in another script does not sound", () => {
    replyThenAnother(RUSSIAN, null, () => {});
    play(soundedWhole(RUSSIAN, RUSSIAN_IN_LATIN));
    clock.advance(READING_PAUSE_MS);

    const lastAt = play(onlySaid(RUSSIAN, "Hi."));
    clock.advance(CONFIRM_WINDOW_MS - lastAt);

    expect(appendedTexts()).toEqual([RUSSIAN, RUSSIAN, RUSSIAN]);
  });

  it.each([
    { way: "a day in full", heardAs: "Monday, 9 a.m." },
    { way: "a word in two", heardAs: "So, 9 a.m., stand-up." },
  ])(
    "is over once the person speaks over it, its words transcribed another way: $way",
    ({ heardAs }) => {
      const text = "Mon 9am: standup. Tue 2pm: review.";
      const onGivenUp = vi.fn();
      replyThenAnother(text, null, onGivenUp);

      play({ ...onlySaid(text, heardAs), personSpeaks: true });
      clock.advance(READING_PAUSE_MS);

      expectOnlyTheReplyAfter(text);
      expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
    },
  );

  it("is given up as heard when the person speaks over it twice before it began", () => {
    const onGivenUp = vi.fn();
    replyThenAnother(RUSSIAN, null, onGivenUp);
    const cutShort = {
      ...onlySaid(RUSSIAN, "Schet oplatili"),
      personSpeaks: true,
    };

    clock.advance(CONFIRM_WINDOW_MS - play(cutShort));
    expect(appendedTexts()).toEqual([RUSSIAN, RUSSIAN]);
    clock.advance(CONFIRM_WINDOW_MS - play(cutShort));

    expectOnlyTheReplyAfter(RUSSIAN, RUSSIAN);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("is given up as heard when it sounded whole once and later attempts drew nothing", () => {
    const onGivenUp = vi.fn();
    replyThenAnother(RUSSIAN, null, onGivenUp);
    play(soundedWhole(RUSSIAN, RUSSIAN_IN_LATIN));
    clock.advance(READING_PAUSE_MS);

    for (let i = 1; i < MAX_DELIVERY_ATTEMPTS; i++) {
      clock.advance(CONFIRM_WINDOW_MS);
    }

    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
    expectOnlyTheReplyAfter(
      ...Array.from({ length: MAX_DELIVERY_ATTEMPTS }, () => RUSSIAN),
    );
  });

  it("is given up as heard when a lost connection ends the attempt that sounded whole", () => {
    const onGivenUp = vi.fn();
    replyThenAnother(RUSSIAN, null, onGivenUp);
    // The words keep pace with the sound, so that its end alone proves nothing.
    play({
      ...soundedWhole(RUSSIAN, RUSSIAN_IN_LATIN),
      pieces: [
        [600, "Schet oplatili vchera, a sleduyushchiy"],
        [4_000, " platezh budet tolko v marte."],
      ],
    });

    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      clock.advance(CONFIRM_WINDOW_MS);
    }

    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
    // The attempt the connection took is given back.
    expectOnlyTheReplyAfter(
      ...Array.from({ length: 1 + MAX_DELIVERY_ATTEMPTS }, () => RUSSIAN),
    );
  });

  it("holds a card back no longer than the confirm window after a long reply drew only a hi", () => {
    const card = "Should I merge it?";
    replyThenAnother(LONG_REPLY, null, () => {});
    const lastAt = play(onlySaid(LONG_REPLY, "Hi."));
    scheduler.enqueue(
      item("c", { priority: "ask", text: card, closing: card }),
    );

    clock.advance(CONFIRM_WINDOW_MS - lastAt - 1);
    expect(appendedTexts()).toEqual([LONG_REPLY]);
    clock.advance(1);

    expect(appendedTexts()).toEqual([LONG_REPLY, card]);
  });

  it("keeps a long reply its full time with no level detector", () => {
    scheduler.setLevelDetection(false);
    replyThenAnother(LONG_REPLY, null, () => {});
    scheduler.noteOutputTranscript("Hi.");

    clock.advance(estimateSpeechMs(LONG_REPLY) - 1);
    expect(appendedTexts()).toEqual([LONG_REPLY]);
    clock.advance(1);

    expect(appendedTexts()).toEqual([LONG_REPLY, LONG_REPLY]);
  });

  it("keeps a long item with a closing its full time", () => {
    const closing = "Should I merge it?";
    const text = `${LONG_REPLY} ${closing}`;
    scheduler.enqueue(item("a", { text, closing }));
    const lastAt = play(onlySaid(text, "Okay."));

    clock.advance(estimateSpeechMs(text) - lastAt - 1);
    expect(appendedTexts()).toEqual([text]);
    clock.advance(1);

    expect(appendedTexts()).toEqual([text, text]);
  });
});

describe("a word that comes in two pieces", () => {
  it('reads "Okay" through when it arrives as "Ok" and "ay"', () => {
    const text = "Okay, got it.";
    scheduler.enqueue(
      item("a", {
        text,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
      }),
    );
    replyWaiting();

    scheduler.noteOutputTranscript("Ok");
    scheduler.noteOutputTranscript("ay, got it.");
    clock.advance(OUTPUT_HANGOVER_MS);

    expectOnlyTheReplyAfter(text);
  });
});

describe("the person speaking over a text", () => {
  it("ends it, and only the reply that came after is said", () => {
    const text = "I will go and look at it. Then I will write to you.";
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { text, onGivenUp }));
    voiceReads("I will go");
    scheduler.noteInputTranscript();
    scheduler.noteOutputLevel(false);
    replyWaiting();

    clock.advance(READING_PAUSE_MS);

    expectOnlyTheReplyAfter(text);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(true);
  });

  /** The person speaks a quarter into the reading, and the voice reads on to the end. */
  function speakOverAndReadOn(opening: string): void {
    voiceReads(`${opening} ${"alpha ".repeat(50)}`);
    scheduler.noteInputTranscript();
    voiceReads(`${"alpha ".repeat(149)}alpha.`);
    scheduler.noteOutputLevel(false);
  }

  it("goes on with its item when the voice reads the text to its last word all the same", () => {
    const first = sentences("alpha");
    const second = sentences("bravo");
    scheduler.enqueue(item("a", { text: `${first} ${second}` }));
    replyWaiting();
    speakOverAndReadOn("");

    clock.advance(INPUT_ACTIVE_WINDOW_MS);
    readLast();

    expectOnlyTheReplyAfter(first, second);
  });

  it("ends the rest of its item when the reading could not be followed to the end", () => {
    const first = `100 ${sentences("alpha")}`;
    scheduler.enqueue(item("a", { text: `${first} ${sentences("bravo")}` }));
    replyWaiting();
    speakOverAndReadOn("One hundred");

    clock.advance(READING_PAUSE_MS);

    expectOnlyTheReplyAfter(first);
  });
});

describe("the line owed for words said over a reading", () => {
  const LINE = "Noted.";
  const first = sentences("alpha");
  const second = sentences("bravo");

  beforeEach(() => {
    startScheduler(LINE);
  });

  it("ends a chunked item cut in on while its sound was behind its transcript", () => {
    scheduler.enqueue(item("a", { text: `${first} ${second}` }));
    replyWaiting();
    scheduler.noteOutputTranscript(first);
    scheduler.noteOutputLevel(true);
    clock.advance(2_000);

    scheduler.noteInputTranscript();
    clock.advance(500);
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS);
    expect(appended.map((entry) => entry.text)).toEqual([first, LINE]);
    readLast();

    expectOnlyTheReplyAfter(first, LINE);
  });

  it("comes before the next chunk when the reading goes on to its end", () => {
    scheduler.enqueue(item("a", { text: `${first} ${second}` }));
    replyWaiting();
    voiceReads("alpha ".repeat(50));
    scheduler.noteInputTranscript();
    voiceReads(`${"alpha ".repeat(149)}alpha.`);
    scheduler.noteOutputLevel(false);
    expect(appended.map((entry) => entry.text)).toEqual([first, LINE]);
    readLast();
    readLast();

    expectOnlyTheReplyAfter(first, LINE, second);
  });

  it.each([
    {
      fate: "was never said",
      retire: (): void => clock.advance(CONFIRM_WINDOW_MS),
    },
    {
      fate: "was refused",
      retire: (): void =>
        scheduler.noteAppendRefused(`append-${appended.length}`),
    },
  ])(
    "is asked of a new connection once, before a waiting reply, when the old one's $fate",
    ({ retire }) => {
      const text = "The invoice migration is ready.";
      scheduler.enqueue(item("a", { text }));
      voiceReads("The invoice");
      scheduler.noteInputTranscript();
      scheduler.noteOutputLevel(false);
      clock.advance(READING_PAUSE_MS);
      expect(appended.map((entry) => entry.text)).toEqual([text, LINE]);
      retire();

      scheduler.handoff();
      scheduler.setLevelDetection(true);
      replyWaiting();
      scheduler.setReady(true);
      expect(appended.map((entry) => entry.text)).toEqual([text, LINE, LINE]);
      readLast();

      expectOnlyTheReplyAfter(text, LINE, LINE);
    },
  );

  it("is no item: the last one appended is still what was being read", () => {
    scheduler.enqueue(item("a", { text: "The invoice migration is ready." }));
    voiceReads("The invoice");
    scheduler.noteInputTranscript();
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS);

    expect(appended.map((entry) => entry.text)).toContain(LINE);
    expect(scheduler.lastAppended()).toBe("a");
  });

  it("is not asked for again by speech over it, only by speech over a later reading", () => {
    /** The voice is some words into its text when the person speaks. */
    function speakOver(opening: string): void {
      voiceReads(opening);
      scheduler.noteInputTranscript();
      scheduler.noteOutputLevel(false);
      clock.advance(READING_PAUSE_MS);
    }
    const text = "The invoice migration is ready.";
    scheduler.enqueue(item("a", { text }));
    replyWaiting();

    speakOver("The invoice");
    speakOver("Noted");
    expect(appended.map((entry) => entry.text)).toEqual([
      text,
      LINE,
      "reply b",
    ]);
    speakOver("reply");

    expect(appended.map((entry) => entry.text)).toEqual([
      text,
      LINE,
      "reply b",
      LINE,
    ]);
  });
});

describe("a short opening chunk the person speaks over", () => {
  const OPENING = "Do not.";
  const REST = `${"Bravo ".repeat(333).trim()}.`;

  it.each([
    {
      outcome: "ends the item when too little of it sounded to have been said",
      soundMs: 150,
      next: "reply b",
    },
    {
      outcome: "goes on with the item when it sounded long enough",
      soundMs: 400,
      next: REST,
    },
  ])("$outcome", ({ soundMs, next }) => {
    scheduler.enqueue(item("a", { text: `${OPENING} ${REST}` }));
    replyWaiting();
    scheduler.noteOutputTranscript(OPENING);
    scheduler.noteOutputLevel(true);
    clock.advance(150);
    scheduler.noteInputTranscript();
    // The detector reports the end of a sound that much late.
    clock.advance(soundMs - 150 + SPEAKING_HANGOVER_MS);
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS);

    expect(appended.map((entry) => entry.text)).toEqual([OPENING, next]);
  });
});

describe("the estimate of a transcribed text, with no level detector", () => {
  const TEXT = `${"The build passed on every branch we have today. ".repeat(3)}All is well here now.`;

  it.each([
    { person: "silent", speaks: false, next: "reply b" },
    { person: "owed a line", speaks: true, next: "Noted." },
  ])(
    "holds what comes next until the text can have been said, the person $person",
    ({ speaks, next }) => {
      startScheduler("Noted.");
      scheduler.setLevelDetection(false);
      scheduler.enqueue(item("a", { text: TEXT }));
      replyWaiting();
      const half = TEXT.length / 2;
      scheduler.noteOutputTranscript(TEXT.slice(0, half));
      clock.advance(1_000);
      scheduler.noteOutputTranscript(TEXT.slice(half));
      if (speaks) scheduler.noteInputTranscript();

      clock.advance(estimateSpeechMs(TEXT) - 1_000 - 1);
      expect(appended.map((entry) => entry.text)).toEqual([TEXT]);
      clock.advance(1);

      expect(appended.map((entry) => entry.text)).toEqual([TEXT, next]);
    },
  );
});

describe("a connection replaced after the person cut a reading short", () => {
  const TEXT = "The invoice migration is ready.";
  const LINE = "Noted.";

  /** The voice is some way into the text, a reply waiting, when the person speaks. */
  function cutInOnAReading(): void {
    startScheduler(LINE);
    scheduler.enqueue(item("a", { text: TEXT }));
    replyWaiting();
    voiceReads("The invoice");
    scheduler.noteInputTranscript();
  }

  function replaceEngine(readyAfterMs: number): void {
    scheduler.handoff();
    scheduler.setLevelDetection(true);
    clock.advance(readyAfterMs);
    scheduler.setReady(true);
  }

  it("says the line it owes once the person has been quiet long enough", () => {
    cutInOnAReading();
    clock.advance(1_000);

    replaceEngine(0);
    clock.advance(OWED_LINE_QUIET_MS - 1_000 - 1);
    expect(appended.map((entry) => entry.text)).toEqual([TEXT]);
    clock.advance(1);
    expect(appended.map((entry) => entry.text)).toEqual([TEXT, LINE]);
    readLast();

    expectOnlyTheReplyAfter(TEXT, LINE);
  });

  it("says the line it owes at once when the new connection is ready after that", () => {
    cutInOnAReading();

    replaceEngine(OWED_LINE_QUIET_MS + 1);
    expect(appended.map((entry) => entry.text)).toEqual([TEXT, LINE]);
    readLast();

    expectOnlyTheReplyAfter(TEXT, LINE);
  });

  it("says the line it owes although the voice had read to the last word", () => {
    cutInOnAReading();
    voiceReads(" migration is ready.");

    replaceEngine(0);
    clock.advance(OWED_LINE_QUIET_MS);
    readLast();

    expectOnlyTheReplyAfter(TEXT, LINE);
  });
});

describe("an item put first", () => {
  it("is said before a waiting ask and a waiting focused reply", () => {
    scheduler.noteOutputLevel(true);
    scheduler.enqueue(item("ask", { priority: "ask" }));
    scheduler.enqueue(item("a", {}));
    scheduler.enqueueFirst(item("line", { priority: "briefing" }));

    scheduler.noteOutputLevel(false);
    readLast();
    readLast();
    readLast();

    expect(appended.map((entry) => entry.text)).toEqual([
      "reply line",
      "reply ask",
      "reply a",
    ]);
  });

  it("goes between a reply given up on and the one waiting behind it", () => {
    scheduler.enqueue(
      item("a", {
        onGivenUp: (heard) => {
          if (!heard) scheduler.enqueueFirst(item("line", {}));
        },
      }),
    );
    replyWaiting();

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      scheduler.noteAppendRefused(`append-${appended.length}`);
    }
    readLast();

    expectOnlyTheReplyAfter("reply a", "reply a", "reply a", "reply line");
  });
});

describe("a refused text", () => {
  it("is handed over again at once in smaller texts, one at a time, and delivered", () => {
    const onDelivered = vi.fn();
    const sentence = `${"word ".repeat(100).trim()}.`;
    const text = [sentence, sentence, sentence].join(" ");
    scheduler.enqueue(item("a", { text, confirmWords: ["word"], onDelivered }));
    expect(appended.map((entry) => entry.text)).toEqual([text]);

    scheduler.noteAppendRefused("append-1");

    expect(appended).toHaveLength(2);
    for (let part = 0; part < 3; part++) {
      expect(onDelivered).not.toHaveBeenCalled();
      readLast();
    }
    expect(appended.map((entry) => entry.text)).toEqual([
      text,
      sentence,
      sentence,
      sentence,
    ]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("gives the item up once when every attempt is refused, and never calls it delivered", () => {
    const onDelivered = vi.fn();
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onDelivered, onGivenUp }));

    for (let i = 1; i <= MAX_DELIVERY_ATTEMPTS; i++) {
      scheduler.noteAppendRefused(`append-${i}`);
    }
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
    expect(onDelivered).not.toHaveBeenCalled();
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("tells onGivenUp false when the text before it was read and it is refused to the end", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(
      item("a", {
        text: `${sentences("alpha")} ${sentences("bravo")}`,
        onGivenUp,
      }),
    );
    readLast();
    expect(appended).toHaveLength(2);

    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt++) {
      scheduler.noteAppendRefused(`append-${appended.length}`);
    }
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appended).toHaveLength(1 + MAX_DELIVERY_ATTEMPTS);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("goes again in its place, in halves, before what follows it", () => {
    const onDelivered = vi.fn();
    const first = sentences("alpha");
    const second = sentences("bravo");
    const third = sentences("delta");
    const halves = chunkText(second, second.length / 2);
    scheduler.enqueue(
      item("a", { text: `${first} ${second} ${third}`, onDelivered }),
    );
    readLast();
    scheduler.noteAppendRefused("append-2");

    for (let text = 0; text < halves.length + 1; text++) {
      expect(onDelivered).not.toHaveBeenCalled();
      readLast();
    }

    expect(appended.map((entry) => entry.text)).toEqual([
      first,
      second,
      ...halves,
      third,
    ]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("goes again when the refusal comes after a word of it was heard", () => {
    const text = "The invoice migration is ready.";
    scheduler.enqueue(item("a", { text, confirmWords: ["invoice"] }));
    scheduler.noteOutputTranscript("The invoice");

    scheduler.noteAppendRefused("append-1");
    clock.advance(OUTPUT_HANGOVER_MS);

    expect(appended.map((entry) => entry.text)).toEqual([text, text]);
  });

  it("changes nothing when its id is of no text in flight", () => {
    const onDelivered = vi.fn();
    scheduler.enqueue(item("a", { onDelivered }));
    scheduler.enqueue(item("b", {}));

    scheduler.noteAppendRefused("append-unknown");

    expect(appended).toHaveLength(1);
    expect(scheduler.pendingCount()).toBe(2);
    scheduler.noteOutputTranscript("Tracy says reply a");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("frees the slot of a withdrawn item", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    scheduler.enqueue(item("b", {}));
    scheduler.withdraw("a");

    scheduler.noteAppendRefused("append-1");

    expect(appended.map((entry) => entry.text)).toEqual(["reply a", "reply b"]);
    expect(onGivenUp).not.toHaveBeenCalled();
  });
});

describe("ordering and chunking", () => {
  it("appends ask, then focused, then elsewhere, then briefing", () => {
    scheduler.noteOutputLevel(true);
    for (const priority of [
      "briefing",
      "elsewhere",
      "focused",
      "ask",
    ] as const) {
      scheduler.enqueue(item(priority, { priority, confirmWords: [priority] }));
    }
    const order: string[] = [];
    scheduler.noteOutputLevel(false);
    for (let i = 0; i < 4; i++) {
      order.push(appended[appended.length - 1]?.text ?? "");
      scheduler.noteOutputTranscript(order[i] ?? "");
      clock.advance(1_000);
    }

    expect(order).toEqual([
      "reply ask",
      "reply focused",
      "reply elsewhere",
      "reply briefing",
    ]);
  });

  it("hands a long item over one text of at most CHUNK_MAX_CHARS at a time", () => {
    const sentence = `${"word ".repeat(100).trim()}.`;
    const text = Array.from({ length: 10 }, () => sentence).join(" ");
    const chunks = chunkText(text, CHUNK_MAX_CHARS);
    expect(chunks.length).toBeGreaterThan(1);
    scheduler.enqueue(item("a", { text }));

    for (let chunk = 1; chunk <= chunks.length; chunk++) {
      expect(appended).toHaveLength(chunk);
      readLast();
    }

    expect(appended.map((entry) => entry.text)).toEqual(chunks);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it.each(["enqueue", "enqueueFirst"] as const)(
    "gives up an item with nothing to say as unheard, through %s",
    (method) => {
      const onDelivered = vi.fn();
      const onGivenUp = vi.fn();
      scheduler[method](item("a", { text: "& + %", onDelivered, onGivenUp }));

      expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(false);
      expect(onDelivered).not.toHaveBeenCalled();
      replyWaiting();
      expect(appended.map((entry) => entry.text)).toEqual(["reply b"]);
    },
  );

  it("hands over no piece with nothing to say when a refused text is cut shorter", () => {
    const words = `${"word ".repeat(80)}end.`;
    const text = `${words} ${"👍".repeat(70)}`;
    scheduler.enqueue(item("a", { text }));

    scheduler.noteAppendRefused("append-1");
    readLast();
    readLast();

    const [whole, ...shorter] = appended.map((entry) => entry.text);
    expect(whole).toBe(text);
    expect(shorter).toHaveLength(2);
    expect(shorter.join(" ")).toBe(words);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("runs onDelivered, not onGivenUp, for an item whose last piece has nothing to say", () => {
    const sentence = `${"word ".repeat(399)}end.`;
    const text = `${sentence} 👍`;
    expect(chunkText(text, CHUNK_MAX_CHARS)).toEqual([sentence, "👍"]);
    const onDelivered = vi.fn();
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { text, onDelivered, onGivenUp }));

    readLast();

    expect(appended.map((entry) => entry.text)).toEqual([sentence]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onGivenUp).not.toHaveBeenCalled();
    expect(scheduler.pendingCount()).toBe(0);
  });
});

describe("chunkText", () => {
  it("splits a sentence longer than the limit at word boundaries", () => {
    const chunks = chunkText("alpha beta gamma delta", 11);
    expect(chunks).toEqual(["alpha beta", "gamma delta"]);
  });

  it("splits a word longer than the limit where the limit falls, losing none of it", () => {
    expect(chunkText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("chunkText beyond basic Latin", () => {
  it("cuts Japanese at its sentences, a quarter as many characters to a text", () => {
    const sentence = "これは長い文章の一つです。";
    const text = sentence.repeat(100);

    const chunks = chunkText(text, CHUNK_MAX_CHARS);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      // The spaces that join sentences weigh a quarter of the rest.
      expect(chunk.replaceAll(" ", "").length).toBeLessThanOrEqual(500);
      expect(chunk.endsWith("。")).toBe(true);
    }
    expect(chunks.join("").replaceAll(" ", "")).toBe(text);
  });

  it("never splits a surrogate pair at the cut", () => {
    expect(chunkText("ab😀cd", 5)).toEqual(["ab", "😀c", "d"]);
  });
});

describe("confirmationWords", () => {
  it.each([
    { botTitle: "Tracy", text: "-1000", words: ["tracy", "-1000"] },
    {
      botTitle: null,
      text: "-5",
      words: ["-5", "minus five", "negative five"],
    },
    { botTitle: null, text: "Deploy v1000 on 2026-10-31.", words: ["deploy"] },
    { botTitle: null, text: "2026-10-31", words: ["2026-10-31"] },
    {
      botTitle: null,
      text: "2026-10-31 at 12:30",
      words: ["2026-10-31 at 12:30"],
    },
    { botTitle: "Tracy", text: "v1.2.3", words: ["tracy", "v1.2.3"] },
    { botTitle: "Tracy", text: "Yes.", words: ["tracy", "yes"] },
  ])(
    "keeps a short answer's whole value as proof of $text",
    ({ botTitle, text, words }) => {
      expect(confirmationWords({ botTitle, threadTitle: null, text })).toEqual(
        words,
      );
    },
  );

  it("keeps the bot and thread names and content words, not filler", () => {
    const words = confirmationWords({
      botTitle: "Tracy",
      threadTitle: "Billing fix",
      text: "The invoice migration is ready, please check",
    });
    expect(words).toEqual(
      expect.arrayContaining(["tracy", "billing", "fix", "invoice"]),
    );
    expect(words).not.toContain("please");
  });
});

describe("an item with a closing", () => {
  const READING = "Deploy to staging. Allow or deny?";
  function reading(): {
    readonly onDelivered: Mock;
    readonly onGivenUp: Mock;
  } {
    const onDelivered = vi.fn();
    const onGivenUp = vi.fn();
    scheduler.enqueue(
      item("a", {
        text: READING,
        confirmWords: ["deploy", "staging"],
        closing: "Allow or deny?",
        onDelivered,
        onGivenUp,
      }),
    );
    return { onDelivered, onGivenUp };
  }

  it("is delivered once it was said whole, sounded long enough and fell quiet", () => {
    const { onDelivered } = reading();
    scheduler.noteOutputLevel(true);

    scheduler.noteOutputTranscript("Deploy to staging.");
    scheduler.noteOutputTranscript(" Allow or deny?");
    scheduler.noteOutputTranscript(" Okay.");
    clock.advance(estimateSpeechMs(READING));
    expect(onDelivered).not.toHaveBeenCalled();
    scheduler.noteOutputLevel(false);
    clock.advance(OUTPUT_HANGOVER_MS);

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(1);
  });

  it.each([
    {
      stops: "before the closing words",
      output: "Deploy to staging.",
      after: READING_PAUSE_MS,
    },
    {
      stops: "with nothing but the closing",
      output: "Allow or deny?",
      after: READING_PAUSE_MS,
    },
  ])("spends an attempt on an utterance $stops", ({ output, after }) => {
    const { onDelivered, onGivenUp } = reading();

    for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      expect(appended).toHaveLength(attempt);
      expect(onGivenUp).not.toHaveBeenCalled();
      scheduler.noteOutputTranscript(output);
      clock.advance(after);
    }

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(onGivenUp).toHaveBeenCalledTimes(1);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("spends none on an utterance that is not its own", () => {
    reading();

    scheduler.noteOutputTranscript("Mm-hmm.");
    clock.advance(READING_PAUSE_MS);

    expect(appended).toHaveLength(1);
  });

  it("waits out the pause after words that came as its waiting time ran out", () => {
    reading();
    clock.advance(CONFIRM_WINDOW_MS - 1_000);
    scheduler.noteOutputTranscript("Here it is.");

    clock.advance(READING_PAUSE_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expect(appended).toHaveLength(2);
  });

  it("goes again when the connection is lost after it was spoken over part-way", () => {
    const { onDelivered } = reading();
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("Deploy to");
    scheduler.noteInputTranscript();

    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);

    expect(appended.map(({ text }) => text)).toEqual([READING, READING]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("frees the voice at once when more was said after the whole of it", () => {
    reading();
    scheduler.enqueue(item("b", {}));
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(`${READING} Okay.`);
    // Long enough for the sound, and short of the pause that ends a reading.
    clock.advance(2_500);
    scheduler.noteOutputLevel(false);
    clock.advance(OUTPUT_HANGOVER_MS);

    expect(appended.map(({ text }) => text)).toEqual([READING, "reply b"]);
  });

  it("is not timed out while a reading longer than the confirm window still plays", () => {
    const { onDelivered } = reading();
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("Deploy to staging.");

    clock.advance(CONFIRM_WINDOW_MS * 3);
    expect(appended).toHaveLength(1);
    scheduler.noteOutputTranscript(" Allow or deny?");
    clock.advance(OUTPUT_HANGOVER_MS);
    scheduler.noteOutputLevel(false);

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(1);
  });

  it("runs neither callback when withdrawn after it was said whole and before quiet", () => {
    const { onDelivered, onGivenUp } = reading();
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(READING);

    expect(scheduler.withdraw("a")).toBe("appended");
    scheduler.noteOutputTranscript(" Allow or deny?");
    clock.advance(estimateSpeechMs(READING));
    scheduler.noteOutputLevel(false);
    clock.advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);

    expect(onDelivered).not.toHaveBeenCalled();
    expect(onGivenUp).not.toHaveBeenCalled();
    expect(scheduler.pendingCount()).toBe(0);
  });
});

describe("an item with an ending, and its sound", () => {
  // 23 letters as it is said, "forty-two" and all, at 53 ms each.
  const TEXT = "File 42. Allow or deny?";
  const ENOUGH_MS = 23 * 53;
  /** How long after its sound ends a detector says so. */
  const HANGOVER_MS = 500;

  function reading(): Mock {
    const onDelivered = vi.fn();
    scheduler.enqueue(
      item("a", {
        text: TEXT,
        confirmWords: ["file"],
        closing: "Allow or deny?",
        onDelivered,
      }),
    );
    return onDelivered;
  }

  /** One stretch of `ms` of sound, as the detector reports it. */
  function sounds(ms: number): void {
    scheduler.noteOutputLevel(true);
    clock.advance(ms + HANGOVER_MS);
    scheduler.noteOutputLevel(false);
  }

  /** The transcript has it whole, and has been quiet since. */
  function transcribed(): void {
    scheduler.noteOutputTranscript(TEXT);
    clock.advance(OUTPUT_HANGOVER_MS);
  }

  it("gives it again three seconds after it sounded too short to have been said", () => {
    const onDelivered = reading();

    sounds(300);
    transcribed();
    clock.advance(READING_PAUSE_MS - OUTPUT_HANGOVER_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expect(appended).toHaveLength(2);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("delivers it when the rest of the sound comes within the three seconds", () => {
    const onDelivered = reading();

    sounds(300);
    transcribed();
    sounds(ENOUGH_MS - 300);
    clock.advance(CONFIRM_WINDOW_MS);

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(1);
  });

  it("does not give up on sound that is still going when the three seconds pass", () => {
    const onDelivered = reading();
    sounds(300);
    transcribed();

    sounds(3_000);

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(1);
  });

  it("waits the three seconds again from when the sound last stopped", () => {
    reading();
    sounds(100);
    transcribed();

    // A sound too short to count, over before the first wait is.
    clock.advance(READING_PAUSE_MS - 1_000);
    scheduler.noteOutputLevel(true);
    clock.advance(100);
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS - 1);
    expect(appended).toHaveLength(1);
    clock.advance(1);

    expect(appended).toHaveLength(2);
  });

  it.each([
    { stretches: [ENOUGH_MS], delivered: 1 },
    { stretches: [ENOUGH_MS - 1], delivered: 0 },
    { stretches: [400, ENOUGH_MS - 400], delivered: 1 },
    { stretches: [400, ENOUGH_MS - 401], delivered: 0 },
    // A stretch shorter than the detector's delay takes nothing from the rest.
    { stretches: [-400, ENOUGH_MS], delivered: 1 },
  ])(
    "counts stretches of $stretches ms as enough: $delivered",
    ({ stretches, delivered }) => {
      const onDelivered = reading();

      for (const stretch of stretches) sounds(stretch);
      transcribed();

      expect(onDelivered).toHaveBeenCalledTimes(delivered);
    },
  );

  /** A reply read before the line, its sound over. */
  function replyBefore(text: string, ms: number): void {
    scheduler.enqueue(item("before", { text }));
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(text);
    clock.advance(ms + HANGOVER_MS);
    scheduler.noteOutputLevel(false);
  }

  // Beside the line's own sound, each other letter takes 84 ms.
  it.each([
    {
      said: "an acknowledgement first",
      before: () => {},
      words: `Okay. ${TEXT}`,
      ms: ENOUGH_MS + 4 * 84,
    },
    {
      said: "the end of the text before first",
      // All 19 letters of it sound, so it owes the next text nothing.
      before: () => replyBefore("The build has finished.", 19 * 84),
      words: `has finished. ${TEXT}`,
      ms: ENOUGH_MS + 11 * 84,
    },
    {
      said: "an acknowledgement after it",
      before: () => {},
      words: `${TEXT} Okay.`,
      ms: ENOUGH_MS + 4 * 84,
    },
  ])(
    "takes a line with $said as heard from $ms ms of sound, not one less",
    ({ before, words, ms }) => {
      for (const { sounded, delivered } of [
        { sounded: ms - 1, delivered: 0 },
        { sounded: ms, delivered: 1 },
      ]) {
        scheduler.reset();
        scheduler.setLevelDetection(true);
        scheduler.setReady(true);
        before();
        const onDelivered = reading();
        scheduler.noteOutputTranscript(words);
        sounds(sounded);
        clock.advance(OUTPUT_HANGOVER_MS);
        expect(onDelivered).toHaveBeenCalledTimes(delivered);
      }
    },
  );

  it("is not heard, however long it sounds, with words before it in a script that was never measured", () => {
    replyBefore("빌드가 끝났습니다.", 3_000);
    const onDelivered = reading();
    clock.advance(1_000);

    scheduler.noteOutputTranscript(`끝났습니다. ${TEXT}`);
    sounds(10_000);
    clock.advance(READING_PAUSE_MS);

    expect(appended.map(({ text }) => text).slice(1)).toEqual([TEXT, TEXT]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  // "One moment." is 9 letters, at 84 ms each.
  it.each([
    { sounded: ENOUGH_MS + 9 * 84 - 1, delivered: 0 },
    { sounded: ENOUGH_MS + 9 * 84, delivered: 1 },
  ])(
    "counts a line transcribed before the append, its sound after it: $sounded ms, $delivered",
    ({ sounded, delivered }) => {
      scheduler.noteOutputTranscript("One moment.");
      const onDelivered = reading();
      clock.advance(OUTPUT_HANGOVER_MS);
      expect(appended).toHaveLength(1);

      sounds(sounded);
      transcribed();

      expect(onDelivered).toHaveBeenCalledTimes(delivered);
    },
  );

  it.each([
    {
      line: "sounded before the append",
      said: () => {
        scheduler.noteOutputLevel(true);
        scheduler.noteOutputTranscript("One moment.");
        // Its whole sound, and then long enough that the next is another.
        clock.advance(9 * 84 + HANGOVER_MS);
        scheduler.noteOutputLevel(false);
        clock.advance(1_000);
      },
    },
    {
      line: "was said long before the append and never sounded",
      said: () => {
        scheduler.noteOutputTranscript("One moment.");
        clock.advance(READING_PAUSE_MS);
      },
    },
    {
      line: "was said while no detector listened",
      said: () => {
        scheduler.setLevelDetection(false);
        scheduler.noteOutputTranscript("One moment.");
        scheduler.setLevelDetection(true);
        clock.advance(OUTPUT_HANGOVER_MS);
      },
    },
  ])("takes no sound for a line that $line", ({ said }) => {
    said();
    const onDelivered = reading();
    expect(appended).toHaveLength(1);

    sounds(ENOUGH_MS);
    transcribed();

    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      detector: "there is none",
      lose: () => scheduler.setLevelDetection(false),
    },
    {
      detector: "it was lost",
      lose: () => {
        sounds(ENOUGH_MS);
        scheduler.setLevelDetection(false);
      },
    },
  ])(
    "is never taken as heard when $detector, and is given up after its attempts",
    ({ lose }) => {
      const onDelivered = reading();
      lose();

      for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
        expect(appended).toHaveLength(attempt);
        scheduler.noteOutputTranscript(TEXT);
        clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS + READING_PAUSE_MS);
      }
      clock.advance(CONFIRM_WINDOW_MS);

      expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
      expect(onDelivered).not.toHaveBeenCalled();
    },
  );

  it("counts the attempt during which the detector proved itself before the sound", () => {
    scheduler.setLevelDetection(false);
    const onDelivered = reading();

    scheduler.setLevelDetection(true);
    sounds(ENOUGH_MS);
    transcribed();

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(1);
  });

  it("counts the second attempt when the detector proved itself after the first", () => {
    scheduler.setLevelDetection(false);
    const onDelivered = reading();
    scheduler.noteOutputTranscript(TEXT);
    clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS + READING_PAUSE_MS);

    scheduler.setLevelDetection(true);
    expect(onDelivered).not.toHaveBeenCalled();
    expect(appended).toHaveLength(2);
    sounds(ENOUGH_MS);
    transcribed();

    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  // "One moment." is 9 letters, and 200 ms of it sounded.
  it.each([
    { gap: 999, owed: 9 * 84 - 200 },
    { gap: 1_000, owed: 9 * 53 - 200 },
    { gap: 2_999, owed: 9 * 53 - 200 },
    { gap: 3_000, owed: 0 },
  ])(
    "gives $owed ms of a sound that begins $gap ms after a line's to that line",
    ({ gap, owed }) => {
      for (const { sounded, delivered } of [
        { sounded: ENOUGH_MS + owed - 1, delivered: 0 },
        { sounded: ENOUGH_MS + owed, delivered: 1 },
      ]) {
        scheduler.reset();
        scheduler.setLevelDetection(true);
        scheduler.setReady(true);
        scheduler.noteOutputTranscript("One moment.");
        scheduler.noteOutputLevel(true);
        clock.advance(200 + HANGOVER_MS);
        scheduler.noteOutputLevel(false);
        const onDelivered = reading();
        clock.advance(gap - HANGOVER_MS);
        sounds(sounded);
        transcribed();
        expect(onDelivered).toHaveBeenCalledTimes(delivered);
      }
    },
  );

  it("gives a line in a script that was never measured a letter's sound for each of its own", () => {
    // Eight syllables, and 100 ms of them sounded: 8 x 53 - 100 are left.
    const owed = 324;
    for (const { sounded, delivered } of [
      { sounded: ENOUGH_MS + owed - 1, delivered: 0 },
      { sounded: ENOUGH_MS + owed, delivered: 1 },
    ]) {
      scheduler.reset();
      scheduler.setLevelDetection(true);
      scheduler.setReady(true);
      scheduler.noteOutputTranscript("빌드가 끝났습니다.");
      sounds(100);
      const onDelivered = reading();
      clock.advance(1_000);
      sounds(sounded);
      transcribed();
      expect(onDelivered).toHaveBeenCalledTimes(delivered);
    }
  });

  /** Between the 45 ms a letter a reply takes and the 53 a card does. */
  const PART_MS = 23 * 49;

  it.each([
    { how: "left alone", during: () => {} },
    { how: "spoken over", during: () => scheduler.noteInputTranscript() },
  ])(
    "waits for the rest of a sound too short for a card, $how",
    ({ during }) => {
      const onDelivered = reading();
      scheduler.noteOutputLevel(true);
      during();
      clock.advance(PART_MS + HANGOVER_MS);
      scheduler.noteOutputLevel(false);
      transcribed();
      clock.advance(INPUT_ACTIVE_WINDOW_MS);

      sounds(ENOUGH_MS - PART_MS);
      clock.advance(CONFIRM_WINDOW_MS);

      expect(onDelivered).toHaveBeenCalledTimes(1);
      expect(appended).toHaveLength(1);
    },
  );

  it("gives it again when the connection is lost after a sound too short for a card", () => {
    const onDelivered = reading();
    scheduler.noteOutputTranscript(TEXT);
    clock.advance(500);
    sounds(PART_MS);

    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);

    expect(appended.map(({ text }) => text)).toEqual([TEXT, TEXT]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("counts only what sounded since a lost detector came back", () => {
    const onDelivered = reading();
    sounds(ENOUGH_MS);

    scheduler.setLevelDetection(false);
    scheduler.setLevelDetection(true);
    sounds(300);
    transcribed();

    expect(onDelivered).not.toHaveBeenCalled();
  });
});

describe("a short item with a closing, read quickly", () => {
  // 18 letters: the sound of 53 ms each is 954 ms.
  const SHORT = "Staging. Is that right?";
  const ASKS = "Is that right?";
  // 50 and 51 letters.
  const FIFTY =
    "The report about the staging server is waiting. Allow or deny?";
  const FIFTY_ONE =
    "The report about the staging servers is waiting. Allow or deny?";

  type Pieces = ReadonlyArray<readonly [at: number, words: string]>;
  type Sounds = ReadonlyArray<readonly [begins: number, ends: number]>;

  /** As the voice transcribed `SHORT` in a recording, its sound from 430 ms. */
  const RECORDED: Pieces = [
    [0, "Staging"],
    [200, "."],
    [420, " Is that"],
    [620, " right?"],
  ];
  const LATE: Pieces = RECORDED.map(([at, words]) => [at + 600, words]);

  function card(text: string, closing: string): Mock {
    const onDelivered = vi.fn();
    scheduler.enqueue(item("a", { text, closing, onDelivered }));
    return onDelivered;
  }

  /**
   * The voice sounds over each of `sounds` and says each piece at its time,
   * all in ms from the same start. The detector reports each end late.
   */
  function plays(pieces: Pieces, sounds: Sounds): void {
    const events = [
      ...sounds.flatMap(([begins, ends]) => [
        { at: begins, happen: () => scheduler.noteOutputLevel(true) },
        {
          at: ends + SPEAKING_HANGOVER_MS,
          happen: () => scheduler.noteOutputLevel(false),
        },
      ]),
      ...pieces.map(([at, words]) => ({
        at,
        happen: () => scheduler.noteOutputTranscript(words),
      })),
    ].sort((a, b) => a.at - b.at);
    let passed = 0;
    for (const { at, happen } of events) {
      clock.advance(at - passed);
      passed = at;
      happen();
    }
    clock.advance(OUTPUT_HANGOVER_MS);
  }

  /** Delivered at this reading, or else given to the voice again. */
  function expectHeard(onDelivered: Mock, delivered: number): void {
    clock.advance(READING_PAUSE_MS);
    expect(onDelivered).toHaveBeenCalledTimes(delivered);
    expect(appended).toHaveLength(2 - delivered);
  }

  it.each<{
    text: string;
    closing: string;
    soundMs: number;
    pieces: Pieces;
  }>([
    { text: SHORT, closing: ASKS, soundMs: 900, pieces: RECORDED },
    {
      // 43 letters.
      text: "What should the release be called? What's your answer?",
      closing: "What's your answer?",
      soundMs: 2_000,
      pieces: [
        [0, "What should the release"],
        [500, " be called?"],
        [1_000, " What's your answer?"],
      ],
    },
    {
      // 46 letters.
      text: "Permission needed: Edit the meeting notes. Allow or deny?",
      closing: "Allow or deny?",
      soundMs: 2_200,
      pieces: [
        [0, "Permission needed:"],
        [500, " Edit the meeting notes."],
        [1_100, " Allow or deny?"],
      ],
    },
  ])(
    "counts $text at its first reading, from $soundMs ms of sound",
    ({ text, closing, soundMs, pieces }) => {
      const onDelivered = card(text, closing);

      plays(pieces, [[430, 430 + soundMs]]);

      expectHeard(onDelivered, 1);
    },
  );

  // 50 ms a letter each.
  it.each([
    { text: FIFTY, soundMs: 2_500, delivered: 1 },
    { text: FIFTY_ONE, soundMs: 2_550, delivered: 0 },
  ])(
    "takes $soundMs ms of sound for $text as heard: $delivered",
    ({ text, soundMs, delivered }) => {
      const onDelivered = card(text, "Allow or deny?");

      plays(
        [
          [0, text.slice(0, -"Allow or deny?".length)],
          [1_500, "Allow or deny?"],
        ],
        [[100, 100 + soundMs]],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  // 48 letters as the voice says it; the slash makes it 57.5 as written.
  const PATH = "Allow: delete the old build/tmp folder. Is that right?";
  const PATH_SAID = "Allow: delete the old build tmp folder. Is that right?";

  it.each([
    { written: PATH_SAID, soundMs: 2_400, delivered: 1 },
    { written: PATH, soundMs: 2_400, delivered: 0 },
    // The transcript is the whole text: with 53 ms a letter it counts.
    { written: PATH, soundMs: 48 * 53, delivered: 1 },
  ])(
    "takes the longer of the written and said length, for $written from $soundMs ms: $delivered",
    ({ written, soundMs, delivered }) => {
      const onDelivered = card(written, ASKS);

      plays(
        [
          [0, "Allow: delete the old build tmp folder."],
          [1_500, ` ${ASKS}`],
        ],
        [[100, 100 + soundMs]],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  it("does not count a command at 40 ms for each of its 41 letters as said, over 70 as written", () => {
    const onDelivered = card(
      "Allow: rm -rf build/old --force. Is that right?",
      ASKS,
    );

    plays(
      [
        [0, "Allow: rm rf build old force."],
        [1_000, ` ${ASKS}`],
      ],
      [[100, 100 + 41 * 40]],
    );

    expectHeard(onDelivered, 0);
  });

  // 26 letters, at 45 ms each.
  const LAST = "The build is ready. Allow or deny?";

  function playsLast(): void {
    plays(
      [
        [0, "The build is ready."],
        [600, " Allow or deny?"],
      ],
      [[100, 100 + 26 * 45]],
    );
  }

  it("counts a short item of its own from 45 ms a letter", () => {
    const onDelivered = card(LAST, "Allow or deny?");

    playsLast();

    expectHeard(onDelivered, 1);
  });

  it("does not take that for the short last piece of a long item", () => {
    const first = `${"alpha ".repeat(332).trim()}.`;
    const onDelivered = card(`${first} ${LAST}`, "Allow or deny?");
    plays([[0, first]], [[0, wholeSoundMs(first)]]);

    playsLast();
    clock.advance(READING_PAUSE_MS);

    expect(appended.map(({ text }) => text)).toEqual([first, LAST, first]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it.each([
    { begins: 100, delivered: 1 },
    { begins: 101, delivered: 0 },
  ])(
    "takes sound from $begins to 820 ms as 40 ms a letter: $delivered",
    ({ begins, delivered }) => {
      const onDelivered = card(SHORT, ASKS);

      plays(
        [
          [0, "Staging."],
          [380, ` ${ASKS}`],
        ],
        [[begins, 820]],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  it.each([
    { after: 400, delivered: 1 },
    { after: 399, delivered: 0 },
  ])(
    "takes a sound that ends $after ms after the last word as heard: $delivered",
    ({ after, delivered }) => {
      const onDelivered = card(SHORT, ASKS);

      plays(
        [
          [0, "Staging."],
          [500, ` ${ASKS}`],
        ],
        [[0, 500 + after]],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  // Less than 53 ms a letter even if the other word took none of it.
  it.each<{ said: string; pieces: Pieces; delivered: number }>([
    {
      said: "the text alone",
      pieces: [
        [0, "Staging."],
        [400, ` ${ASKS}`],
      ],
      delivered: 1,
    },
    {
      said: "an Okay. before it",
      pieces: [
        [0, "Okay."],
        [100, " Staging."],
        [480, ` ${ASKS}`],
      ],
      delivered: 0,
    },
    {
      said: "an Okay. after it",
      pieces: [
        [0, "Staging."],
        [400, ` ${ASKS}`],
        [480, " Okay."],
      ],
      delivered: 0,
    },
  ])("counts $said: $delivered", ({ pieces, delivered }) => {
    const onDelivered = card(SHORT, ASKS);

    plays(pieces, [[100, 1_000]]);

    expectHeard(onDelivered, delivered);
  });

  // 500 ms of sound, then 300 more with no word of its own.
  it.each([
    { pause: 999, delivered: 1 },
    { pause: 1_000, delivered: 0 },
  ])(
    "counts a sound that goes on $pause ms after it stopped, all words in: $delivered",
    ({ pause, delivered }) => {
      const onDelivered = card(SHORT, ASKS);

      plays(
        [
          [0, "Staging."],
          [400, ` ${ASKS}`],
        ],
        [
          [100, 600],
          [600 + pause, 900 + pause],
        ],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  it("counts a sound that resumed after a long pause before the last word was in", () => {
    const onDelivered = card(SHORT, ASKS);

    plays(
      [
        [0, "Staging."],
        [1_600, ` ${ASKS}`],
      ],
      [
        [100, 300],
        [1_300, 2_000],
      ],
    );

    expectHeard(onDelivered, 1);
  });

  it.each([
    { begins: 600, delivered: 1 },
    { begins: 601, delivered: 0 },
  ])(
    "counts a sound that begins $begins ms after the first word: $delivered",
    ({ begins, delivered }) => {
      const onDelivered = card(SHORT, ASKS);

      plays(
        [
          [0, "Staging."],
          [400, ` ${ASKS}`],
        ],
        [[begins, 1_500]],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  // Two stretches, so that a sound begun this early stays under 53 ms a letter.
  it.each([
    { first: 600, delivered: 1 },
    { first: 601, delivered: 0 },
  ])(
    "counts a sound that begins $first ms before the first word: $delivered",
    ({ first, delivered }) => {
      const onDelivered = card(SHORT, ASKS);

      plays(
        [
          [first, "Staging."],
          [1_000, ` ${ASKS}`],
        ],
        [
          [0, 200],
          [900, 1_500],
        ],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  it.each([
    { over: 360, delivered: 1 },
    { over: 359, delivered: 0 },
  ])(
    "counts words transcribed over $over ms from first to last: $delivered",
    ({ over, delivered }) => {
      const onDelivered = card(SHORT, ASKS);

      plays(
        [
          [0, "Staging."],
          [over, ` ${ASKS}`],
        ],
        [[100, 1_000]],
      );

      expectHeard(onDelivered, delivered);
    },
  );

  it.each<{
    text: string;
    closing: string;
    soundMs: number;
    pieces: Pieces;
    delivered: number;
  }>([
    {
      text: FIFTY_ONE,
      closing: "Allow or deny?",
      soundMs: 51 * 53,
      pieces: [
        [600, "The report about the staging servers is waiting."],
        [2_100, " Allow or deny?"],
      ],
      delivered: 1,
    },
    { text: SHORT, closing: ASKS, soundMs: 954, pieces: LATE, delivered: 1 },
    // 45 ms a letter: the sound ends 20 ms after the late last word.
    { text: SHORT, closing: ASKS, soundMs: 810, pieces: LATE, delivered: 0 },
  ])(
    "judges $text, transcribed late, with $soundMs ms of sound: $delivered",
    ({ text, closing, soundMs, pieces, delivered }) => {
      const onDelivered = card(text, closing);

      plays(pieces, [[430, 430 + soundMs]]);

      expectHeard(onDelivered, delivered);
    },
  );

  it("is heard once when the connection is lost after its sound ended long enough past its last word", () => {
    const onDelivered = card(SHORT, ASKS);
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("Staging.");
    clock.advance(380);
    scheduler.noteOutputTranscript(" Is that right");
    clock.advance(820);
    // A mark keeps the transcript from being quiet when the detector is.
    scheduler.noteOutputTranscript("?");
    clock.advance(200);
    // 900 ms of sound, ending 520 ms after the last word.
    scheduler.noteOutputLevel(false);
    expect(onDelivered).not.toHaveBeenCalled();

    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);
    clock.advance(CONFIRM_WINDOW_MS);

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(1);
  });
});

describe("an item cut short", () => {
  const LONG = "word ".repeat(30).trim();
  const READING = "Deploy to staging. Allow or deny?";
  /** How long after its sound ends a detector says so. */
  const HANGOVER_MS = 500;

  /** Puts a line that must be heard whole, and one that waits behind it. */
  function give(
    text: string,
    closing: string | null,
  ): { readonly onDelivered: Mock; readonly onGivenUp: Mock } {
    const onDelivered = vi.fn();
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { text, closing, onDelivered, onGivenUp }));
    scheduler.enqueue(item("b", {}));
    return { onDelivered, onGivenUp };
  }

  function reading(): {
    readonly onDelivered: Mock;
    readonly onGivenUp: Mock;
  } {
    return give(READING, "Allow or deny?");
  }

  /** The voice sounds and says `words`, and goes on sounding. */
  function starts(words: string): void {
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(words);
    clock.advance(1_000);
  }

  /** The detector reports quiet, well after the last word was transcribed. */
  function stops(): void {
    scheduler.noteOutputLevel(false);
  }

  function audible(): boolean {
    return (
      heard.filter((entry) => entry === "silent").length ===
      heard.filter((entry) => entry === "audible").length
    );
  }

  it("is silent until it was said whole, and only then is the next one given", () => {
    const { onDelivered, onGivenUp } = reading();
    starts("Deploy to");

    scheduler.cutShort("a");
    expect(heard).toEqual([READING, "silent"]);
    clock.advance(3_000);
    scheduler.noteOutputTranscript(" staging. Allow or deny?");
    clock.advance(HANGOVER_MS + OUTPUT_HANGOVER_MS);
    expect(heard).toEqual([READING, "silent"]);
    stops();

    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
    clock.advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);
    expect(appended.filter(({ text }) => text === READING)).toHaveLength(1);
    expect(onDelivered).not.toHaveBeenCalled();
    expect(onGivenUp).not.toHaveBeenCalled();
  });

  it("stays silent through pauses shorter than three seconds", () => {
    reading();
    starts("Deploy to");
    scheduler.cutShort("a");
    scheduler.noteInputTranscript();
    stops();

    // A word just before the pause is up starts the three seconds again.
    clock.advance(READING_PAUSE_MS - 1_100);
    starts(" staging.");
    stops();
    clock.advance(READING_PAUSE_MS - 1_100);
    expect(audible()).toBe(false);

    starts(" Allow or deny?");
    clock.advance(1_000);
    stops();

    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  it("is audible three seconds after the voice stops part-way", () => {
    reading();
    starts("Deploy to");
    scheduler.cutShort("a");

    stops();
    clock.advance(READING_PAUSE_MS - 1);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  // 26 letters: it takes 1,378 ms of sound to say, and others' up to 2,184.
  it("stays silent through a pause of its reading and its last words, when its sound was short", () => {
    reading();
    // The transcript runs ahead: it has the whole line at the first sound.
    starts(READING);
    scheduler.cutShort("a");
    clock.advance(500);
    stops();
    clock.advance(2_000);
    expect(heard).toEqual([READING, "silent"]);

    scheduler.noteOutputLevel(true);
    clock.advance(900);
    expect(heard).toEqual([READING, "silent"]);
    stops();
    clock.advance(1_000);

    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  it("is silent for the rest of a reading cut short in a pause, its transcript already whole", () => {
    reading();
    starts(READING);
    clock.advance(500);
    stops();
    clock.advance(OUTPUT_HANGOVER_MS);

    scheduler.cutShort("a");

    expect(heard).toEqual([READING, "silent"]);
  });

  it("is audible 1 s after the sound of a text that sounded long enough", () => {
    reading();
    starts(READING);
    scheduler.cutShort("a");
    // 1,600 ms of sound in all.
    clock.advance(1_100);
    stops();

    clock.advance(499);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  /*
   * "Okay. I am here." is 11 letters, which 1,000 ms of sound covers. With a
   * dot between its sentences it would be a half longer, with sound to come.
   */
  it.each([
    {
      between: "the append of the second",
      says: (): void => {
        scheduler.noteOutputTranscript("Okay.");
        clock.advance(OUTPUT_HANGOVER_MS);
        give("I am here.", null);
        scheduler.cutShort("a");
        starts("I am here.");
        clock.advance(500);
        stops();
      },
    },
    {
      between: "a sound that ends after the first",
      says: (): void => {
        give("I am here.", null);
        scheduler.cutShort("a");
        scheduler.noteOutputTranscript("Okay.");
        scheduler.noteOutputLevel(true);
        // Too little sound for its letters, so what comes next goes on with it.
        clock.advance(100 + HANGOVER_MS);
        stops();
        clock.advance(100);
        scheduler.noteOutputTranscript("I am here.");
        scheduler.noteOutputLevel(true);
        clock.advance(900 + HANGOVER_MS);
        stops();
      },
    },
  ])("does not run two lines into one word over $between", ({ says }) => {
    says();

    expect(audible()).toBe(true);
  });

  it("counts the pause from when the voice was last heard, not from the tap", () => {
    reading();
    starts("Deploy to");
    stops();
    clock.advance(100);

    scheduler.cutShort("a");
    clock.advance(READING_PAUSE_MS - 101);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(audible()).toBe(true);
  });

  it("is audible at the tap when the voice had already paused that long", () => {
    give(READING, null);
    starts("Deploy to");
    stops();
    clock.advance(READING_PAUSE_MS);

    scheduler.cutShort("a");

    expect(audible()).toBe(true);
  });

  it("waits for words that come late, and three seconds more", () => {
    reading();
    starts("Deploy");
    scheduler.cutShort("a");
    stops();

    clock.advance(READING_PAUSE_MS - 1_200);
    scheduler.noteOutputTranscript(" to");
    clock.advance(200);
    expect(audible()).toBe(false);
    clock.advance(READING_PAUSE_MS - 201);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(audible()).toBe(true);
  });

  /** How long a silence for `text` lasts at most, from the tap. */
  function boundMs(text: string): number {
    return CONFIRM_WINDOW_MS + estimateSpeechMs(text);
  }

  it.each([
    { text: READING, waited: CONFIRM_WINDOW_MS },
    { text: LONG, waited: estimateSpeechMs(LONG) },
  ])("is audible after $waited ms when it never sounds", ({ text, waited }) => {
    give(text, null);

    scheduler.cutShort("a");
    clock.advance(waited - 1);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(heard).toEqual([text, "silent", "audible", "reply b"]);
  });

  it("counts the bound from the tap, and ends there though the voice still sounds", () => {
    reading();
    starts("Deploy to");
    clock.advance(4_000);

    scheduler.cutShort("a");
    clock.advance(boundMs(READING) - 1);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(heard).toEqual([READING, "silent", "audible"]);
    stops();
    clock.advance(READING_PAUSE_MS);
    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  it.each([
    { how: "the session is handed off", end: () => scheduler.handoff() },
    { how: "the call resets", end: () => scheduler.reset() },
    { how: "the scheduler is disposed", end: () => scheduler.dispose() },
    {
      how: "its text is refused",
      end: () => scheduler.noteAppendRefused("append-1"),
    },
  ])("is audible at once when $how", ({ end }) => {
    reading();
    starts("Deploy to");
    scheduler.cutShort("a");

    end();

    expect(heard).toEqual([READING, "silent", "audible"]);
  });

  it.each([1, 2])(
    "leaves no bound behind that could end the next silence early, cut short %i times",
    (times) => {
      reading();
      starts(READING);
      for (let tap = 0; tap < times; tap += 1) scheduler.cutShort("a");
      stops();
      clock.advance(READING_PAUSE_MS);

      // The next one is cut short too, and goes on sounding past the first bound.
      scheduler.noteOutputLevel(true);
      clock.advance(2_000);
      scheduler.cutShort("b");
      clock.advance(boundMs(READING) - 2_000);

      expect(heard.at(-1)).toBe("silent");
    },
  );

  it("drops one still waiting, and silences nothing", () => {
    reading();

    scheduler.cutShort("b");
    scheduler.cutShort("nothing");
    scheduler.noteOutputTranscript(READING);
    clock.advance(estimateSpeechMs(READING));

    expect(audible()).toBe(true);
    expect(heard).not.toContain("silent");
    expect(scheduler.pendingCount()).toBeLessThan(2);
    expect(heard).not.toContain("reply b");
  });

  it("does nothing to one already delivered", () => {
    const { onDelivered } = reading();
    starts(READING);
    clock.advance(estimateSpeechMs(READING));
    stops();
    expect(onDelivered).toHaveBeenCalledTimes(1);

    scheduler.cutShort("a");

    expect(heard).toEqual([READING, "reply b"]);
  });

  it("is silent without a detector until the transcript has been quiet for the longer hangover", () => {
    scheduler.setLevelDetection(false);
    reading();
    scheduler.cutShort("a");
    scheduler.noteOutputTranscript(READING);

    clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS - 1);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  it("ends at the bound a silence for a line said whole that goes on sounding", () => {
    reading();
    starts("Deploy to");
    scheduler.cutShort("a");

    scheduler.noteOutputTranscript(" staging. Allow or deny?");
    clock.advance(boundMs(READING));

    expect(heard).toEqual([READING, "silent", "audible"]);
  });

  it("is audible three seconds after a line with no closing stops", () => {
    give("The nightly build has finished.", null);
    starts("The nightly");
    scheduler.cutShort("a");

    stops();
    clock.advance(READING_PAUSE_MS - 1);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(audible()).toBe(true);
  });

  it("gives nothing to the session that is going when giving one up enqueues another", () => {
    scheduler.enqueue(
      item("a", {
        retry: false,
        onGivenUp: () => scheduler.enqueue(item("next", {})),
      }),
    );
    clock.advance(3_000);

    scheduler.handoff();
    expect(heard).toEqual(["reply a"]);
    scheduler.setReady(true);

    expect(heard).toEqual(["reply a", "reply next"]);
  });
});

describe("an item with a closing, piece by piece", () => {
  const CLOSING = "Allow or deny?";
  const FIRST = sentences("alpha");
  const SECOND = `${sentences("bravo")} ${CLOSING}`;

  function longReading(): {
    readonly onDelivered: Mock;
    readonly onGivenUp: Mock;
  } {
    const onDelivered = vi.fn();
    const onGivenUp = vi.fn();
    scheduler.enqueue(
      item("a", {
        text: `${FIRST} ${SECOND}`,
        confirmWords: ["alpha", "bravo"],
        closing: CLOSING,
        onDelivered,
        onGivenUp,
      }),
    );
    return { onDelivered, onGivenUp };
  }

  /** The voice sounds for `ms` as it says `words`; a detector reports the end late. */
  function says(words: string, ms: number): void {
    scheduler.noteOutputLevel(true);
    if (words !== "") scheduler.noteOutputTranscript(words);
    clock.advance(ms + 500);
    scheduler.noteOutputLevel(false);
    clock.advance(OUTPUT_HANGOVER_MS);
  }

  function read(text: string): void {
    says(text, wholeSoundMs(text));
  }

  /** The first piece read whole, the person speaking as it ends. */
  function firstReadUnderSpeech(): void {
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(FIRST);
    clock.advance(wholeSoundMs(FIRST) + 500);
    scheduler.noteInputTranscript();
    scheduler.noteOutputLevel(false);
  }

  function fails(piece: string): void {
    says(piece.replace(" ", " um "), wholeSoundMs(piece));
    clock.advance(READING_PAUSE_MS);
  }

  function replaceEngine(): void {
    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);
  }

  const texts = (): ReadonlyArray<string> => appended.map(({ text }) => text);

  it("is heard only after its last piece, and once", () => {
    const { onDelivered } = longReading();
    expect(texts()).toEqual([FIRST]);

    read(FIRST);
    expect(onDelivered).not.toHaveBeenCalled();
    read(SECOND);
    clock.advance(CONFIRM_WINDOW_MS);

    expect(texts()).toEqual([FIRST, SECOND]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("goes again from its first piece when a word of its second was left out", () => {
    const { onDelivered } = longReading();
    read(FIRST);

    says(SECOND.replace("bravo ", ""), wholeSoundMs(SECOND));
    clock.advance(READING_PAUSE_MS);

    expect(texts()).toEqual([FIRST, SECOND, FIRST]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("goes again when its first piece sounded too short, and its second is not given", () => {
    longReading();

    says(FIRST, wholeSoundMs(FIRST) - 100);
    clock.advance(READING_PAUSE_MS);

    expect(texts()).toEqual([FIRST, FIRST]);
  });

  it.each([
    {
      when: "after the second append, before its words",
      between: () => {
        read(FIRST);
        scheduler.noteOutputTranscript("Anyway.");
      },
    },
    {
      when: "while the person's speech holds the second piece back",
      between: () => {
        firstReadUnderSpeech();
        scheduler.noteOutputTranscript("Anyway.");
        expect(texts()).toEqual([FIRST]);
        clock.advance(INPUT_ACTIVE_WINDOW_MS);
      },
    },
  ])("is not heard with a word added $when", ({ between }) => {
    const { onDelivered } = longReading();
    between();

    read(SECOND);
    clock.advance(READING_PAUSE_MS);

    expect(texts()).toEqual([FIRST, SECOND, FIRST]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("goes again from its first piece when the line owed to the person was said between two", () => {
    startScheduler("Okay.");
    const { onDelivered } = longReading();
    firstReadUnderSpeech();
    clock.advance(OWED_LINE_QUIET_MS);
    expect(texts()).toEqual([FIRST, "Okay."]);
    says("Okay.", 400);

    read(SECOND);
    clock.advance(READING_PAUSE_MS);
    expect(texts()).toEqual([FIRST, "Okay.", SECOND, FIRST]);
    expect(onDelivered).not.toHaveBeenCalled();
    read(FIRST);
    read(SECOND);

    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("has a refused second piece go again in halves in its place, and is heard across them", () => {
    const { onDelivered } = longReading();
    const halves = chunkText(SECOND, SECOND.length / 2);
    expect(halves.length).toBeGreaterThan(1);
    read(FIRST);

    scheduler.noteAppendRefused("append-2");
    for (const half of halves) {
      expect(onDelivered).not.toHaveBeenCalled();
      read(half);
    }

    expect(texts()).toEqual([FIRST, SECOND, ...halves]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("is not heard when the voice said something under the refused append", () => {
    const { onDelivered } = longReading();
    read(FIRST);
    scheduler.noteOutputTranscript("Anyway.");

    scheduler.noteAppendRefused("append-2");
    clock.advance(OUTPUT_HANGOVER_MS);
    for (const half of chunkText(SECOND, SECOND.length / 2)) read(half);
    clock.advance(READING_PAUSE_MS);

    expect(texts().at(-1)).toBe(FIRST);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it.each([
    { failed: [SECOND, SECOND, SECOND] },
    { failed: [FIRST, SECOND, FIRST] },
    { failed: [SECOND, FIRST, SECOND] },
  ])(
    "is given up after three passes, whichever piece failed: %#",
    ({ failed }) => {
      const { onDelivered, onGivenUp } = longReading();
      const given: string[] = [];

      for (const piece of failed) {
        expect(onGivenUp).not.toHaveBeenCalled();
        given.push(FIRST);
        if (piece === SECOND) {
          read(FIRST);
          given.push(SECOND);
        }
        fails(piece);
      }
      clock.advance(CONFIRM_WINDOW_MS);

      expect(texts()).toEqual(given);
      expect(onGivenUp).toHaveBeenCalledTimes(1);
      expect(onDelivered).not.toHaveBeenCalled();
    },
  );

  it.each([
    { where: "in its first piece", lose: () => {}, given: [FIRST] },
    {
      where: "in its second piece",
      lose: () => read(FIRST),
      given: [FIRST, SECOND],
    },
  ])(
    "goes again whole after a connection lost $where, with three attempts still",
    ({ lose, given }) => {
      const { onGivenUp } = longReading();
      lose();

      replaceEngine();
      for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
        expect(onGivenUp).not.toHaveBeenCalled();
        fails(FIRST);
      }

      expect(texts()).toEqual([...given, FIRST, FIRST, FIRST]);
      expect(onGivenUp).toHaveBeenCalledTimes(1);
    },
  );

  it("goes again whole after a connection lost between its pieces", () => {
    longReading();
    firstReadUnderSpeech();
    expect(texts()).toEqual([FIRST]);

    replaceEngine();

    expect(texts()).toEqual([FIRST, FIRST]);
  });

  it("is read again when the connection is lost after it was said, before the voice is quiet", () => {
    const { onDelivered } = longReading();
    read(FIRST);
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(SECOND);
    clock.advance(wholeSoundMs(SECOND) + 500);

    replaceEngine();

    expect(texts()).toEqual([FIRST, SECOND, FIRST]);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it("is heard once when the connection is lost inside the quiet after it was said", () => {
    const { onDelivered } = longReading();
    read(FIRST);
    scheduler.noteOutputLevel(true);
    clock.advance(wholeSoundMs(SECOND));
    scheduler.noteOutputTranscript(SECOND);
    clock.advance(500);
    scheduler.noteOutputLevel(false);
    expect(onDelivered).not.toHaveBeenCalled();

    replaceEngine();
    clock.advance(CONFIRM_WINDOW_MS);

    expect(texts()).toEqual([FIRST, SECOND]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  function spokenOver(words: string, rest: string, ms: number): void {
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(words);
    clock.advance(1_000);
    scheduler.noteInputTranscript();
    if (rest !== "") scheduler.noteOutputTranscript(rest);
    clock.advance(ms - 500);
    scheduler.noteOutputLevel(false);
    clock.advance(INPUT_ACTIVE_WINDOW_MS);
  }

  it("goes again from its first piece when spoken over and stopped, up to three passes", () => {
    const { onDelivered, onGivenUp } = longReading();

    for (let pass = 1; pass <= MAX_DELIVERY_ATTEMPTS; pass += 1) {
      expect(texts()).toHaveLength(pass);
      expect(onDelivered).not.toHaveBeenCalled();
      expect(onGivenUp).not.toHaveBeenCalled();
      spokenOver("alpha alpha", "", 2_000);
      clock.advance(READING_PAUSE_MS);
    }

    expect(texts()).toEqual([FIRST, FIRST, FIRST]);
    expect(onDelivered).not.toHaveBeenCalled();
    expect(onGivenUp).toHaveBeenCalledTimes(1);
  });

  it("is heard once when the voice reads on to the end though spoken over", () => {
    const { onDelivered, onGivenUp } = longReading();

    const half = FIRST.length / 2;
    spokenOver(FIRST.slice(0, half), FIRST.slice(half), wholeSoundMs(FIRST));
    expect(onDelivered).not.toHaveBeenCalled();
    read(SECOND);
    clock.advance(CONFIRM_WINDOW_MS);

    expect(texts()).toEqual([FIRST, SECOND]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onGivenUp).not.toHaveBeenCalled();
  });

  it("is never heard from sound with no words, and is given up after three", () => {
    const { onDelivered, onGivenUp } = longReading();

    for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      expect(texts()).toHaveLength(attempt);
      expect(onGivenUp).not.toHaveBeenCalled();
      says("", wholeSoundMs(FIRST));
      clock.advance(READING_PAUSE_MS);
    }

    expect(texts()).toEqual([FIRST, FIRST, FIRST]);
    expect(onGivenUp).toHaveBeenCalledTimes(1);
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it.each([
    {
      text: "Yes. Is that right?",
      closing: "Is that right?",
      after: "",
      afterMs: 0,
    },
    // No word of this one proves anything by itself. "Okay" is 4 letters, at 84 ms.
    { text: "Yes. Right?", closing: "Right?", after: " Okay.", afterMs: 336 },
  ])("takes $text said whole as heard at once", (row) => {
    const { text, closing, after, afterMs } = row;
    const onDelivered = vi.fn();
    scheduler.enqueue(
      item("a", {
        text,
        closing,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
        onDelivered,
      }),
    );

    says(`${text}${after}`, wholeSoundMs(text) + afterMs);

    expect(onDelivered).toHaveBeenCalledTimes(1);
  });
});

describe("lastAppended", () => {
  it("names the item last given to the voice, not one still queued, and nothing after a reset", () => {
    expect(scheduler.lastAppended()).toBeNull();
    scheduler.enqueue(item("a", {}));
    scheduler.enqueue(item("b", {}));
    expect(scheduler.lastAppended()).toBe("a");

    scheduler.noteOutputTranscript("Tracy says hello.");
    clock.advance(READING_PAUSE_MS);
    expect(scheduler.lastAppended()).toBe("b");

    scheduler.reset();
    expect(scheduler.lastAppended()).toBeNull();
  });
});

describe("a text with marks that add nothing to its words", () => {
  function replaceEngine(): void {
    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);
  }

  const texts = (): ReadonlyArray<string> => appended.map(({ text }) => text);

  it("is not said again after a lost connection once its words were read", () => {
    scheduler.enqueue(item("a", { text: "Done. ❤️" }));
    replyWaiting();
    voiceReads("Done.");

    replaceEngine();

    expect(texts()).toEqual(["Done. ❤️", "reply b"]);
  });

  it("hands the next text over without waiting out a reading pause once the words were read", () => {
    scheduler.enqueue(item("a", { text: "Done. ❤️" }));
    replyWaiting();
    scheduler.noteOutputTranscript("Done.");
    scheduler.noteOutputLevel(true);
    clock.advance(500);
    scheduler.noteOutputLevel(false);
    expect(texts()).toEqual(["Done. ❤️"]);

    clock.advance(OUTPUT_HANGOVER_MS);

    expect(500 + OUTPUT_HANGOVER_MS).toBeLessThan(READING_PAUSE_MS);
    expect(texts()).toEqual(["Done. ❤️", "reply b"]);
  });

  it.each([
    {
      marks: "a keycap",
      text: "1\uFE0F\u20E3 Build it.",
      pieces: ["One. Build it."],
    },
    {
      marks: "a delta that ends in an opening quote",
      text: "He said 'yes'.",
      pieces: ["He said '", "yes'."],
    },
  ])(
    "hands the next text over after the output hangover past $marks",
    ({ text, pieces }) => {
      scheduler.enqueue(item("a", { text }));
      replyWaiting();
      for (const piece of pieces) scheduler.noteOutputTranscript(piece);
      scheduler.noteOutputLevel(true);
      clock.advance(500);
      scheduler.noteOutputLevel(false);
      expect(texts()).toEqual([text]);

      clock.advance(OUTPUT_HANGOVER_MS);

      expect(500 + OUTPUT_HANGOVER_MS).toBeLessThan(READING_PAUSE_MS);
      expect(texts()).toEqual([text, "reply b"]);
    },
  );

  it("is not said again after a lost connection where no space follows the emoji", () => {
    scheduler.enqueue(item("a", { text: "\u26A0\uFE0FDone here." }));
    replyWaiting();
    voiceReads("Done here.");

    replaceEngine();

    expect(texts()).toEqual(["\u26A0\uFE0FDone here.", "reply b"]);
  });

  it("keeps the rest of a long reply that a keycap leads, spoken over at the end of its first piece", () => {
    const sentence = (word: string): string =>
      `${`${word} `.repeat(100).trim()}.`;
    const opening = `${sentence("alpha")} ${sentence("delta")} ${sentence("gamma")}`;
    const rest = `${"bravo ".repeat(200).trim()}.`;
    const first = `1\uFE0F\u20E3 ${opening}`;
    expect(chunkText(`${first} ${rest}`, CHUNK_MAX_CHARS)).toEqual([
      first,
      rest,
    ]);
    scheduler.enqueue(item("a", { text: `${first} ${rest}` }));
    voiceReads(`One. ${opening}`);

    scheduler.noteInputTranscript();
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS);

    expect(texts()).toEqual([first, rest]);
  });

  it("keeps the rest of a long reply spoken over at the end of its first piece", () => {
    const sentence = (word: string): string =>
      `${`${word} `.repeat(100).trim()}.`;
    const opening = `${sentence("alpha")} ${sentence("delta")} ${sentence("gamma")}`;
    const rest = `${"bravo ".repeat(200).trim()}.`;
    const first = `⚠️ ${opening}`;
    expect(chunkText(`${first} ${rest}`, CHUNK_MAX_CHARS)).toEqual([
      first,
      rest,
    ]);
    scheduler.enqueue(item("a", { text: `${first} ${rest}` }));
    voiceReads(opening);

    scheduler.noteInputTranscript();
    scheduler.noteOutputLevel(false);
    clock.advance(READING_PAUSE_MS);

    expect(texts()).toEqual([first, rest]);
  });
});
