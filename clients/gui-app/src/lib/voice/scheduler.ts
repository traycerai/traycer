import { SPEAKING_HANGOVER_MS } from "./audio-level";
import { aroundWhole, type MayPrecede } from "./said-whole";
import { ONES, spokenInteger, TENS } from "./spoken-numbers";
import {
  canonicalWord,
  createTextReading,
  type TextReading,
} from "./text-reading";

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
 * The voice is handed one text at a time, and an item too long for one append
 * goes as several, in order. A text is handed over only when all three facts
 * are clear (probe: an append while the person speaks is backchannelled and
 * never spoken) and the voice is done with the text before it (probe: one
 * handed over during a reading cuts it short at the next clause). So a text the
 * vendor refuses has nothing after it to be read first, and one that a lost
 * connection cut off is known, with all that follows it.
 *
 * The voice is done with a text once it has read it through
 * ({@link TextReading}), or has fallen quiet for longer than a reading pauses
 * after speaking for it. Such a text is never handed over again: what the
 * person has heard is not said twice, however little of it can be matched
 * ("1,000" read as "one thousand"). A text goes again, up to
 * {@link MAX_DELIVERY_ATTEMPTS}, only when the vendor refused it, when the
 * connection was lost during it, or when none of it sounded: nothing came of
 * it, or nothing but the voice's own lines (probe: "Okay." or "Mm-hmm" was the
 * whole output of an append that was never read). Filler opts out of retries:
 * its budget is one append. The person speaking over a text ends it, and with
 * it the rest of its item, for good.
 *
 * An item that must be heard whole ({@link SpeechItem.closing}) is held to more:
 * short of that, it goes again from its start.
 *
 * That an item was said is confirmed by CONTENT: the output transcript since
 * the append must contain a word of its own (the bot's name, the thread's
 * title, a key noun).
 *
 * Priorities, highest first: an `ask` (the voice has a question for the
 * person), the `focused` reply they are waiting on, a reply `elsewhere`, the
 * `briefing`.
 */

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
  /**
   * Set where hearing a part of the item is not hearing it: the words its text
   * closes with. It then counts as said only once the voice has said the text
   * whole, across the texts it goes as ({@link aroundWhole}), and has sounded
   * for as long as that takes, which only a trusted detector can tell. One the
   * voice is done with short of that goes again from its start, up to
   * {@link MAX_DELIVERY_ATTEMPTS}, whoever spoke over it.
   */
  readonly closing: string | null;
  /**
   * Runs once, when the voice is done with the item, having said it: with when
   * its sound was over, `null` where no sound of it was seen.
   */
  readonly onDelivered: ((soundEndedAt: number | null) => void) | null;
  /**
   * Runs once if the item is over without a confirmed delivery: the voice spoke
   * for its last text in words that did not prove it (`heard`), or never did in
   * all its attempts. Never after `onDelivered`, and not when the session ends.
   */
  readonly onGivenUp: ((heard: boolean) => void) | null;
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
  /** Whether the person hears the voice. Its track plays on, and is watched, all the same. */
  readonly setAudible: (audible: boolean) => void;
  /** The lines the voice acknowledges with on this session. */
  readonly acknowledgements: () => ReadonlyArray<string>;
  readonly now: () => number;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface SpeechScheduler {
  enqueue(item: SpeechItem): void;
  /** Says an item before all that wait, whatever their priority. */
  enqueueFirst(item: SpeechItem): void;
  /**
   * Takes an item back whatever its stage: a queued one is dropped; one in
   * flight runs neither of its callbacks and is never retried, but keeps the
   * slot while its own output drains (until the voice is done with it, or it
   * was not said in its time), so the words it was already given can never be
   * read as another item's delivery. Returns whether it was ever appended,
   * including while queued for retry; absent means the item is no longer held
   * by this scheduler.
   */
  withdraw(itemId: string): "unappended" | "appended" | "absent";
  /**
   * Withdraws an item and lets the person hear no more of it: nothing can stop
   * the voice saying what it was given, so it is silent for as long as the item
   * keeps the slot, and never longer than its text could take from now, by a
   * wide margin. Nothing is appended meanwhile, so the silence covers no other
   * item.
   */
  cutShort(itemId: string): void;
  /**
   * Re-labels a queued item's delegation before it is appended (its request
   * was placed after it was scheduled). A no-op once the item is in flight
   * or gone.
   */
  relabel(itemId: string, delegationId: string | null): void;
  noteInputTranscript(): void;
  noteOutputTranscript(text: string): void;
  /**
   * The vendor refused an append: nothing of it is said. Its text goes again in
   * its place, in halves if it was long, while it has attempts left. A no-op for
   * an append the voice is done with.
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
   * The vendor session is being replaced under the same person: every fact
   * the old engine produced is retired (its playback, its acknowledgement and
   * the detector it was heard through), while the items themselves stay queued,
   * now under no delegation (the old session's ids mean nothing to the new
   * one). A text not read through yet goes again, whole, before what follows
   * it, unless the person had cut it short; the first time, that costs it no
   * attempt. Appends wait for `setReady(true)`.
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
 * The time the voice is given to say a text: a lead to begin, then a budget by
 * the text's weight ({@link weightOf}), since a script without spaces has no
 * words to count. The probe took 52 ms a character over a long reply.
 */
const SPEECH_LEAD_MS = 1_000;
const SPEECH_MS_PER_CHAR = 60;

export function estimateSpeechMs(text: string): number {
  return SPEECH_LEAD_MS + weightOf(text) * SPEECH_MS_PER_CHAR;
}
/**
 * The least sound a letter of a text takes when all of it is said. In the probe
 * a line of 30 letters or more took 52 ms a letter at the fastest.
 */
const LEAST_SOUND_MS_PER_LETTER = 45;
/**
 * The sound a letter takes of what must be heard whole: 95 in 100 of the
 * probe's whole readings took it. One that lost its closing question took 23 to
 * 37, though the transcript could still hold it.
 */
const WHOLE_SOUND_MS_PER_LETTER = 53;
/**
 * The sound a letter takes of what else the voice says, which is no sound of
 * the text: 95 in 100 of the probe's readings without a sign in them took less.
 */
const OTHER_SOUND_MS_PER_LETTER = 84;

function lettersIn(text: string): number {
  return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
}

/** The sound without which `text` cannot have been said to its end. */
export function leastSoundMs(text: string): number {
  return lettersIn(text) * LEAST_SOUND_MS_PER_LETTER;
}
/**
 * The model's automatic acknowledgement starts about half a second after a
 * delegation and is a few words long. One that never comes (a request the
 * model answered itself) must not hold the queue forever.
 */
export const ACK_TIMEOUT_MS = 4_000;
/** The least time an append's words are awaited in the output transcript. */
export const CONFIRM_WINDOW_MS = 8_000;
export const MAX_DELIVERY_ATTEMPTS = 3;
/**
 * How long the voice may pause inside a reading, silent and with nothing new in
 * its transcript. The probe's longest such pause was 2.0 s.
 */
export const READING_PAUSE_MS = 3_000;
/**
 * The most one append carries, in characters of English. The vendor takes 500
 * tokens: the probe had 2,300 such characters accepted and 2,800 refused.
 */
export const CHUNK_MAX_CHARS = 2_000;
/** A refused text this short was not refused for its length: it goes again as it is. */
const SHORTEST_CUT_CHARS = 250;
/**
 * What a character beyond basic Latin counts for: the probe had 600 of
 * Japanese accepted and 900 refused, so 500 make a full text.
 */
const DENSE_CHAR_WEIGHT = 4;

/** One text of an item: what one append carries. */
interface SpokenText {
  readonly text: string;
  /** The words of this text that prove it was said. */
  readonly confirmWords: ReadonlyArray<string>;
  /** Its appends so far, each spent whatever became of it. */
  attempts: number;
  /** Some of it sounded before a lost connection cut it off. */
  heard: boolean;
  /** A lost connection gave it an attempt back, as it does once. */
  refunded: boolean;
}

interface QueuedItem {
  /** Re-labelled at a handoff: the delegation id belongs to one session. */
  item: SpeechItem;
  /** What is left to say of it, the next text first; never empty. */
  texts: ReadonlyArray<SpokenText>;
  /** The texts of it the voice is done with, since the item last began. */
  done: ReadonlyArray<SpokenText>;
  /**
   * What the voice said from when the item last began to the text in flight, on
   * top of what it had said by then and not sounded yet.
   */
  transcript: string;
  /** What may stand in front of the item, since it last began. */
  mayPrecede: MayPrecede;
  /** It goes before any other item: put first, or the voice is done with a text of it. */
  first: boolean;
  /** An append of it happened. */
  appended: boolean;
}

/** The first text of an item, from its append until the voice is done with it. */
interface InFlight {
  readonly queued: QueuedItem;
  readonly text: SpokenText;
  readonly appendId: string | null;
  readonly reading: TextReading;
  transcript: string;
  /** Until when the voice is waited on to say any of it. */
  readonly awaitedUntil: number;
  /** When the last of the voice's words since the append came. */
  wordsAt: number | null;
  /** When the voice's sound last began or ended since the append. */
  soundAt: number | null;
  /** How long the voice has sounded; `null` while no trusted detector can tell. */
  soundMs: number | null;
  /** The person spoke once the voice was heard: nothing after this text is said. */
  interrupted: boolean;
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
  /** When the last output transcript delta arrived; the quiet deadline is measured from it. */
  let lastOutputTranscriptAt: number | null = null;
  let ackPending = false;
  let ackHeardSpeech = false;
  let ackTimer: unknown = null;
  /** What the voice has said since its sound last ended, by a trusted detector. */
  let unsounded = "";
  /** The last text the voice was done with. */
  let textBefore = "";
  let inFlight: InFlight | null = null;
  let lastAppendedId: string | null = null;
  let disposed = false;
  let ready = false;
  let levelDetection = false;
  /** Runs when the text in flight is next to be judged, should nothing else happen. */
  let inFlightTimer: unknown = null;
  /** Bounds the silence an item was cut short with; `null` while the voice is heard. */
  let silenceTimer: unknown = null;

  const outputHangoverMs = (): number =>
    levelDetection ? OUTPUT_HANGOVER_MS : OUTPUT_HANGOVER_WITHOUT_LEVEL_MS;

  const outputPlaying = (): boolean =>
    outputLevelPlaying ||
    (outputTranscriptUntil !== null && outputTranscriptUntil > deps.now());

  const activity = (): SpeechActivity => ({
    inputActiveUntil:
      inputActiveUntil !== null && inputActiveUntil > deps.now()
        ? inputActiveUntil
        : null,
    outputPlaying: outputPlaying(),
    ackPending,
  });

  const nobodySpeaks = (): boolean => {
    const current = activity();
    return (
      current.inputActiveUntil === null &&
      !current.outputPlaying &&
      !current.ackPending
    );
  };

  const isClear = (): boolean => inFlight === null && nobodySpeaks();

  /** Whether the voice's latest words can still sound. */
  const isAwaitingSound = (): boolean =>
    lastOutputTranscriptAt !== null &&
    deps.now() - lastOutputTranscriptAt < READING_PAUSE_MS;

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
    const first = queue.findIndex((entry) => entry.first);
    if (first !== -1) return queue.splice(first, 1)[0];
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
    const deadline = lastOutputTranscriptAt + outputHangoverMs();
    outputTranscriptUntil = deadline;
    if (outputTimer !== null) deps.clearTimer(outputTimer);
    outputTimer = deps.setTimer(
      onOutputQuiet,
      Math.max(0, deadline - deps.now()),
    );
  }

  /** The transcript has been quiet for the hangover in force. */
  function onOutputQuiet(): void {
    outputTimer = null;
    // The acknowledgement has been spoken through once the voice falls quiet
    // after speaking.
    if (ackPending && ackHeardSpeech && !outputLevelPlaying) clearAck();
    onFactsChanged();
  }

  /** Judges the text in flight in `ms`, or sooner on a changed fact. */
  const armInFlight = (ms: number): void => {
    if (inFlightTimer !== null) deps.clearTimer(inFlightTimer);
    inFlightTimer = deps.setTimer(() => {
      inFlightTimer = null;
      onFactsChanged();
    }, ms);
  };

  const endSilence = (): void => {
    if (silenceTimer === null) return;
    deps.clearTimer(silenceTimer);
    silenceTimer = null;
    deps.setAudible(true);
  };

  const takeInFlight = (): InFlight | null => {
    const taken = inFlight;
    inFlight = null;
    endSilence();
    if (inFlightTimer !== null) deps.clearTimer(inFlightTimer);
    inFlightTimer = null;
    return taken;
  };

  /**
   * The voice is done with a text it said enough of. What follows it in its
   * item is next, unless the person spoke over it, which ends the item where it
   * need not be heard whole.
   */
  const finishText = (current: InFlight): void => {
    const { queued, interrupted, transcript, soundAt } = current;
    const countsWhole = queued.item.closing !== null;
    const rest = queued.texts.slice(1);
    if (rest.length > 0 && (countsWhole || !interrupted)) {
      queued.done = [...queued.done, queued.texts[0]];
      queued.transcript += ` ${transcript}`;
      queued.texts = rest;
      queued.first = true;
      queue.unshift(queued);
    } else if (countsWhole || isSaid(current)) {
      queued.item.onDelivered?.(
        soundAt === null ? null : soundAt - SPEAKING_HANGOVER_MS,
      );
    } else {
      queued.item.onGivenUp?.(true);
    }
  };

  /**
   * A text not enough of which was said, or one a lost connection cut off. All
   * before it goes again with it where the item only counts whole.
   */
  const goAgainOrGiveUp = (current: InFlight): void => {
    const { queued, text } = current;
    if (queued.item.closing !== null) startOver(queued);
    if (canGoAgain(current)) queue.unshift(queued);
    else queued.item.onGivenUp?.(text.heard);
  };

  /** Whether the voice is done with the text in flight; if not yet, when to ask again. */
  const isDoneWith = (current: InFlight): boolean => {
    if (isReadThrough(current)) return true;
    const heardAt = lastHeardAt(current);
    const sounded = current.withdrawn ? heardAt !== null : hasSounded(current);
    const pausedUntil = heardAt === null ? 0 : heardAt + READING_PAUSE_MS;
    const waitMs =
      Math.max(pausedUntil, sounded ? 0 : current.awaitedUntil) - deps.now();
    if (waitMs > 0) {
      armInFlight(waitMs);
      return false;
    }
    // One that never sounded is kept until something can be handed over again:
    // words that come late still count for it.
    return sounded || nobodySpeaks();
  };

  /**
   * Settles the text in flight once the voice is quiet and done with it: read
   * through, stopped for longer than a reading pauses, or not said in its time.
   */
  const settleInFlight = (): void => {
    const current = inFlight;
    if (current === null || outputPlaying() || !isDoneWith(current)) return;
    takeInFlight();
    textBefore = current.text.text;
    if (current.withdrawn) return;
    if (isSaidEnough(current)) finishText(current);
    else goAgainOrGiveUp(current);
  };

  const dispatch = (): void => {
    if (disposed || !ready || !isClear()) return;
    const next = takeNext();
    if (next === null) return;
    const text = next.texts[0];
    text.attempts += 1;
    next.appended = true;
    lastAppendedId = next.item.id;
    if (next.done.length === 0) {
      next.transcript = isAwaitingSound() ? unsounded : "";
      next.mayPrecede = { lines: deps.acknowledgements(), text: textBefore };
    }
    const awaitedMs = Math.max(CONFIRM_WINDOW_MS, estimateSpeechMs(text.text));
    inFlight = {
      queued: next,
      text,
      appendId: deps.append(text.text, next.item.delegationId),
      reading: createTextReading(text.text),
      transcript: "",
      awaitedUntil: deps.now() + awaitedMs,
      wordsAt: null,
      soundAt: null,
      soundMs: levelDetection ? 0 : null,
      interrupted: false,
      withdrawn: false,
    };
    armInFlight(awaitedMs);
  };

  const withdraw = (itemId: string): "unappended" | "appended" | "absent" => {
    const index = queue.findIndex((entry) => entry.item.id === itemId);
    if (index !== -1) {
      const entry = queue.splice(index, 1)[0];
      return entry.appended ? "appended" : "unappended";
    }
    if (inFlight?.queued.item.id !== itemId) return "absent";
    inFlight.withdrawn = true;
    // Its utterance may be over already: nothing of it is left to drain.
    onFactsChanged();
    return "appended";
  };

  const onFactsChanged = (): void => {
    settleInFlight();
    notify();
    dispatch();
  };

  return {
    enqueue(item) {
      if (disposed) return;
      queue.push(queuedItem(item, false));
      dispatch();
    },
    enqueueFirst(item) {
      if (disposed) return;
      queue.unshift(queuedItem(item, true));
      dispatch();
    },
    withdraw,
    cutShort(itemId) {
      withdraw(itemId);
      if (inFlight?.queued.item.id !== itemId) return;
      deps.setAudible(false);
      if (silenceTimer !== null) deps.clearTimer(silenceTimer);
      silenceTimer = deps.setTimer(
        endSilence,
        CONFIRM_WINDOW_MS + estimateSpeechMs(inFlight.text.text),
      );
    },
    relabel(itemId, delegationId) {
      const entry = queue.find((candidate) => candidate.item.id === itemId);
      if (entry === undefined) return;
      entry.item = { ...entry.item, delegationId };
    },
    noteInputTranscript() {
      if (inFlight !== null && lastHeardAt(inFlight) !== null) {
        inFlight.interrupted = true;
      }
      inputActiveUntil = deps.now() + INPUT_ACTIVE_WINDOW_MS;
      if (inputTimer !== null) deps.clearTimer(inputTimer);
      inputTimer = deps.setTimer(() => {
        inputTimer = null;
        onFactsChanged();
      }, INPUT_ACTIVE_WINDOW_MS);
      notify();
    },
    noteOutputTranscript(text) {
      if (levelDetection) unsounded += text;
      if (inFlight !== null) {
        inFlight.transcript += text;
        inFlight.reading.hear(text);
        inFlight.wordsAt = deps.now();
      } else {
        // Said between two texts of an item, so inside it.
        const begun = queue.find(({ done }) => done.length > 0);
        if (begun !== undefined) begun.transcript += text;
      }
      if (ackPending) ackHeardSpeech = true;
      lastOutputTranscriptAt = deps.now();
      armOutputQuiet();
      notify();
    },
    noteAppendRefused(appendId) {
      if (inFlight?.appendId !== appendId) return;
      const refused = inFlight;
      const { queued, text } = refused;
      takeInFlight();
      queued.transcript += ` ${refused.transcript}`;
      if (canGoAgain(refused)) {
        queued.texts = [...shorterTexts(text), ...queued.texts.slice(1)];
        queue.unshift(queued);
      } else if (!refused.withdrawn) {
        queued.item.onGivenUp?.(text.heard);
      }
      onFactsChanged();
    },
    noteOutputLevel(playing) {
      if (outputLevelPlaying === playing) return;
      outputLevelPlaying = playing;
      if (!playing) unsounded = "";
      if (inFlight !== null) {
        const { soundAt, soundMs } = inFlight;
        if (!playing && soundAt !== null && soundMs !== null) {
          const lasted = deps.now() - soundAt - SPEAKING_HANGOVER_MS;
          inFlight.soundMs = soundMs + Math.max(0, lasted);
        }
        inFlight.soundAt = deps.now();
      }
      if (playing && ackPending) ackHeardSpeech = true;
      if (!playing && ackPending && ackHeardSpeech) clearAck();
      onFactsChanged();
    },
    setLevelDetection(available) {
      if (levelDetection === available) return;
      levelDetection = available;
      unsounded = "";
      if (inFlight !== null) inFlight.soundMs = available ? 0 : null;
      // The quiet deadline follows the rule in force: lost health moves it to
      // the longer hangover from the last delta, regained health back to the
      // shorter one, with playback quiet still required.
      armOutputQuiet();
      if (available) return;
      outputLevelPlaying = false;
      onFactsChanged();
    },
    setReady(next) {
      ready = next;
      if (ready) dispatch();
    },
    handoff() {
      ready = false;
      const current = takeInFlight();
      if (current !== null && !current.withdrawn) {
        const { queued, text, interrupted } = current;
        if (isSaidEnough(current) && (interrupted || isReadThrough(current))) {
          finishText(current);
        } else {
          text.heard ||= hasSounded(current);
          for (const lost of [...queued.done, text]) {
            if (lost.refunded) continue;
            lost.refunded = true;
            lost.attempts -= 1;
          }
          goAgainOrGiveUp(current);
        }
      }
      retireFacts();
      for (const entry of queue) {
        entry.item = { ...entry.item, delegationId: null };
        if (entry.item.closing !== null) startOver(entry);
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
    takeInFlight();
    retireFacts();
    queue.length = 0;
    lastAppendedId = null;
    ready = false;
    notify();
  }

  /** Forgets every fact and timer of the engine that produced them. */
  function retireFacts(): void {
    for (const timer of [inputTimer, outputTimer, ackTimer]) {
      if (timer !== null) deps.clearTimer(timer);
    }
    inputTimer = null;
    outputTimer = null;
    ackTimer = null;
    inputActiveUntil = null;
    outputTranscriptUntil = null;
    lastOutputTranscriptAt = null;
    outputLevelPlaying = false;
    levelDetection = false;
    ackPending = false;
    ackHeardSpeech = false;
    unsounded = "";
    textBefore = "";
  }
}

function queuedItem(item: SpeechItem, first: boolean): QueuedItem {
  const texts = chunkText(item.text, CHUNK_MAX_CHARS);
  return {
    item,
    texts: texts.map((text) =>
      spokenText(
        text,
        texts.length === 1 ? item.confirmWords : wordsProving(text),
      ),
    ),
    done: [],
    transcript: "",
    mayPrecede: { lines: [], text: "" },
    first,
    appended: false,
  };
}

function spokenText(
  text: string,
  confirmWords: ReadonlyArray<string>,
): SpokenText {
  return { text, confirmWords, attempts: 0, heard: false, refunded: false };
}

/** What proves that one text of several was said. */
function wordsProving(text: string): ReadonlyArray<string> {
  return confirmationWords({ botTitle: null, threadTitle: null, text });
}

function canGoAgain({ queued, withdrawn }: InFlight): boolean {
  return (
    !withdrawn &&
    queued.item.retry &&
    queued.texts[0].attempts < MAX_DELIVERY_ATTEMPTS
  );
}

/** The item is to be said again from its first text: nothing said of it counts. */
function startOver(queued: QueuedItem): void {
  queued.texts = [...queued.done, ...queued.texts];
  queued.done = [];
}

/** A refused text as it goes again: halved, in case the vendor found it too long. */
function shorterTexts(refused: SpokenText): ReadonlyArray<SpokenText> {
  const texts = chunkText(
    refused.text,
    Math.max(SHORTEST_CUT_CHARS, weightOf(refused.text) / 2),
  );
  if (texts.length === 1) return [refused];
  return texts.map((text) => ({
    ...refused,
    text,
    confirmWords: wordsProving(text),
  }));
}

/** When the voice was last heard since the append, in words or in sound. */
function lastHeardAt({ wordsAt, soundAt }: InFlight): number | null {
  if (wordsAt === null || soundAt === null) return wordsAt ?? soundAt;
  return Math.max(wordsAt, soundAt);
}

/**
 * Whether the voice spoke for the text at all. Its sound is the evidence: only
 * what is known to be the voice's own lines and nothing else is not the text,
 * so words that never came, or stopped while the sound went on, prove nothing.
 */
function hasSounded(current: InFlight): boolean {
  const { transcript, wordsAt, soundAt } = current;
  if (isMoreThanItsOwn(transcript) || isReadThrough(current)) return true;
  if (soundAt === null) return false;
  return wordsAt === null || soundAt - wordsAt > READING_PAUSE_MS;
}

/**
 * Whether the voice has said what the item needs of the text: something of it,
 * or all of it where the item only counts whole.
 */
function isSaidEnough(current: InFlight): boolean {
  return current.queued.item.closing === null
    ? hasSounded(current)
    : isHeardWhole(current);
}

/**
 * Whether the voice has said the item whole, up to the end of the text in
 * flight, and sounded for as long as that text takes. What else it said since
 * the append takes its own share of the sound first.
 */
function isHeardWhole(current: InFlight): boolean {
  const { queued, text, transcript, soundMs } = current;
  if (soundMs === null) return false;
  const soFar = [...queued.done, text].map((part) => part.text).join(" ");
  const said = `${queued.transcript} ${transcript}`;
  const around = aroundWhole(said, soFar, queued.mayPrecede);
  if (around === null) return false;
  const others = [queued.done.length === 0 ? around.front : "", around.after];
  const othersMs = lettersIn(others.join("")) * OTHER_SOUND_MS_PER_LETTER;
  return soundMs - othersMs >= lettersIn(text.text) * WHOLE_SOUND_MS_PER_LETTER;
}

/**
 * Whether the text was read to its last word; not by one of the voice's own
 * lines that only holds it ("One moment." for "1").
 */
function isReadThrough(current: InFlight): boolean {
  const { queued, transcript, text, reading, withdrawn } = current;
  if (queued.item.closing !== null && !withdrawn) return isHeardWhole(current);
  return (
    reading.isOver() &&
    (isMoreThanItsOwn(transcript) || !isMoreThanItsOwn(text.text))
  );
}

/**
 * Whether what the voice has said since the append proves the text, now that
 * it is quiet: a short answer by the complete output, anything else by a word
 * of its own, or by its reading having gone through it.
 */
function isSaid({ transcript, text, reading }: InFlight): boolean {
  return (
    confirmedByContent(transcript, text) ||
    confirmedAtCompletion(transcript, text) ||
    (reading.isOver() && wordsOf(text.text).some(isContentWord))
  );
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

const HUMS: ReadonlySet<string> = new Set([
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
]);

/** The lines the voice acknowledges with, in the words of {@link wordsOf}. */
const OWN_LINES_RE = /\b(?:okay|ok|one moment|got it)\b/gu;

/** Whether `text` holds anything but what the voice says of its own. */
function isMoreThanItsOwn(text: string): boolean {
  const words = wordsOf(text).filter((word) => !HUMS.has(word));
  return words.join(" ").replace(OWN_LINES_RE, "").trim().length > 0;
}

/**
 * What the voice says to hold the floor or acknowledge without saying
 * anything: never proof that an item was spoken, and never a confirmation
 * word of one, however the item's own text begins (probe: "Mm-hmm" was
 * the whole output of an append that was never spoken).
 */
const BACKCHANNEL_WORDS: ReadonlySet<string> = new Set([
  ...HUMS,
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
 * its digits (a "100" said as "one hundred" is not confirmed).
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
function confirmedByContent(transcript: string, item: SpokenText): boolean {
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
function confirmedAtCompletion(transcript: string, item: SpokenText): boolean {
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
function isWholeAnswer(item: SpokenText, phrase: string): boolean {
  if (isNumberPhrase(phrase)) return true;
  const text = wholeReplyOf(item.text);
  const reply = wholeReplyOf(phrase);
  if (reply.length === 0 || reply.length > text.length) return false;
  if (!text.endsWith(reply)) return false;
  // The reply begins at a word's start in the text, not inside one.
  const before = text.charAt(text.length - reply.length - 1);
  return before === "" || /[\s"'“‘(]/u.test(before);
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
