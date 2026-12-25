import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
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
/** What was given to the voice and when it was turned off and on, in order. */
let heard: string[];
let scheduler: SpeechScheduler;

beforeEach(() => {
  clock = createClock();
  appended = [];
  heard = [];
  scheduler = createSpeechScheduler({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    append: (text, delegationId) => {
      heard.push(text);
      return `append-${appended.push({ text, delegationId })}`;
    },
    setAudible: (audible) => heard.push(audible ? "audible" : "silent"),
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
    closing: null,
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
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(answer.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("It is -1,000.");
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
    scheduler.noteOutputTranscript(" 2026-11-01.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(date.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    // The date is a streamed prefix of a longer token: nothing until the
    // utterance is complete, and then it is not the reply.
    scheduler.noteOutputTranscript("2026-10-31");
    expect(date.delivered()).toBe(0);
    scheduler.noteOutputTranscript("T12:30Z.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(date.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(3);

    scheduler.noteOutputTranscript("2026-10-31.");
    expect(date.delivered()).toBe(0);
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(date.delivered()).toBe(1);
  });

  it("proves a reply whose only letters are short connectives by itself whole, not by those connectives", () => {
    const text = "2026-10-31 at 12:30";
    expect(
      confirmationWords({ botTitle: null, threadTitle: null, text }),
    ).toEqual(["2026-10-31 at 12:30"]);
    const when = numericAnswer(text);
    scheduler.noteOutputTranscript("I'm looking at that now.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(when.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("2026-10-31 at 12:30.");
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(delivered).toBe(1);
  });

  it("takes a comma between repeated times as a separator, the colon inside them splitting nothing", () => {
    const time = numericAnswer("12:30");
    scheduler.noteOutputTranscript("12:30, 12:30.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(time.delivered()).toBe(1);
  });

  it("keeps a grouping comma inside a number whole: 1,000. confirms 1,000", () => {
    const grouped = numericAnswer("1,000");
    scheduler.noteOutputTranscript("1,000.");
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
    scheduler.noteOutputTranscript(" 1.2.3.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(version.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("v1.2.3.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(version.delivered()).toBe(1);
  });

  it("proves a two-part version by itself whole, its internal dot splitting nothing", () => {
    const short = numericAnswer("v1.2");
    scheduler.noteOutputTranscript("v1.2.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(short.delivered()).toBe(1);
  });

  it("still proves a grouped signed number by its value: -1,000 by -1000., not by 1000.", () => {
    const answer = numericAnswer("-1,000");
    scheduler.noteOutputTranscript("1000.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(answer.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" -1000.");
    clock.advance(OUTPUT_HANGOVER_MS);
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
      clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(answer.delivered()).toBe(1);
  });

  it("judges a number only once the utterance is complete: 42 then ,000 confirms nothing at either delta, nor at the quiet", () => {
    const answer = numericAnswer("42");
    scheduler.noteOutputTranscript("42");
    expect(answer.delivered()).toBe(0);
    scheduler.noteOutputTranscript(",000");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(answer.delivered()).toBe(0);

    scheduler.noteOutputTranscript(" forty two");
    scheduler.noteOutputTranscript(" thousand.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(answer.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);
  });

  it("is not 42 when a symbol makes it another value: 42% and forty-two%", () => {
    const answer = numericAnswer("42");
    scheduler.noteOutputTranscript("42%");
    clock.advance(OUTPUT_HANGOVER_MS);
    scheduler.noteOutputTranscript(" or forty-two%.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(answer.delivered()).toBe(0);

    scheduler.noteOutputTranscript(" So 42.");
    clock.advance(OUTPUT_HANGOVER_MS);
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
      clock.advance(OUTPUT_HANGOVER_MS);
      expect(negative.delivered()).toBe(0);
      scheduler.noteOutputTranscript(said);
      clock.advance(OUTPUT_HANGOVER_MS);
      expect(negative.delivered()).toBe(1);
    },
  );

  it("does not take the unsigned digit for a negative answer, even as the whole utterance: 5 is not -5, -5. is", () => {
    const negative = numericAnswer("-5");
    scheduler.noteOutputTranscript("5");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(negative.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("-5.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(negative.delivered()).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("keeps the decimal: three point five confirms 3.5, three alone does not", () => {
    const decimal = numericAnswer("3.5");
    scheduler.noteOutputTranscript("Three.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(decimal.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" Three point five.");
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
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
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(delivered).toBe(1);
  });

  it("confirms the answer 1 by an output that is exactly it, and not by the acknowledgement one moment", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputTranscript("One moment");
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("One.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("does not take a streamed One as the answer 1 before the utterance is complete: One + moment. confirms nothing, One + . does at the quiet", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputTranscript("One");
    clock.advance(OUTPUT_HANGOVER_MS - 1);
    scheduler.noteOutputTranscript(" moment.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("One");
    expect(first.delivered()).toBe(0);
    scheduler.noteOutputTranscript(".");
    expect(first.delivered()).toBe(0);
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(1);
  });

  it("matches a complete number only, never the start of a larger one: 42,000 and forty two thousand are not 42", () => {
    const answer = numericAnswer("42");
    scheduler.noteOutputTranscript("About 42,000.");
    scheduler.noteOutputTranscript(" Or forty two thousand.");
    expect(answer.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" So, forty two.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(answer.delivered()).toBe(1);
  });

  it.each(["Minus five.", "Minus 5."])(
    "does not take a signed number for the unsigned one: %s is not 5",
    (said) => {
      const five = numericAnswer("5");
      scheduler.noteOutputTranscript(said);
      clock.advance(OUTPUT_HANGOVER_MS);
      expect(five.delivered()).toBe(0);
      scheduler.noteOutputTranscript(" Just 5.");
      clock.advance(OUTPUT_HANGOVER_MS);
      expect(five.delivered()).toBe(1);
    },
  );

  it("waits for trusted playback to stop before taking an output as complete: One under speech is not the answer until quiet, and moment. before quiet rejects it", () => {
    const first = numericAnswer("1");
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("One");
    clock.advance(OUTPUT_HANGOVER_MS);
    // The transcript fell quiet, the detector still hears speech.
    expect(first.delivered()).toBe(0);
    scheduler.noteOutputTranscript(" moment.");
    scheduler.noteOutputLevel(false);
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript("One.");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(0);
    scheduler.noteOutputLevel(false);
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
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    expect(appended).toHaveLength(2);

    scheduler.noteOutputTranscript("Yes. Yes!");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(first.delivered()).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("runs onDelivered once when the transcript holds a confirm word", () => {
    let delivered = 0;
    scheduler.enqueue(item("a", { onDelivered: () => delivered++ }));

    scheduler.noteOutputTranscript("Tracy says");
    scheduler.noteOutputTranscript(" tracy again");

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
    let givenUp = 0;
    let delivered = 0;
    scheduler.enqueue(
      item("a", { onGivenUp: () => givenUp++, onDelivered: () => delivered++ }),
    );

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS - 1; i++) {
      clock.advance(CONFIRM_WINDOW_MS);
    }
    expect(givenUp).toBe(0);
    clock.advance(CONFIRM_WINDOW_MS);
    clock.advance(CONFIRM_WINDOW_MS);

    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(givenUp).toBe(1);
    expect(delivered).toBe(0);
    expect(scheduler.pendingCount()).toBe(0);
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

  it("reports an appended item queued after suspension refunded its attempt", () => {
    scheduler.enqueue(item("a", {}));
    scheduler.setReady(false);
    scheduler.suspendInFlight();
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
    // Facts are clear, but a's words are still to come.
    expect(scheduler.isClear()).toBe(true);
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

  it("does not come back when the voice is suspended and resumed", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    scheduler.withdraw("a");

    scheduler.setReady(false);
    scheduler.suspendInFlight();
    scheduler.setReady(true);
    clock.advance(CONFIRM_WINDOW_MS * (MAX_DELIVERY_ATTEMPTS + 1));

    expect(appended).toEqual([{ text: "reply a", delegationId: "d-a" }]);
    expect(scheduler.pendingCount()).toBe(0);
    expect(onGivenUp).not.toHaveBeenCalled();
  });
});

describe("a withdrawn item suspended in flight", () => {
  it("keeps draining through the pause: its late words confirm nothing, and the next item goes only once they are over", () => {
    const onDelivered = vi.fn();
    scheduler.enqueue(item("a", {}));
    scheduler.enqueue(item("b", { onDelivered }));
    scheduler.withdraw("a");

    scheduler.setReady(false);
    scheduler.suspendInFlight();
    scheduler.setReady(true);
    expect(appended).toHaveLength(1);

    // The engine goes on producing the withdrawn item's words.
    scheduler.noteOutputTranscript("Tracy says reply a");
    expect(onDelivered).not.toHaveBeenCalled();
    expect(appended).toHaveLength(1);

    clock.advance(OUTPUT_HANGOVER_MS);
    expect(appended.map((entry) => entry.text)).toEqual(["reply a", "reply b"]);
    expect(onDelivered).not.toHaveBeenCalled();

    scheduler.noteOutputTranscript("Tracy says reply b");
    expect(onDelivered).toHaveBeenCalledTimes(1);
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
    expect(delivered).toBe(0);
    expect(scheduler.pendingCount()).toBe(1);

    scheduler.noteOutputTranscript(" The deployment completed");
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

  it("keeps a never-appended item through suspension and handoff for its first append", () => {
    scheduler.setReady(false);
    scheduler.enqueue(item("hold", { retry: false }));
    scheduler.suspendInFlight();
    scheduler.handoff();
    expect(appended).toEqual([]);
    scheduler.setReady(true);
    expect(appended).toEqual([{ text: "reply hold", delegationId: null }]);
  });

  it("drains an appended item across suspension without requeueing it", () => {
    scheduler.enqueue(item("hold", { retry: false }));
    scheduler.enqueue(item("reply", {}));
    scheduler.setReady(false);
    scheduler.suspendInFlight();
    scheduler.setReady(true);
    expect(appended.map((entry) => entry.text)).toEqual(["reply hold"]);
    scheduler.noteOutputTranscript("reply hold");
    clock.advance(OUTPUT_HANGOVER_MS);
    expect(appended.map((entry) => entry.text)).toEqual([
      "reply hold",
      "reply reply",
    ]);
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
  it("appends one item at most MAX_DELIVERY_ATTEMPTS times across repeated replacements, then drops it", () => {
    const onGivenUp = vi.fn();
    scheduler.enqueue(item("a", { onGivenUp }));
    for (let cycle = 0; cycle < 5; cycle++) {
      scheduler.handoff();
      scheduler.setReady(true);
    }

    expect(onGivenUp).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(scheduler.pendingCount()).toBe(0);
  });
});

describe("an item suspended in flight", () => {
  it("is confirmed by none of its silenced speech, waits at the front, and is appended again as a fresh item", () => {
    let delivered = 0;
    let givenUp = 0;
    scheduler.enqueue(
      item("a", {
        onDelivered: () => delivered++,
        onGivenUp: () => givenUp++,
      }),
    );
    scheduler.enqueue(item("b", {}));
    expect(appended).toHaveLength(1);

    scheduler.setReady(false);
    scheduler.suspendInFlight();
    // The engine goes on producing the words nobody heard.
    scheduler.noteOutputTranscript("Tracy says reply a");
    expect(delivered).toBe(0);
    expect(scheduler.pendingCount()).toBe(2);
    clock.advance(CONFIRM_WINDOW_MS * (MAX_DELIVERY_ATTEMPTS + 1));
    expect(appended).toHaveLength(1);
    expect(givenUp).toBe(0);

    scheduler.setReady(true);
    expect(appended.map((entry) => entry.text)).toEqual(["reply a", "reply a"]);
    scheduler.noteOutputTranscript("Tracy says reply a");
    expect(delivered).toBe(1);
  });

  it("gets its spent attempt back: the silenced append does not count", () => {
    let givenUp = 0;
    scheduler.enqueue(item("a", { onGivenUp: () => givenUp++ }));
    scheduler.setReady(false);
    scheduler.suspendInFlight();
    scheduler.setReady(true);

    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      clock.advance(CONFIRM_WINDOW_MS);
    }
    expect(appended).toHaveLength(1 + MAX_DELIVERY_ATTEMPTS);
    expect(givenUp).toBe(1);
  });

  it("is a no-op with nothing in flight", () => {
    scheduler.noteOutputLevel(true);
    scheduler.enqueue(item("a", {}));
    scheduler.suspendInFlight();
    scheduler.noteOutputLevel(false);
    expect(appended).toEqual([{ text: "reply a", delegationId: "d-a" }]);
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

  it("keeps the playback floor after a matching transcript confirms the long item early", () => {
    scheduler.setLevelDetection(false);
    const longText = "word ".repeat(33).trim();
    let delivered = 0;
    scheduler.enqueue(
      item("a", { text: longText, onDelivered: () => delivered++ }),
    );
    scheduler.enqueue(item("b", {}));

    clock.advance(640);
    scheduler.noteOutputTranscript("Tracy says");
    expect(delivered).toBe(1);

    clock.advance(4_000);
    expect(appended).toHaveLength(1);

    clock.advance(estimateSpeechMs(longText) - 4_640 - 1);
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

describe("a refused text", () => {
  const sentences = (word: string): string =>
    `${`${word} `.repeat(200).trim()}.`;

  it("is handed over again at once in smaller texts, and delivered", () => {
    const onDelivered = vi.fn();
    const text = Array.from(
      { length: 3 },
      () => `${"word ".repeat(100).trim()}.`,
    ).join(" ");
    scheduler.enqueue(item("a", { text, confirmWords: ["word"], onDelivered }));
    expect(appended.map((entry) => entry.text)).toEqual([text]);

    scheduler.noteAppendRefused("append-1");

    const again = appended.slice(1).map((entry) => entry.text);
    expect(again.length).toBeGreaterThan(1);
    for (const chunk of again) {
      expect(chunk.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS / 2);
    }
    expect(again.join(" ")).toBe(text);
    scheduler.noteOutputTranscript(text);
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
    expect(onGivenUp).toHaveBeenCalledTimes(1);
    expect(onDelivered).not.toHaveBeenCalled();
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("goes again alone when the text before it is read, and the item is delivered only after it", () => {
    const onDelivered = vi.fn();
    const first = sentences("alpha");
    const second = sentences("bravo");
    scheduler.enqueue(
      item("a", {
        text: `${first} ${second}`,
        confirmWords: ["alpha", "bravo"],
        onDelivered,
      }),
    );
    expect(appended.map((entry) => entry.text)).toEqual([first, second]);

    scheduler.noteAppendRefused("append-2");
    expect(appended).toHaveLength(2);
    scheduler.noteOutputTranscript(first);
    clock.advance(READING_PAUSE_MS);

    const again = appended.slice(2).map((entry) => entry.text);
    expect(again.join(" ")).toBe(second);
    expect(onDelivered).not.toHaveBeenCalled();
    scheduler.noteOutputTranscript(second);
    expect(onDelivered).toHaveBeenCalledTimes(1);
    clock.advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);
    expect(appended).toHaveLength(2 + again.length);
  });

  it("changes nothing when its id is of no text in flight", () => {
    const onDelivered = vi.fn();
    scheduler.enqueue(item("a", { onDelivered }));
    scheduler.enqueue(item("b", {}));

    scheduler.noteAppendRefused("append-unknown");

    expect(appended).toHaveLength(1);
    expect(scheduler.pendingCount()).toBe(2);
    scheduler.noteOutputTranscript("Tracy says reply a");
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

  it("appends several chunks for an item longer than CHUNK_MAX_CHARS", () => {
    const sentence = `${"word ".repeat(100).trim()}.`;
    const text = Array.from({ length: 10 }, () => sentence).join(" ");
    scheduler.enqueue(item("a", { text }));

    expect(appended.length).toBeGreaterThan(1);
    for (const chunk of appended) {
      expect(chunk.text.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    }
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
    scheduler.noteOutputTranscript(" Mm.");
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
      after: OUTPUT_HANGOVER_MS,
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

  it("frees the voice at once when more was said after the whole of it", () => {
    reading();
    scheduler.enqueue(item("b", {}));
    scheduler.noteOutputLevel(true);
    scheduler.noteOutputTranscript(`${READING} Okay.`);
    // Long enough for the sound, and short of the pause that ends a reading.
    clock.advance(2_000);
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
  // 17 letters and digits, at 45 ms each.
  const TEXT = "File 42. Allow or deny?";
  const ENOUGH_MS = 765;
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
    clock.advance(READING_PAUSE_MS - 1);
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
    clock.advance(READING_PAUSE_MS - 300);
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
    { stretches: [ENOUGH_MS - 45], delivered: 0 },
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

  it("is audible three seconds after the last word of one that stopped part-way", () => {
    reading();
    starts("Deploy to");
    scheduler.cutShort("a");

    stops();
    clock.advance(READING_PAUSE_MS - 1_001);
    expect(audible()).toBe(false);
    clock.advance(1);

    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  it("counts the pause from the last word, not from the tap", () => {
    reading();
    starts("Deploy to");
    stops();
    clock.advance(100);

    scheduler.cutShort("a");
    clock.advance(READING_PAUSE_MS - 1_101);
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
    { text: READING, bound: boundMs(READING) },
    { text: LONG, bound: boundMs(LONG) },
  ])("is audible after $bound ms when it never sounds", ({ text, bound }) => {
    give(text, null);

    scheduler.cutShort("a");
    clock.advance(bound - 1);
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
    expect(heard).toEqual([READING, "silent", "audible", "reply b"]);
  });

  it.each([
    { how: "the session is handed off", end: () => scheduler.handoff() },
    { how: "the call resets", end: () => scheduler.reset() },
    { how: "the scheduler is disposed", end: () => scheduler.dispose() },
  ])("is audible at once when $how", ({ end }) => {
    reading();
    starts("Deploy to");
    scheduler.cutShort("a");

    end();

    expect(heard).toEqual([READING, "silent", "audible"]);
  });

  it("leaves no wait behind that could cut the next one short", () => {
    reading();
    starts(READING);
    scheduler.cutShort("a");
    stops();

    scheduler.handoff();
    scheduler.setLevelDetection(true);
    scheduler.setReady(true);
    clock.advance(READING_PAUSE_MS);

    expect(appended.map(({ text }) => text)).toEqual([READING, "reply b"]);
  });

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

  it("is silent without a detector until three seconds after the transcript is quiet", () => {
    scheduler.setLevelDetection(false);
    reading();
    scheduler.cutShort("a");
    scheduler.noteOutputTranscript(READING);

    clock.advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS + READING_PAUSE_MS - 1);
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

  it("is audible three seconds after the last word of a line with no closing", () => {
    give("The nightly build has finished.", null);
    starts("The nightly");
    scheduler.cutShort("a");

    stops();
    clock.advance(READING_PAUSE_MS - 1_000 - 1);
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
