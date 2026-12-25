import { spokenLetters } from "./call";

/**
 * The speech scheduler: the one owner of every utterance the app asks the
 * voice to make. The model's own speech (its acknowledgements, its small
 * talk) is the vendor's and is tracked here, never controlled.
 *
 * It tracks three independent facts, not one phase, because the session is
 * full duplex and any two can overlap:
 *
 *  - input activity: the person is speaking (an input transcript delta landed
 *    within {@link INPUT_ACTIVE_WINDOW_MS});
 *  - output playback: the voice is speaking (the remote track carries sound,
 *    or an output transcript delta landed within {@link OUTPUT_HANGOVER_MS});
 *  - a pending acknowledgement: a delegation was created and the model's
 *    automatic acknowledgement has not yet been spoken through.
 *
 * An item is appended only when all three are clear (probe: an append
 * while the person speaks is backchannelled and never spoken) and the text
 * handed over last has been read to its end (probe: one handed over during a
 * reading cuts it short at the next clause). Delivery is
 * confirmed by CONTENT: the output transcript after the append must contain
 * a word of the item's own (the bot's name, the thread's title, a key noun);
 * a bare "Mm-hmm" is not delivery. An unconfirmed item is retried at the next
 * clear moment up to {@link MAX_DELIVERY_ATTEMPTS}, then left for the bell.
 * Filler opts out of retries: its acknowledgement budget is one append.
 *
 * Priorities, highest first: an `ask` (the voice has a question for the
 * person), the `focused` reply they are waiting on, a reply `elsewhere`, the
 * `briefing`.
 */

import { SPEAKING_HANGOVER_MS } from "@/lib/voice/audio-level";
import { withLettersApart } from "@/lib/voice/said-words";

export type SpeechPriority = "ask" | "focused" | "elsewhere" | "briefing";

const PRIORITY_ORDER: ReadonlyArray<SpeechPriority> = [
  "ask",
  "focused",
  "elsewhere",
  "briefing",
];

export interface SpeechItem {
  readonly id: string;
  readonly priority: SpeechPriority;
  /** What the voice is given to say, word for word. */
  readonly text: string;
  /** The request this answers, or `null` for an interjection. */
  readonly delegationId: string | null;
  /** Retry useful speech; filler gets only one append, even if unconfirmed. */
  readonly retry: boolean;
  /**
   * Words whose appearance in the output transcript prove the item was
   * spoken. Compared case-insensitively on word boundaries; see
   * {@link confirmationWords}.
   */
  readonly confirmWords: ReadonlyArray<string>;
  /** Set where hearing only the item's start is not hearing it. */
  readonly ending: SpeechEnding | null;
  /** Runs once, when delivery is confirmed. */
  readonly onDelivered: (() => void) | null;
  /**
   * Runs once if the item is given up on: its attempts are spent without a
   * confirmed delivery, or a replacement takes the engine with none left.
   * Never after `onDelivered`, and not when the session ends.
   */
  readonly onGivenUp: (() => void) | null;
}

/**
 * For an item that counts as delivered only once it was heard whole: the
 * output has said its own words, then the words it closes with, and has then
 * fallen quiet after as much sound as they need, where a trusted detector can
 * tell. An utterance that stops short of that is an attempt spent.
 */
export interface SpeechEnding {
  /**
   * What the item says before its closing, in parts that must each be heard,
   * in this order. One with no word in it can never be.
   */
  readonly own: ReadonlyArray<string>;
  /** The words its text closes with. */
  readonly words: string;
}

/** The three facts, as the call bar and the store read them. */
export interface SpeechActivity {
  /** Until when the person counts as speaking; `null` when they are not. */
  readonly inputActiveUntil: number | null;
  readonly outputPlaying: boolean;
  readonly ackPending: boolean;
}

