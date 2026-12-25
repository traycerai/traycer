import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACK_TIMEOUT_MS,
  CHUNK_MAX_CHARS,
  CONFIRM_WINDOW_MS,
  INPUT_ACTIVE_WINDOW_MS,
  MAX_DELIVERY_ATTEMPTS,
  OUTPUT_HANGOVER_MS,
  OUTPUT_HANGOVER_WITHOUT_LEVEL_MS,
  READING_PAUSE_MS,
  chunkText,
  estimateSpeechMs,
  confirmationWords,
  createSpeechScheduler,
  type SpeechItem,
  type SpeechPriority,
  type SpeechScheduler,
} from "../scheduler";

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
let scheduler: SpeechScheduler;

beforeEach(() => {
  clock = createClock();
  appended = [];
  scheduler = createSpeechScheduler({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    append: (text, delegationId) =>
      `append-${appended.push({ text, delegationId })}`,
  });
  scheduler.setLevelDetection(true);
  scheduler.setReady(true);
});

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
    onDelivered: null,
    onGivenUp: null,
    ...overrides,
  };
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
  function numericAnswer(text: string): { delivered: () => number } {
    let delivered = 0;
    const words = confirmationWords({
      botTitle: null,
      threadTitle: null,
      text,
    });
    scheduler.enqueue(
      item("a", { text, confirmWords: words, onDelivered: () => delivered++ }),
    );
    expect(appended).toHaveLength(1);
    return { delivered: () => delivered };
  }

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

  it("never takes a numeric token from the word splitter as proof: 1000 is not -1000, which its numeral and nothing else confirms", () => {
    expect(
      confirmationWords({
        botTitle: "Tracy",
        threadTitle: null,
        text: "-1000",
      }),
    ).toEqual(["tracy", "-1000"]);
    expect(
      confirmationWords({
        botTitle: null,
        threadTitle: null,
        text: "Deploy v1000 on 2026-10-31.",
      }),
    ).toEqual(["deploy"]);

    const answer = numericAnswer("-1000");
    scheduler.noteOutputTranscript("1000.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("It is -1,000.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(1);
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

  it("proves a date-only reply by itself whole, never by a number cut from it", () => {
    expect(
      confirmationWords({
        botTitle: null,
        threadTitle: null,
        text: "2026-10-31",
      }),
    ).toEqual(["2026-10-31"]);
    const date = numericAnswer("2026-10-31");
    scheduler.noteOutputTranscript("2026.");
    clock.advance(READING_PAUSE_MS);
    scheduler.noteOutputTranscript(" 2026-11-01.");
    clock.advance(READING_PAUSE_MS);
    expect(date.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    // The date is a streamed prefix of a longer token: nothing until the
    // utterance is complete, and then it is not the reply.
    scheduler.noteOutputTranscript("2026-10-31");
    expect(date.delivered()).toBe(0);
    scheduler.noteOutputTranscript("T12:30Z.");
    clock.advance(READING_PAUSE_MS);
    expect(date.delivered()).toBe(0);
    expect(appended).toHaveLength(3);

    scheduler.noteOutputTranscript("2026-10-31.");
    expect(date.delivered()).toBe(0);
    clock.advance(READING_PAUSE_MS);
    expect(date.delivered()).toBe(1);
  });

  it("proves a reply whose only letters are short connectives by itself whole, not by those connectives", () => {
    const text = "2026-10-31 at 12:30";
    expect(
      confirmationWords({ botTitle: null, threadTitle: null, text }),
    ).toEqual(["2026-10-31 at 12:30"]);
    const when = numericAnswer(text);
    scheduler.noteOutputTranscript("I'm looking at that now.");
    clock.advance(READING_PAUSE_MS);
    expect(when.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("2026-10-31 at 12:30.");
    clock.advance(READING_PAUSE_MS);
    expect(when.delivered()).toBe(1);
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

  it("proves a version-only reply by itself whole, its dots kept", () => {
    expect(
      confirmationWords({
        botTitle: "Tracy",
        threadTitle: null,
        text: "v1.2.3",
      }),
    ).toEqual(["tracy", "v1.2.3"]);
    const version = numericAnswer("v1.2.3");
    scheduler.noteOutputTranscript("v1.2.4.");
    clock.advance(READING_PAUSE_MS);
    scheduler.noteOutputTranscript(" 1.2.3.");
    clock.advance(READING_PAUSE_MS);
    expect(version.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("v1.2.3.");
    clock.advance(READING_PAUSE_MS);
    expect(version.delivered()).toBe(1);
  });

  it("proves a two-part version by itself whole, its internal dot splitting nothing", () => {
    const short = numericAnswer("v1.2");
    scheduler.noteOutputTranscript("v1.2.");
    clock.advance(READING_PAUSE_MS);
    expect(short.delivered()).toBe(1);
  });

  it("still proves a grouped signed number by its value: -1,000 by -1000., not by 1000.", () => {
    const answer = numericAnswer("-1,000");
    scheduler.noteOutputTranscript("1000.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" -1000.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(1);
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
      // The item is given up on with its budget spent; the next reply starts fresh.
      clock.advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);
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

  it("takes no part of the number, nor filler that happens to hold one, as proof", () => {
    const answer = numericAnswer("42");

    scheduler.noteOutputTranscript("Give me two seconds.");
    scheduler.noteOutputTranscript(" Forty, roughly.");
    expect(answer.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("It is 42.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(1);
  });

  it("judges a number only once the utterance is complete: 42 then ,000 confirms nothing at either delta, nor at the quiet", () => {
    const answer = numericAnswer("42");
    scheduler.noteOutputTranscript("42");
    expect(answer.delivered()).toBe(0);
    scheduler.noteOutputTranscript(",000");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(0);

    scheduler.noteOutputTranscript(" forty two");
    scheduler.noteOutputTranscript(" thousand.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);
  });

  it("is not 42 when a symbol makes it another value: 42% and forty-two%", () => {
    const answer = numericAnswer("42");
    scheduler.noteOutputTranscript("42%");
    clock.advance(READING_PAUSE_MS);
    scheduler.noteOutputTranscript(" or forty-two%.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(0);

    scheduler.noteOutputTranscript(" So 42.");
    clock.advance(READING_PAUSE_MS);
    expect(answer.delivered()).toBe(1);
  });

  it.each([" Minus five.", " Minus 5."])(
    "keeps the sign: %s confirms -5, five alone does not",
    (said) => {
      const negative = numericAnswer("-5");
      expect(
        confirmationWords({ botTitle: null, threadTitle: null, text: "-5" }),
      ).toEqual(["-5", "minus five", "negative five"]);
      scheduler.noteOutputTranscript("Five.");
      clock.advance(READING_PAUSE_MS);
      expect(negative.delivered()).toBe(0);
      scheduler.noteOutputTranscript(said);
      clock.advance(READING_PAUSE_MS);
      expect(negative.delivered()).toBe(1);
    },
  );

  it("does not take the unsigned digit for a negative answer, even as the whole utterance: 5 is not -5, -5. is", () => {
    const negative = numericAnswer("-5");
    scheduler.noteOutputTranscript("5");
    clock.advance(READING_PAUSE_MS);
    expect(negative.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("-5.");
    clock.advance(READING_PAUSE_MS);
    expect(negative.delivered()).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("keeps the decimal: three point five confirms 3.5, three alone does not", () => {
    const decimal = numericAnswer("3.5");
    scheduler.noteOutputTranscript("Three.");
    clock.advance(READING_PAUSE_MS);
    expect(decimal.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" Three point five.");
    clock.advance(READING_PAUSE_MS);
    expect(decimal.delivered()).toBe(1);
  });

  it("confirms a reply that is acknowledgement vocabulary by an output that is exactly it, never by one that merely holds it", () => {
    let delivered = 0;
    // Tracy speaking as herself: her name is proof the voice never says.
    const words = confirmationWords({
      botTitle: "Tracy",
      threadTitle: null,
      text: "Yes.",
    });
    expect(words).toEqual(["tracy", "yes"]);
    scheduler.enqueue(
      item("a", {
        text: "Yes.",
        confirmWords: words,
        onDelivered: () => delivered++,
      }),
    );
    expect(appended).toHaveLength(1);

    scheduler.noteOutputTranscript("Yes, give me a moment.");
    expect(delivered).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("Yes.");
    clock.advance(READING_PAUSE_MS);
    expect(delivered).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("reads the whole utterance before taking it as exactly the reply: Yes, one moment. streamed in two deltas confirms nothing", () => {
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

    scheduler.noteOutputTranscript("Yes");
    clock.advance(OUTPUT_HANGOVER_MS - 1);
    scheduler.noteOutputTranscript(", one moment.");
    clock.advance(READING_PAUSE_MS);
    expect(delivered).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);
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

  it.each(["Minus five.", "Minus 5."])(
    "does not take a signed number for the unsigned one: %s is not 5",
    (said) => {
      const five = numericAnswer("5");
      scheduler.noteOutputTranscript(said);
      clock.advance(READING_PAUSE_MS);
      expect(five.delivered()).toBe(0);
      scheduler.noteOutputTranscript(" Just 5.");
      clock.advance(READING_PAUSE_MS);
      expect(five.delivered()).toBe(1);
    },
  );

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

  it("takes repetitions of the whole reply as the reply, and nothing else beside them: Yes. Yes. confirms Yes., Yes. Right. does not", () => {
    const yes = (): { delivered: () => number } => {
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
      return { delivered: () => delivered };
    };
    const first = yes();
    scheduler.noteOutputTranscript("Yes. Right.");
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("Yes. Yes!");
    clock.advance(READING_PAUSE_MS);
    expect(first.delivered()).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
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

  it.each([
    {
      said: "other words after each append",
      after: [OTHER, OTHER, OTHER],
      heard: true,
    },
    {
      said: "other words after the first append only",
      after: [OTHER, "", ""],
      heard: true,
    },
    {
      said: "only a backchannel after each append",
      after: ["Mm-hmm.", "Mm-hmm.", "Mm-hmm."],
      heard: false,
    },
  ])("tells onGivenUp $heard for $said", ({ after, heard }) => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));

    for (const words of after) {
      if (words !== "") scheduler.noteOutputTranscript(words);
      clock.advance(CONFIRM_WINDOW_MS);
    }

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(onGivenUp).toHaveBeenCalledExactlyOnceWith(heard);
  });

  it("tells onGivenUp true when words came after the first append and the next two are refused", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    scheduler.noteOutputTranscript(OTHER);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteAppendRefused("append-2");
    scheduler.noteAppendRefused("append-3");

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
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
    scheduler.noteOutputTranscript("Let me think about something else.");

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
  },
  {
    said: "a reply the voice stopped reading",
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
  },
];

describe("recorded readings", () => {
  it.each(RECORDINGS)(
    "holds the next item until the voice is done with $said",
    ({ text, pieces, doneAfterMs }) => {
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

      let at = 0;
      for (const [ms, words] of pieces) {
        clock.advance(ms - at);
        at = ms;
        scheduler.noteOutputTranscript(words);
        expect(appended).toHaveLength(1);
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

  it("hands a text begun but not read through over again, whole and once, then its rest, then the next item", () => {
    const onDelivered = vi.fn();
    longThenShort(onDelivered);
    scheduler.noteOutputTranscript("alpha");

    replaceEngine();

    expect(appended.map((entry) => entry.text)).toEqual([first, first]);
    readLast();
    expect(onDelivered).not.toHaveBeenCalled();
    readLast();
    expect(appended.map((entry) => entry.text)).toEqual([
      first,
      first,
      second,
      "reply b",
    ]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("does not repeat a text already read through", () => {
    longThenShort(() => {});
    scheduler.noteOutputTranscript(first);

    replaceEngine();

    expect(appended.map((entry) => entry.text)).toEqual([first, second]);
  });

  it("does not take up a text the person had cut short", () => {
    const onDelivered = vi.fn();
    longThenShort(onDelivered);
    scheduler.noteOutputTranscript("alpha alpha alpha");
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
        clock.advance(600);
        scheduler.noteOutputTranscript(JAPANESE.slice(at, at + 5));
        expect(appended).toHaveLength(1);
      }
      if (watched) scheduler.noteOutputLevel(false);
      clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS);

      expect(appended.map((entry) => entry.text)).toEqual([
        JAPANESE,
        "reply b",
      ]);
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
    scheduler.noteOutputTranscript(JAPANESE.slice(0, 12));
    scheduler.noteInputTranscript();

    clock.advance(READING_PAUSE_MS);

    expect(appended.map((entry) => entry.text)).toEqual([JAPANESE, "reply b"]);
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("hands a Japanese sentence over again when the voice only asked for a moment", () => {
    const onDelivered = vi.fn();
    japaneseThenShort(onDelivered);
    scheduler.noteOutputTranscript("はい、少々お待ちください。");

    clock.advance(estimateSpeechMs(JAPANESE));

    expect(appended.map((entry) => entry.text)).toEqual([JAPANESE, JAPANESE]);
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