export interface SpeechSchedulerDeps {
  /** Hands the voice one text; its id, or `null` for one that did not go. */
  readonly append: (text: string, delegationId: string | null) => string | null;
  readonly now: () => number;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface SpeechScheduler {
  enqueue(item: SpeechItem): void;
  /**
   * Takes an item back whatever its stage: a queued one is dropped; one in
   * flight runs neither of its callbacks and is never retried, but keeps the
   * slot while its own output drains (until that utterance completes, or its
   * confirm window ends), so the words it was already given can never be
   * read as another item's delivery. Returns whether it was ever appended,
   * including while queued for retry or after an attempt was refunded; absent
   * means the item is no longer held by this scheduler.
   */
  withdraw(itemId: string): "unappended" | "appended" | "absent";
  /**
   * Re-labels a queued item's delegation before it is appended (its request
   * was placed after it was scheduled). A no-op once the item is in flight
   * or gone.
   */
  relabel(itemId: string, delegationId: string | null): void;
  noteInputTranscript(): void;
  noteOutputTranscript(text: string): void;
  /**
   * The vendor refused an append: nothing of it is said. Its item is handed
   * over again in smaller texts, from the first one refused, while it has
   * attempts left. A no-op for an append of no item in flight.
   */
  noteAppendRefused(appendId: string): void;
  /** The remote track's sound level crossed the speaking threshold, or fell under it. */
  noteOutputLevel(playing: boolean): void;
  /**
   * Whether a sound-level detector watches the voice's track. Without one,
   * "quiet" is inferred from the output transcript alone, which runs ahead
   * of the sound, so the hangover after a delta is the conservative
   * {@link OUTPUT_HANGOVER_WITHOUT_LEVEL_MS} rather than {@link OUTPUT_HANGOVER_MS}.
   */
  setLevelDetection(available: boolean): void;
  noteDelegationCreated(): void;
  /**
   * Whether the engine can take appends. Nothing is appended while `false`:
   * before the first session starts, during a replacement, after an end.
   */
  setReady(ready: boolean): void;
  /**
   * The voice was silenced under the item being spoken (paused for
   * dictation): the in-flight item goes back to the front of the queue as
   * if it had never been appended, its spent attempt refunded, and the
   * transcript of its silent speech confirms nothing. Single-append filler
   * instead stays withdrawn and draining. Retriable speech is appended again
   * as a fresh item once appends are taken again. One withdrawn while in
   * flight is left draining, never requeued. A no-op with nothing in flight.
   */
  suspendInFlight(): void;
  /**
   * The vendor session is being replaced under the same person: every fact
   * the old engine produced is retired (its playback, its acknowledgement,
   * its in-flight append and the detector it was heard through), while the
   * items themselves stay queued, now under no delegation (the old session's
   * ids mean nothing to the new one). Appends wait for `setReady(true)`.
   */
  handoff(): void;
  activity(): SpeechActivity;
  /** Whether the voice can be handed a text right now. */
  isClear(): boolean;
  /** Items waiting or in flight. */
  pendingCount(): number;
  /** The id of the item the voice was last given to say; `null` for none. */
  lastAppended(): string | null;
  subscribe(listener: (activity: SpeechActivity) => void): () => void;
  /**
   * A session ended: forgets every item and timer and clears the facts, and
   * stays usable for the next session. Listeners stay subscribed.
   */
  reset(): void;
  /** `reset`, and refuses every later item: the scheduler is gone for good. */
  dispose(): void;
}

/** Input transcript deltas this close together are one stretch of speech. */
export const INPUT_ACTIVE_WINDOW_MS = 1_200;
/**
 * An output transcript delta means the voice is still speaking this long
 * after it, when a sound-level detector will say when it actually stops.
 */
export const OUTPUT_HANGOVER_MS = 700;
/**
 * The same hangover with no detector: the transcript runs ahead of the
 * sound (probe: text 0.64 s after the append, speech 0.94 s, nine seconds
 * of it for 33 words), so a short item's whole audio fits inside this wait.
 */
export const OUTPUT_HANGOVER_WITHOUT_LEVEL_MS = 4_000;
/**
 * How long an appended item is taken to be playing when no trusted detector
 * can say: a lead for the model to begin, then a budget per word. The probe
 * heard 33 words in about nine seconds; this allows eleven. Until it
 * has run, nothing else is appended: an append during that audio is the one
 * the probe says is never spoken.
 */
const SPEECH_LEAD_MS = 1_000;
const SPEECH_MS_PER_WORD = 300;

/** The time the voice is held to need for `text`, without a detector. */
export function estimateSpeechMs(text: string): number {
  return SPEECH_LEAD_MS + wordsOf(text).length * SPEECH_MS_PER_WORD;
}

/**
 * The least sound a letter of a text takes when all of it is said. In the probe
 * a line of 30 letters or more took 52 ms a letter at the fastest, and one that
 * lost its closing question 33 to 37, though the transcript could still hold it.
 */
const LEAST_SOUND_MS_PER_LETTER = 45;
/** How long the sound of an item may stay away once the transcript has it whole. */
const SOUND_WAIT_MS = 2_000;

/** The sound without which `text` cannot have been said to its end. */
function leastSoundMs(text: string): number {
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return letters * LEAST_SOUND_MS_PER_LETTER;
}

/**
 * The model's automatic acknowledgement starts about half a second after a
 * delegation and is a few words long. One that never comes (a request the
 * model answered itself) must not hold the queue forever.
 */
export const ACK_TIMEOUT_MS = 4_000;
/** How long after an append its words are awaited in the output transcript. */
export const CONFIRM_WINDOW_MS = 8_000;
export const MAX_DELIVERY_ATTEMPTS = 3;
/**
 * How long the voice may pause inside a reading. Until the end of the text
 * handed over last is in the output transcript, only a transcript quiet for
 * this long says the voice is done with it. The probe's longest pause that was
 * silent as well was 2.0 s, between two texts of one reply.
 */
export const READING_PAUSE_MS = 3_000;
/** How many of a text's last letters and digits tell that its end was read. */
const READING_END_LETTERS = 8;
/**
 * The most one append carries, in characters of English. The vendor takes 500
 * tokens: the probe had 2,300 such characters accepted and 2,800 refused.
 */
export const CHUNK_MAX_CHARS = 2_000;
/**
 * What a character beyond basic Latin counts for: the probe had 600 of
 * Japanese accepted and 900 refused, so 500 make a full text.
 */
const DENSE_CHAR_WEIGHT = 4;

interface QueuedItem {
  /** Re-labelled at a handoff: the delegation id belongs to one session. */
  item: SpeechItem;
  attempts: number;
  /** An append happened, even if suspension later refunded its attempt. */
  appended: boolean;
}

/** One text of an item, as it was handed over. */
interface HandedText {
  readonly appendId: string | null;
  readonly text: string;
  refused: boolean;
}

interface InFlight {
  readonly queued: QueuedItem;
  readonly handed: ReadonlyArray<HandedText>;
  transcript: string;
  /** It was said to its {@link SpeechEnding}; the rest is waiting for quiet. */
  endSaid: boolean;
  /** How long it has sounded; `null` while no trusted detector can tell. */
  soundMs: number | null;
  /** When the sound it is making now began. */
  soundingSince: number | null;
  timer: unknown;
  /**
   * Taken back after its append: it confirms nothing and is not retried,
   * and holds the slot only until its own output is over.
   */
  withdrawn: boolean;
}

export function createSpeechScheduler(
  deps: SpeechSchedulerDeps,
): SpeechScheduler {
  const queue: QueuedItem[] = [];
  const listeners = new Set<(activity: SpeechActivity) => void>();
  let inputActiveUntil: number | null = null;
  let inputTimer: unknown = null;
  let outputLevelPlaying = false;
  let outputTranscriptUntil: number | null = null;
  let outputTimer: unknown = null;
  /** The transcript fell quiet while trusted playback went on: the completion check waits for it. */
  let completionPending = false;
  /** When the last output transcript delta arrived; the quiet deadline is measured from it. */
  let lastOutputTranscriptAt: number | null = null;
  let ackPending = false;
  let ackHeardSpeech = false;
  let ackTimer: unknown = null;
  let inFlight: InFlight | null = null;
  let lastAppendedId: string | null = null;
  let disposed = false;
  let ready = false;
  let levelDetection = false;
  /**
   * The playback floor: until when the last appended item's own audio is
   * taken to be playing, lacking a trusted detector. Independent of delivery
   * confirmation, which only settles the item: the words may be confirmed
   * 640 ms in while the sound runs for nine seconds more, and an append in
   * that time is never spoken.
   */
  let floorUntil: number | null = null;
  let floorTimer: unknown = null;
  /**
   * The text handed over last, until its end is heard: its last letters, and
   * the last ones the voice has said since. Independent of delivery, which its
   * first content word confirms.
   */
  let reading: { readonly end: string; heard: string } | null = null;
  let readingTimer: unknown = null;

  const outputHangoverMs = (): number =>
    levelDetection ? OUTPUT_HANGOVER_MS : OUTPUT_HANGOVER_WITHOUT_LEVEL_MS;

  const outputPlaying = (): boolean =>
    outputLevelPlaying ||
    (outputTranscriptUntil !== null && outputTranscriptUntil > deps.now()) ||
    (!levelDetection && floorUntil !== null && floorUntil > deps.now());

  const activity = (): SpeechActivity => ({
    inputActiveUntil:
      inputActiveUntil !== null && inputActiveUntil > deps.now()
        ? inputActiveUntil
        : null,
    outputPlaying: outputPlaying(),
    ackPending,
  });

  const isReading = (): boolean =>
    reading !== null &&
    lastOutputTranscriptAt !== null &&
    lastOutputTranscriptAt + READING_PAUSE_MS > deps.now();

  const isClear = (): boolean => {
    const current = activity();
    return (
      current.inputActiveUntil === null &&
      !current.outputPlaying &&
      !current.ackPending &&
      !isReading()
    );
  };

  const notify = (): void => {
    const current = activity();
    for (const listener of listeners) listener(current);
  };

  const clearAck = (): void => {
    if (!ackPending) return;
    ackPending = false;
    ackHeardSpeech = false;
    if (ackTimer !== null) {
      deps.clearTimer(ackTimer);
      ackTimer = null;
    }
  };

  const takeNext = (): QueuedItem | null => {
    for (const priority of PRIORITY_ORDER) {
      const index = queue.findIndex(
        (entry) => entry.item.priority === priority,
      );
      if (index !== -1) {
        const [entry] = queue.splice(index, 1);
        return entry;
      }
    }
    return null;
  };

  /**
   * Arms the quiet deadline: the hangover in force, measured from the last
   * transcript delta. Re-armed when the rule changes with the detector's
   * health, so a deadline is never judged early under the shorter rule.
   */
  function armOutputQuiet(): void {
    if (lastOutputTranscriptAt === null) return;
    completionPending = false;
    const deadline = lastOutputTranscriptAt + outputHangoverMs();
    outputTranscriptUntil = deadline;
    if (outputTimer !== null) deps.clearTimer(outputTimer);
    outputTimer = deps.setTimer(
      onOutputQuiet,
      Math.max(0, deadline - deps.now()),
    );
  }

  /** Hears `text` against the end of the text being read. */
  function followReading(text: string): void {
    if (readingTimer !== null) deps.clearTimer(readingTimer);
    readingTimer = null;
    if (reading === null) return;
    reading.heard = (reading.heard + spokenLetters(text)).slice(
      -READING_END_LETTERS,
    );
    if (reading.heard.endsWith(reading.end)) {
      reading = null;
      return;
    }
    readingTimer = deps.setTimer(() => {
      readingTimer = null;
      onFactsChanged();
    }, READING_PAUSE_MS);
  }

  /** The transcript has been quiet for the hangover in force. */
  function onOutputQuiet(): void {
    outputTimer = null;
    // The utterance is complete once the transcript has fallen quiet AND
    // trusted playback has stopped: a healthy detector still hearing speech
    // says the utterance goes on, whatever the transcript's gap.
    if (levelDetection && outputLevelPlaying) {
      completionPending = true;
    } else {
      completeUtterance();
    }
    // The acknowledgement has been spoken through once the voice falls quiet
    // after speaking.
    if (ackPending && ackHeardSpeech && !outputLevelPlaying) clearAck();
    onFactsChanged();
  }

  /**
   * The utterance is complete: a short answer is proven now, by the complete
   * output being exactly the answer (or repetitions of it), or holding a
   * complete number of it; nothing read from a streaming prefix.
   */
  function completeUtterance(): void {
    if (inFlight === null) return;
    // A withdrawn item's output is over once an utterance after its append
    // completes: the slot is free.
    if (inFlight.withdrawn) {
      if (inFlight.transcript.length > 0) settleInFlight(false);
      return;
    }
    const { item } = inFlight.queued;
    if (item.ending !== null) {
      // Some of it was said, and it was not said whole. Anything else said
      // meanwhile (an acknowledgement) is not this item's utterance.
      const { transcript } = inFlight;
      if (
        !inFlight.endSaid &&
        (confirmedByContent(transcript, item) ||
          saysClosing(comparedWords(transcript), item.ending))
      ) {
        settleInFlight(false);
      }
      return;
    }
    if (confirmedAtCompletion(inFlight.transcript, item)) settleInFlight(true);
  }

  const settleInFlight = (delivered: boolean): void => {
    const current = inFlight;
    if (current === null) return;
    inFlight = null;
    if (current.timer !== null) deps.clearTimer(current.timer);
    if (current.withdrawn) return;
    const refusedFrom = current.handed.findIndex((part) => part.refused);
    if (delivered && refusedFrom === -1) {
      current.queued.item.onDelivered?.();
      return;
    }
    if (delivered) {
      // What was said before the first refused text is not said again.
      const text = current.handed
        .slice(refusedFrom)
        .map((part) => part.text)
        .join(" ");
      current.queued.item = {
        ...current.queued.item,
        text,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
      };
    }
    if (
      current.queued.item.retry &&
      current.queued.attempts < MAX_DELIVERY_ATTEMPTS
    ) {
      queue.unshift(current.queued);
    } else {
      current.queued.item.onGivenUp?.();
    }
  };

  const dispatch = (): void => {
    if (disposed || !ready || inFlight !== null || !isClear()) return;
    const next = takeNext();
    if (next === null) return;
    // The texts of one item go together: the voice reads those in order. Each
    // attempt cuts them half as long as the one before, in case the vendor
    // found them too long.
    const handed = chunkText(
      next.item.text,
      CHUNK_MAX_CHARS / 2 ** next.attempts,
    ).map((text) => ({
      appendId: deps.append(text, next.item.delegationId),
      text,
      refused: false,
    }));
    reading = {
      end: spokenLetters(next.item.text).slice(-READING_END_LETTERS),
      heard: "",
    };
    // Every append spends one of the item's attempts, whatever becomes of it.
    next.attempts += 1;
    next.appended = true;
    lastAppendedId = next.item.id;
    const holdMs = estimateSpeechMs(next.item.text);
    inFlight = {
      queued: next,
      handed,
      transcript: "",
      endSaid: false,
      soundMs: levelDetection ? 0 : null,
      soundingSince: null,
      withdrawn: false,
      timer: null,
    };
    armConfirmWindow(inFlight, Math.max(CONFIRM_WINDOW_MS, holdMs));
    holdFloor(holdMs);
  };

  const armConfirmWindow = (current: InFlight, ms: number): void => {
    current.timer = deps.setTimer(() => {
      if (inFlight !== current) return;
      current.timer = null;
      // A long reading still being said is judged by where it stops.
      if (
        current.queued.item.ending !== null &&
        !current.withdrawn &&
        outputPlaying()
      ) {
        armConfirmWindow(current, CONFIRM_WINDOW_MS);
        return;
      }
      settleInFlight(false);
      onFactsChanged();
    }, ms);
  };

  /** An item said to its end is delivered once the voice is quiet. */
  const noteEndSaid = (current: InFlight, ending: SpeechEnding): void => {
    if (current.endSaid || !isSaidWhole(current.transcript, ending)) return;
    current.endSaid = true;
    if (current.timer === null) return;
    deps.clearTimer(current.timer);
    current.timer = null;
  };

  /** Adds up an item's sound, without the hangover its end is reported after. */
  const noteSound = (current: InFlight, playing: boolean): void => {
    if (playing) {
      current.soundingSince = deps.now();
      return;
    }
    if (current.soundingSince === null || current.soundMs === null) return;
    current.soundMs += Math.max(
      0,
      deps.now() - current.soundingSince - SPEAKING_HANGOVER_MS,
    );
    current.soundingSince = null;
  };

  /**
   * The transcript holds an item whole, and it did not sound for long enough:
   * the rest may still come, and is otherwise taken as never said.
   */
  const awaitSound = (current: InFlight): void => {
    current.timer = deps.setTimer(() => {
      if (inFlight !== current) return;
      current.timer = null;
      if (!outputPlaying()) settleInFlight(false);
      onFactsChanged();
    }, SOUND_WAIT_MS);
  };

  /** Holds the floor for `ms`; its end is a fact change the next item waits on. */
  const holdFloor = (ms: number): void => {
    floorUntil = deps.now() + ms;
    if (floorTimer !== null) deps.clearTimer(floorTimer);
    floorTimer = deps.setTimer(() => {
      floorTimer = null;
      onFactsChanged();
    }, ms);
  };

  const onFactsChanged = (): void => {
    if (
      inFlight !== null &&
      inFlight.endSaid &&
      !inFlight.withdrawn &&
      !outputPlaying()
    ) {
      const { soundMs, queued, timer } = inFlight;
      if (soundMs === null || soundMs >= leastSoundMs(queued.item.text)) {
        settleInFlight(true);
      } else if (timer === null) {
        awaitSound(inFlight);
      }
    }
    notify();
    dispatch();
  };

  return {
    enqueue(item) {
      if (disposed) return;
      queue.push({ item, attempts: 0, appended: false });
      dispatch();
    },
    withdraw(itemId) {
      const index = queue.findIndex((entry) => entry.item.id === itemId);
      if (index !== -1) {
        const entry = queue.splice(index, 1)[0];
        return entry.appended ? "appended" : "unappended";
      }
      if (inFlight?.queued.item.id !== itemId) return "absent";
      inFlight.withdrawn = true;
      // Its utterance already came and went: nothing of it is left to drain.
      const drained =
        inFlight.transcript.length > 0 &&
        outputTimer === null &&
        !completionPending &&
        !outputLevelPlaying;
      if (drained) {
        settleInFlight(false);
        onFactsChanged();
      }
      return "appended";
    },
    relabel(itemId, delegationId) {
      const entry = queue.find((candidate) => candidate.item.id === itemId);
      if (entry === undefined) return;
      entry.item = { ...entry.item, delegationId };
    },
    noteInputTranscript() {
      inputActiveUntil = deps.now() + INPUT_ACTIVE_WINDOW_MS;
      if (inputTimer !== null) deps.clearTimer(inputTimer);
      inputTimer = deps.setTimer(() => {
        inputTimer = null;
        onFactsChanged();
      }, INPUT_ACTIVE_WINDOW_MS);
      notify();
    },
    noteOutputTranscript(text) {
      if (inFlight?.withdrawn === true) {
        // The withdrawn item's own words, or whatever plays over them:
        // proof of nothing.
        inFlight.transcript += text;
      } else if (inFlight !== null) {
        inFlight.transcript += text;
        const { ending } = inFlight.queued.item;
        // Ordinary content, once said, stays said; a short answer (a number,
        // a word of acknowledgement) is judged only once the utterance is
        // complete, since "42" may go on to ",000".
        if (ending !== null) {
          noteEndSaid(inFlight, ending);
        } else if (
          confirmedByContent(inFlight.transcript, inFlight.queued.item)
        ) {
          settleInFlight(true);
        }
      }
      if (ackPending) ackHeardSpeech = true;
      lastOutputTranscriptAt = deps.now();
      followReading(text);
      armOutputQuiet();
      notify();
    },
    noteAppendRefused(appendId) {
      const part = inFlight?.handed.find((sent) => sent.appendId === appendId);
      if (part === undefined) return;
      part.refused = true;
      // The rest of its item is being read; what was refused follows that.
      if (inFlight?.handed.some((sent) => !sent.refused)) return;
      reading = null;
      floorUntil = null;
      settleInFlight(false);
      onFactsChanged();
    },
    noteOutputLevel(playing) {
      if (outputLevelPlaying === playing) return;
      outputLevelPlaying = playing;
      if (inFlight !== null) noteSound(inFlight, playing);
      if (playing && ackPending) ackHeardSpeech = true;
      if (!playing && ackPending && ackHeardSpeech) clearAck();
      // The transcript fell quiet first; playback stopping completes the
      // utterance now.
      if (!playing && completionPending && outputTimer === null) {
        completionPending = false;
        completeUtterance();
      }
      onFactsChanged();
    },
    setLevelDetection(available) {
      if (levelDetection === available) return;
      levelDetection = available;
      if (!available) outputLevelPlaying = false;
      if (inFlight !== null) {
        inFlight.soundMs = available ? 0 : null;
        inFlight.soundingSince = null;
      }
      // The quiet deadline follows the rule in force: lost health moves it
      // to the longer hangover from the last delta (never a judgement now,
      // and no level event to wait for); regained health moves it back to
      // the shorter one, with playback quiet still required.
      if (outputTimer !== null || completionPending) armOutputQuiet();
    },
    setReady(next) {
      ready = next;
      if (ready) dispatch();
    },
    suspendInFlight() {
      const current = inFlight;
      if (current === null) return;
      // A withdrawn item keeps draining through the pause: silencing the
      // track cancels neither its response nor its transcript, so its words
      // may still arrive, and they must not land on the item appended next.
      // It is never retried.
      if (current.withdrawn) return;
      if (!current.queued.item.retry) {
        current.withdrawn = true;
        return;
      }
      inFlight = null;
      if (current.timer !== null) deps.clearTimer(current.timer);
      current.queued.attempts = Math.max(0, current.queued.attempts - 1);
      queue.unshift(current.queued);
      notify();
    },
    handoff() {
      const carried = retireFacts(true);
      ready = false;
      for (const entry of carried) {
        entry.item = { ...entry.item, delegationId: null };
      }
      notify();
    },
    noteDelegationCreated() {
      ackPending = true;
      ackHeardSpeech = false;
      if (ackTimer !== null) deps.clearTimer(ackTimer);
      ackTimer = deps.setTimer(() => {
        ackTimer = null;
        clearAck();
        onFactsChanged();
      }, ACK_TIMEOUT_MS);
      notify();
    },
    activity,
    isClear,
    pendingCount: () => queue.length + (inFlight === null ? 0 : 1),
    lastAppended: () => lastAppendedId,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset,
    dispose() {
      reset();
      disposed = true;
      listeners.clear();
    },
  };

  function reset(): void {
    retireFacts(false);
    queue.length = 0;
    lastAppendedId = null;
    ready = false;
    notify();
  }

  /**
   * Forgets every fact and timer of the engine that produced them. An item
   * whose append was in flight goes back to the front of its queue with its
   * attempts unchanged if retries remain; spent filler is retired instead.
   * `givesUp` tells an item with none left that it was given up on, which the
   * end of a session never does. Returns the queue's entries for the caller to
   * re-label.
   */
  function retireFacts(givesUp: boolean): QueuedItem[] {
    if (inFlight !== null) {
      if (inFlight.timer !== null) deps.clearTimer(inFlight.timer);
      // Its append was spent on the engine that is going; the item keeps
      // what is left of its retry budget, and is given up with none left.
      // Single-append filler has spent its budget. One withdrawn is simply gone.
      if (!inFlight.withdrawn) {
        if (
          inFlight.queued.item.retry &&
          inFlight.queued.attempts < MAX_DELIVERY_ATTEMPTS
        ) {
          queue.unshift(inFlight.queued);
        } else if (givesUp) {
          inFlight.queued.item.onGivenUp?.();
        }
      }
      inFlight = null;
    }
    for (const timer of [
      inputTimer,
      outputTimer,
      ackTimer,
      floorTimer,
      readingTimer,
    ]) {
      if (timer !== null) deps.clearTimer(timer);
    }
    inputTimer = null;
    outputTimer = null;
    ackTimer = null;
    floorTimer = null;
    readingTimer = null;
    floorUntil = null;
    reading = null;
    inputActiveUntil = null;
    outputTranscriptUntil = null;
    completionPending = false;
    lastOutputTranscriptAt = null;
    outputLevelPlaying = false;
    levelDetection = false;
    ackPending = false;
    ackHeardSpeech = false;
    return queue;
  }
}

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** The words of a text, lowercased, apostrophes and dashes kept inside them. */
function wordsOf(text: string): string[] {
  return Array.from(text.toLowerCase().matchAll(WORD_RE), (match) => match[0]);
}

/**
 * Words too common to prove anything was said: the voice uses them in what it
 * says of its own.
 */
const STOP_WORDS: ReadonlySet<string> = new Set([
  "about",
  "after",
  "again",
  "answer",
  "answered",
  "asked",
  "because",
  "before",
  "being",
  "between",
  "could",
  "doing",
  "every",
  "first",
  "found",
  "going",
  "great",
  "having",
  "here",
  "into",
  "just",
  "know",
  "later",
  "like",
  "looks",
  "maybe",
  "might",
  "more",
  "much",
  "need",
  "needs",
  "next",
  "okay",
  "only",
  "other",
  "over",
  "please",
  "really",
  "replied",
  "reply",
  "right",
  "said",
  "says",
  "should",
  "since",
  "some",
  "something",
  "still",
  "sure",
  "take",
  "than",
  "that",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "thing",
  "things",
  "think",
  "this",
  "those",
  "thread",
  "through",
  "time",
  "want",
  "wants",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "would",
  "your",
]);

/**
 * What the voice says to hold the floor or acknowledge without saying
 * anything: never proof that an item was spoken, and never a confirmation
 * word of one, however the item's own text begins (probe: "Mm-hmm" was
 * the whole output of an append that was never spoken).
 */
const BACKCHANNEL_WORDS: ReadonlySet<string> = new Set([
  "mm",
  "mmm",
  "mhm",
  "mm-hmm",
  "mmhmm",
  "mhmm",
  "uh-huh",
  "uhuh",
  "uh",
  "um",
  "hmm",
  "hm",
  "ah",
  "oh",
  "ok",
  "okay",
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "right",
  "alright",
  "got",
  "it",
  "one",
  "moment",
  "second",
  "checking",
  "noted",
  "understood",
  "absolutely",
  "certainly",
]);

/** How many content words an item keeps as its proof of delivery. */
const MAX_CONFIRM_WORDS = 40;

/** Whether a word can stand as proof: neither filler nor a backchannel. */
function isDiscriminative(word: string): boolean {
  return !STOP_WORDS.has(word) && !BACKCHANNEL_WORDS.has(word);
}

/** A word of letters alone, apostrophes and dashes inside it. */
const LETTER_WORD_RE = /^\p{L}[\p{L}'’-]*$/u;

/**
 * A content word: letters alone, neither filler nor a backchannel, and not
 * a number said in words. A token with a digit in it ("1000", "v1000",
 * "2026-10-31") is never one: the word splitter has dropped its sign,
 * separators and grouping, so as proof it would stand for a different
 * value; nor is a number word ("two", "forty-two"), which may go on to
 * "hundred" or "percent". Numbers are proven only as complete values, by
 * the numeral extraction on the raw text or their spoken forms, judged at
 * the utterance's completion.
 */
function isContentWord(word: string): boolean {
  return (
    LETTER_WORD_RE.test(word) && isDiscriminative(word) && !isNumberWord(word)
  );
}

/**
 * What proves an item was spoken, each entry a phrase the output transcript
 * must hold whole: the bot's name and the thread's title, and the item's own
 * content words of four letters or more, none of them filler or
 * acknowledgement vocabulary. An answer whose content has no such word (a short one: "42",
 * "-5", "3.5") is proven by its complete value instead: the numeral as
 * written, sign and decimal kept, and its spoken forms ("forty-two" or
 * "forty two", "minus five" or "negative five", "three point five"), never a
 * part of it; 0 to 99 and their decimals are spoken, a larger value only by
 * its digits (a "100" said as "one hundred" is not confirmed and is given up
 * on).
 */
export function confirmationWords(input: {
  readonly botTitle: string | null;
  readonly threadTitle: string | null;
  readonly text: string;
}): ReadonlyArray<string> {
  const words = new Set<string>();
  for (const source of [input.botTitle, input.threadTitle]) {
    if (source === null) continue;
    for (const word of wordsOf(source)) {
      if (word.length >= 3 && isContentWord(word)) words.add(word);
    }
  }
  const content = wordsOf(input.text);
  const before = words.size;
  for (const word of content) {
    if (words.size >= MAX_CONFIRM_WORDS) break;
    if (word.length >= 4 && isContentWord(word)) words.add(word);
  }
  if (words.size === before) {
    for (const phrase of shortAnswerPhrases(input.text, content)) {
      if (words.size >= MAX_CONFIRM_WORDS) break;
      words.add(phrase);
    }
  }
  return Array.from(words);
}

/**
 * What proves a short answer (one with no content word). A reply with a
 * number standing in it: each number as a complete value, as written and as
 * said, and its other short words that are not filler; never the reply's
 * words whole, which would lose the sign and the decimal ("-5" read as the
 * word "5"). Any other: the reply whole, as written but for case and the
 * punctuation around it, its own punctuation kept: a "Yes." or an "OK." is
 * all acknowledgement vocabulary, and a date "2026-10-31" or a version
 * "v1.2.3" is an opaque token that no number cut from it stands for; each
 * is proven only by an output that is exactly it (see `confirmedAtCompletion`).
 */
function shortAnswerPhrases(
  text: string,
  content: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const numerals = numeralsOf(text);
  const phrases: string[] = [];
  for (const numeral of numerals) {
    phrases.push(numeral, ...spokenNumeral(numeral));
  }
  for (const word of content) {
    if (word.length >= 4 && isContentWord(word)) phrases.push(word);
  }
  if (numerals.length === 0) {
    const whole = wholeReplyOf(text);
    if (whole.length > 0) phrases.push(whole);
  }
  return phrases;
}

/** The reply as written, lowercased, the punctuation around it gone and its own kept. */
function wholeReplyOf(text: string): string {
  return text.toLowerCase().replace(/^[\s"'“‘]+|[\s.!?,;:"'”’]+$/gu, "");
}

/** A number as written: an optional sign, digits, an optional decimal part. */
const NUMERAL_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u;
/**
 * A number standing on its own: bounded by whitespace or sentence
 * punctuation, never cut out of an opaque token (a date "2026-10-31", a
 * version "v1.2.3", a time "12:30", an id), so a letter, dot, comma, colon,
 * slash or dash joined to it on either side disqualifies it.
 */
const NUMERALS_IN_TEXT_RE =
  /(?<![\p{L}\p{N}.,:/\-$€£¥])-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\p{L}\p{N}])(?![.,:/-]\S)(?!\s*(?:[%‰°$€£¥]|(?:percent|hundred|thousand|million|billion|trillion|point)\b))/giu;

/** The same number written with or without grouping ("42,000" and "42000"). */
function sameNumeral(a: string, b: string): boolean {
  return a.replaceAll(",", "") === b.replaceAll(",", "");
}

/** Symbols glued to a number that make it a different value: said, a magnitude word. */
const MAGNITUDE_SYMBOL_RE = /[%‰°]/gu;

/** The output as said: a magnitude symbol is the word it stands for, so it bounds a number. */
function spokenOf(said: string): string {
  return said.replace(MAGNITUDE_SYMBOL_RE, " percent ");
}

/** A sign the transcriber wrote as a word before digits: "minus 5" is -5, never 5. */
const WORDED_SIGN_RE = /\b(?:minus|negative)\s+(?=\d)/gu;

/**
 * The numbers written in `text`, sign and decimal kept, as they stand: a
 * complete numeral, never the prefix of a grouped ("42,000"), decimal
 * ("42.000") or magnified ("42 thousand", "42%") one.
 */
function numeralsOf(text: string): ReadonlyArray<string> {
  return Array.from(text.matchAll(NUMERALS_IN_TEXT_RE), (match) => match[0]);
}

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];

/** The spellings of a whole number from 0 to 99: hyphenated and spaced. */
function spokenInteger(value: number): ReadonlyArray<string> {
  if (value < 20) return [ONES[value]];
  const tens = TENS[Math.floor(value / 10)];
  const one = value % 10;
  if (one === 0) return [tens];
  return [`${tens}-${ONES[one]}`, `${tens} ${ONES[one]}`];
}

/**
 * How a numeral is said, as complete phrases: the sign as "minus" or
 * "negative", a decimal part digit by digit after "point". Empty for a whole
 * part beyond 99, which has only its digits.
 */
function spokenNumeral(numeral: string): ReadonlyArray<string> {
  if (!NUMERAL_RE.test(numeral)) return [];
  const negative = numeral.startsWith("-");
  const digits = negative ? numeral.slice(1) : numeral;
  const dot = digits.indexOf(".");
  const whole = dot === -1 ? digits : digits.slice(0, dot);
  const fraction = dot === -1 ? "" : digits.slice(dot + 1);
  if (whole.length > 2) return [];
  const integers = spokenInteger(Number(whole));
  const decimals =
    fraction.length === 0
      ? [""]
      : [
          ` point ${Array.from(fraction, (digit) => ONES[Number(digit)]).join(" ")}`,
        ];
  const signs = negative ? ["minus ", "negative "] : [""];
  const phrases: string[] = [];
  for (const prefix of signs) {
    for (const integer of integers) {
      for (const decimal of decimals)
        phrases.push(`${prefix}${integer}${decimal}`);
    }
  }
  return phrases;
}

/**
 * Whether an output transcript is nothing but acknowledgement: every word a
 * backchannel or filler. Such output proves no item was spoken.
 */
function isBackchannelOnly(transcript: string): boolean {
  const words = wordsOf(transcript);
  return words.every(
    (word) => BACKCHANNEL_WORDS.has(word) || STOP_WORDS.has(word),
  );
}

/**
 * Whether the output so far proves the item by ordinary content: it says one
 * of the item's content phrases whole, and is more than acknowledgement.
 * Read on every delta: such content, once said, stays said. A number and a
 * phrase of acknowledgement vocabulary are not read here: a number may still
 * grow ("42" into "42,000"), and acknowledgement proves nothing by being
 * contained ("yes, give me a moment" is not the reply "Yes.").
 */
function confirmedByContent(transcript: string, item: SpeechItem): boolean {
  if (item.confirmWords.length === 0) return false;
  if (isBackchannelOnly(transcript)) return false;
  const said = transcript.toLowerCase();
  // Content words alone: a number, a whole reply or an opaque token is
  // judged at completion, where it is known to be complete.
  return item.confirmWords.some(
    (phrase) => isContentWord(phrase) && holdsPhrase(said, phrase),
  );
}

/**
 * Whether the complete output proves a short answer: it IS the expected
 * answer and nothing else, or only repetitions of it ("Yes. Yes."), which
 * proves it even where the same words alone would be acknowledgement ("One."
 * for the answer 1; the reply itself ends the item's text, so a seeded
 * acknowledgement word that is not the reply never confirms); or it holds a
 * complete number of the item, whole ("It is 42.", not "42,000" or "42%").
 * Read only once the utterance is complete: a prefix proves nothing.
 */
function confirmedAtCompletion(transcript: string, item: SpeechItem): boolean {
  const phrases = item.confirmWords;
  if (phrases.length === 0) return false;
  const said = transcript.toLowerCase();
  if (
    phrases.some(
      (phrase) => isWholeAnswer(item, phrase) && isOnly(said, phrase),
    )
  ) {
    return true;
  }
  if (isBackchannelOnly(transcript)) return false;
  return phrases.some(
    (phrase) => isNumberPhrase(phrase) && holdsPhrase(said, phrase),
  );
}

/**
 * A phrase an output must be exactly to prove the item: a complete number,
 * or the item's own reply whole ("Yes.", "2026-10-31", "v1.2.3"), which the
 * item's text ends with (a seeded word that is not the reply is never one).
 */
function isWholeAnswer(item: SpeechItem, phrase: string): boolean {
  if (isNumberPhrase(phrase)) return true;
  const text = wholeReplyOf(item.text);
  const reply = wholeReplyOf(phrase);
  if (reply.length === 0 || reply.length > text.length) return false;
  if (!text.endsWith(reply)) return false;
  // The reply begins at a word's start in the text, not inside one.
  const before = text.charAt(text.length - reply.length - 1);
  return before === "" || /[\s"'“‘(]/u.test(before);
}

/** Whether the output has said each of the item's own parts in turn, and then its closing. */
function isSaidWhole(transcript: string, ending: SpeechEnding): boolean {
  const spoken = comparedWords(transcript);
  let at = 0;
  for (const part of ending.own) {
    const end = endOfPart(spoken, wordsDue(part), at);
    if (end === null) return false;
    at = end;
  }
  return saysClosing(spoken.slice(at), ending);
}

function saysClosing(
  spoken: ReadonlyArray<string>,
  ending: SpeechEnding,
): boolean {
  return holdsWords(spoken, comparedWords(ending.words), false);
}

/**
 * One in this many of a part's words may be missing from the output: a name
 * can come out spelled another way. A part with fewer words is held to all of
 * them, which a decision and most choices are.
 */
const PART_WORDS_PER_MISS = 5;

/**
 * Where `part` has been said, reading `spoken` on from `start`: after the word
 * that brings enough of its words in their order. `null` when it has not been.
 */
function endOfPart(
  spoken: ReadonlyArray<string>,
  part: ReadonlyArray<string>,
  start: number,
): number | null {
  if (part.length === 0) return null;
  const due = part.length - Math.floor(part.length / PART_WORDS_PER_MISS);
  // At each index, the most of the part's words up to there that were said in
  // order.
  let inOrder: ReadonlyArray<number> = [0, ...part.map(() => 0)];
  for (let at = start; at < spoken.length; at += 1) {
    const next = [0];
    for (const [index, word] of part.entries()) {
      next.push(
        spoken[at] === word
          ? inOrder[index] + 1
          : Math.max(inOrder[index + 1], next[index]),
      );
    }
    inOrder = next;
    if (inOrder[part.length] >= due) return at + 1;
  }
  return null;
}

/** What the voice may say for a sign, and the transcript may write as one. */
const SIGN_NAMES: ReadonlySet<string> = new Set([
  "ampersand",
  "asterisk",
  "at",
  "backslash",
  "colon",
  "comma",
  "dash",
  "dot",
  "equals",
  "hash",
  "hyphen",
  "minus",
  "percent",
  "period",
  "pipe",
  "plus",
  "point",
  "semicolon",
  "slash",
  "star",
  "tilde",
  "underscore",
]);

/**
 * The words of a part that the output must hold: not the names of signs, which
 * the transcript writes as signs, spells out or leaves out as it likes. A part
 * that is nothing else, such as a choice called "Plus", is held to them.
 */
function wordsDue(part: string): ReadonlyArray<string> {
  const words = comparedWords(part);
  const due = words.filter((word) => !SIGN_NAMES.has(word));
  return due.length > 0 ? due : words;
}

const GROUPING_COMMA_RE = /(?<=\d),(?=\d{3})/gu;

/**
 * A text's words as two texts are compared by them, without its signs: a whole
 * number in words, since either may write it in digits, and a word with a
 * hyphen or a digit in it in its parts.
 */
function comparedWords(text: string): ReadonlyArray<string> {
  const plain = text.replaceAll(GROUPING_COMMA_RE, "").replaceAll("’", "'");
  return wordsOf(withLettersApart(plain))
    .flatMap((word) => word.match(/\d+|[^\d-]+/gu) ?? [])
    .flatMap((word) =>
      /^\d{1,6}$/u.test(word)
        ? integerWords(Number(word))
        : [canonicalWord(word)],
    );
}

/** A whole number below a million, a word to an entry. */
function integerWords(value: number): ReadonlyArray<string> {
  for (const [size, name] of [
    [1_000, "thousand"],
    [100, "hundred"],
  ] as const) {
    if (value < size) continue;
    const rest = value % size;
    return [
      ...integerWords(Math.floor(value / size)),
      name,
      ...(rest === 0 ? [] : integerWords(rest)),
    ];
  }
  return spokenInteger(value).flatMap((spelling) =>
    spelling.includes("-") ? [] : spelling.split(" "),
  );
}

/** Spellings the transcriber chooses between for one word. */
const WORD_ALIASES: ReadonlyMap<string, string> = new Map([
  ["ok", "okay"],
  ["src", "source"],
  ["v", "version"],
]);

function canonicalWord(word: string): string {
  return WORD_ALIASES.get(word) ?? word;
}

const NUMBER_WORDS: ReadonlySet<string> = new Set([
  ...ONES,
  ...TENS.filter((word) => word.length > 0),
  "minus",
  "negative",
  "point",
]);

/** A number said in words, hyphenated or not ("two", "forty-two"). */
function isNumberWord(word: string): boolean {
  const parts = word.split("-");
  return parts.length > 0 && parts.every((part) => NUMBER_WORDS.has(part));
}

/** A complete number, as written or as said, and nothing else. */
function isNumberPhrase(phrase: string): boolean {
  const expected = phrase.toLowerCase();
  if (NUMERAL_RE.test(expected)) return true;
  const words = wordsOf(expected).flatMap((word) => word.split("-"));
  return words.length > 0 && words.every((word) => NUMBER_WORDS.has(word));
}

/**
 * The lowercased output is the phrase and nothing else, or repetitions of
 * it with sentence punctuation between ("Yes. Yes."), each said whole. A
 * phrase with a digit in it is compared as written (a version's dots, a
 * date's dashes), one of words by its words.
 */
function isOnly(said: string, phrase: string): boolean {
  const expected = wholeReplyOf(phrase);
  const parts = spokenOf(said)
    .split(REPEAT_SPLIT_RE)
    .map((part) => wholeReplyOf(part))
    .filter((part) => part.length > 0);
  if (parts.length === 0) return false;
  if (NUMERAL_RE.test(expected)) {
    return parts.every((part) => sameNumeral(part, expected));
  }
  if (/\p{N}/u.test(expected)) {
    return parts.every((part) => part === expected);
  }
  const words = wordsOf(expected).map(canonicalWord).join(" ");
  return parts.every(
    (part) => wordsOf(part).map(canonicalWord).join(" ") === words,
  );
}

/**
 * Punctuation between repetitions: sentence punctuation followed by
 * whitespace or the end, or a comma followed by whitespace ("Yes, yes."),
 * so a reply's own dot, dash, colon or grouping comma ("v1.2.3",
 * "2026-10-31", "12:30", "1,000") never splits it.
 */
const REPEAT_SPLIT_RE = /[.!?;:]+(?=\s|$)|,(?=\s)/u;

/**
 * The lowercased output holds the phrase whole: a numeral as written, words
 * adjacent within one sentence. A spoken number is whole only with no number
 * word beside it in its sentence: not "forty two" inside "forty two
 * thousand", nor "five" inside "minus five" or "three point five".
 */
function holdsPhrase(said: string, phrase: string): boolean {
  const expected = phrase.toLowerCase();
  if (NUMERAL_RE.test(expected)) {
    return numeralsOf(said.replace(WORDED_SIGN_RE, "-")).some((numeral) =>
      sameNumeral(numeral, expected),
    );
  }
  const needle = wordsOf(expected);
  if (needle.length === 0) return false;
  const bounded = isNumberPhrase(expected);
  return spokenOf(said)
    .split(SENTENCE_END_RE)
    .some((sentence) => holdsWords(wordsOf(sentence), needle, bounded));
}

const SENTENCE_END_RE = /[.!?;:]+/u;

/** `needle` stands in `spoken` as adjacent words; `bounded`: with no number word beside it. */
function holdsWords(
  spoken: ReadonlyArray<string>,
  needle: ReadonlyArray<string>,
  bounded: boolean,
): boolean {
  outer: for (let start = 0; start + needle.length <= spoken.length; start++) {
    for (let offset = 0; offset < needle.length; offset++) {
      if (spoken[start + offset] !== needle[offset]) continue outer;
    }
    if (!bounded) return true;
    const before = spoken[start - 1];
    const after = spoken[start + needle.length];
    if (!continuesNumber(before) && !continuesNumber(after)) return true;
  }
  return false;
}

/** Words that make a number beside them part of a different, larger one. */
const NUMBER_CONTEXT_WORDS: ReadonlySet<string> = new Set([
  "hundred",
  "thousand",
  "million",
  "billion",
  "trillion",
  "percent",
  "and",
]);

/** Whether `word` (or any word, `undefined` for none) continues a number it stands beside. */
function continuesNumber(word: string | undefined): boolean {
  if (word === undefined) return false;
  if (NUMBER_CONTEXT_WORDS.has(word)) return true;
  return word.split("-").every((part) => NUMBER_WORDS.has(part));
}

/** How much of an append's limit `text` takes, in characters of English. */
function weightOf(text: string): number {
  let weight = 0;
  for (const char of text) {
    weight += char.charCodeAt(0) < 0x80 ? 1 : DENSE_CHAR_WEIGHT;
  }
  return weight;
}

/**
 * Where a sentence ends: a full-width mark needs no space after it, as the
 * scripts that use it put none.
 */
const SENTENCE_BREAK_RE = /(?<=[.!?])\s+|(?<=[。！？])\s*/u;

/**
 * Splits a long item at sentence ends into chunks that weigh at most
 * `maxWeight` ({@link weightOf}), each appended on its own; a single sentence
 * longer than that is split at a word boundary, and a word longer than that
 * wherever the limit falls.
 */
export function chunkText(
  text: string,
  maxWeight: number,
): ReadonlyArray<string> {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  if (weightOf(trimmed) <= maxWeight) return [trimmed];
  return joinWithin(
    trimmed.split(SENTENCE_BREAK_RE).flatMap((sentence) =>
      weightOf(sentence) <= maxWeight
        ? [sentence]
        : joinWithin(
            sentence.split(/\s+/).flatMap((word) => cutWithin(word, maxWeight)),
            maxWeight,
          ),
    ),
    maxWeight,
  );
}

/** Joins neighbouring pieces, a space between them, while they weigh at most `maxWeight`. */
function joinWithin(
  pieces: ReadonlyArray<string>,
  maxWeight: number,
): ReadonlyArray<string> {
  const joined: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const longer = current.length === 0 ? piece : `${current} ${piece}`;
    if (weightOf(longer) <= maxWeight) {
      current = longer;
      continue;
    }
    if (current.length > 0) joined.push(current);
    current = piece;
  }
  if (current.length > 0) joined.push(current);
  return joined;
}

/** Cuts a word into parts that weigh at most `maxWeight`, never inside a character. */
function cutWithin(word: string, maxWeight: number): ReadonlyArray<string> {
  const parts: string[] = [];
  let current = "";
  let weight = 0;
  for (const char of word) {
    if (current.length > 0 && weight + weightOf(char) > maxWeight) {
      parts.push(current);
      current = "";
      weight = 0;
    }
    current += char;
    weight += weightOf(char);
  }
  if (current.length > 0) parts.push(current);
  return parts;
}
