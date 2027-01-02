import { SPEAKING_HANGOVER_MS } from "./audio-level";
import { hasSpokenWords } from "./said-words";
import {
  createPersonSound,
  LAST_LEVEL_OF_A_WAIT_MS,
  LAST_LEVEL_WITHOUT_WORDS_MS,
} from "./person-sound";
import { aroundWhole, type MayPrecede, type SaidWhole } from "./said-whole";
import {
  isTimed,
  soundedThrough,
  type Silence,
  type TimedWords,
  type VoicedWords,
} from "./sounded-through";
import { spokenLength } from "./spoken-length";
import { ONES, spokenInteger, TENS } from "./spoken-numbers";
import {
  canonicalWord,
  countSpokenWords,
  createTextReading,
  spokenWords,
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
 *    within {@link INPUT_ACTIVE_WINDOW_MS}, or the microphone carries a sound
 *    of theirs, {@link createPersonSound});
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
 * A sound of the person's only holds back what is not handed over yet: a text,
 * or the line owed for their words, for {@link LAST_LEVEL_WITHOUT_WORDS_MS} in
 * all, and not once {@link LAST_LEVEL_OF_A_WAIT_MS} have passed since it first
 * did after the last hand-over. From then on only words hold it back, and no
 * word gives it more time. Whether a text in flight was said is judged without
 * the sound.
 *
 * The voice is done with a text once it has read it through
 * ({@link TextReading}), or has fallen quiet for longer than a reading pauses
 * after saying enough of it. Such a text is never handed over again: what the
 * person has heard is not said twice, though some of it is transcribed another
 * way ("1,000" read as "one thousand"). A text goes again, up to
 * {@link MAX_DELIVERY_ATTEMPTS}, only when the vendor refused it, when the
 * connection was lost during it, or when it was not read: nothing came of it,
 * or the voice's own lines, or something else, or its first words alone (probe:
 * "Okay.", "Hi." and "The invoice" were the whole output of appends). Filler
 * opts out of retries: its budget is one append. The person speaking over a
 * text once any of it was said ends it, and with it the rest of its item, for
 * good, unless the voice read it to its last word all the same: then it did not
 * take them as cutting in.
 *
 * The transcript runs ahead of the sound. A text that was left to go on is
 * judged by its transcript; of one that was cut off, by the person or with the
 * connection, only what the sound can have reached counts as said.
 *
 * An item that must be heard whole ({@link SpeechItem.closing}) is held to more:
 * short of that, it goes again from its start.
 *
 * That an item was said is confirmed by CONTENT: the output transcript since
 * the append must contain a word of its own (the bot's name, the thread's
 * title, a key noun).
 *
 * Only an acknowledgement closes what the person says. The voice sometimes has
 * none for words said over a reading, and the voice of a new connection never
 * heard those said before it. So where such words are still open once the person
 * has been quiet for {@link OWED_LINE_QUIET_MS}, the voice is given one to say.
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
   * for as long as that takes ({@link WHOLE_SOUND_MS_PER_LETTER}, {@link
   * isShortReading}), which only a trusted detector can tell, and to its end
   * where the times on the voice's words tell ({@link soundedThrough}). One the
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
   * Runs once if the item is over without a confirmed delivery. It was `heard`
   * where the voice spoke for its last text in words that did not prove it, or
   * sounded for as long as that takes, or the person spoke over it twice. Text
   * with nothing to say is given up at once with `heard` false. Never after
   * `onDelivered`, and not when the session ends.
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

/** What was counted in a call. */
export interface SpeechCounts {
  /** The texts that waited for a sound of the person's alone. */
  readonly textsHeld: number;
  /** The holds that ended because a limit was reached, not in quiet or words. */
  readonly endedByLimit: number;
  readonly longestHoldMs: number;
  /** Whether the microphone's level could be relied on at any time. */
  readonly wasReliable: boolean;
  /** The readings that only the times on the voice's words kept from counting. */
  readonly cutReadings: number;
  /** The readings that counted though those times did not tell of them. */
  readonly untimedReadings: number;
  /** The sounds in the microphone that outlasted the voice and brought no word. */
  readonly soundsPastVoice: number;
}

const NO_COUNTS: SpeechCounts = {
  textsHeld: 0,
  endedByLimit: 0,
  longestHoldMs: 0,
  wasReliable: false,
  cutReadings: 0,
  untimedReadings: 0,
  soundsPastVoice: 0,
};

export interface SpeechSchedulerDeps {
  /** Hands the voice one text; its id, or `null` for one that did not go. */
  readonly append: (text: string, delegationId: string | null) => string | null;
  /** Whether the person hears the voice. Its track plays on, and is watched, all the same. */
  readonly setAudible: (audible: boolean) => void;
  /** The lines the voice acknowledges with on this session. */
  readonly acknowledgements: () => ReadonlyArray<string>;
  /**
   * The acknowledgement the voice is to be given to say, or `null` when
   * nothing the person said waits for one.
   */
  readonly owedAcknowledgement: () => string | null;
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
  /** Each level of the microphone, while it is relied on: whether it carries a sound. */
  noteInputLevel(sounding: boolean): void;
  /**
   * Whether the microphone's level can be relied on. Without it, or without the
   * voice's ({@link setLevelDetection}), only their words tell that the person
   * is speaking.
   */
  setInputLevelDetection(available: boolean): void;
  /** The voice said more, and when it began to and had, on its session's clock. */
  noteOutputTranscript(
    text: string,
    beganAt: number | null,
    endedAt: number | null,
  ): void;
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
   * of the sound: the hangover after a delta is the conservative
   * {@link OUTPUT_HANGOVER_WITHOUT_LEVEL_MS} rather than
   * {@link OUTPUT_HANGOVER_MS}, and the voice is given the time that what it
   * has transcribed takes to say ({@link estimateSpeechMs}).
   */
  setLevelDetection(available: boolean): void;
  noteDelegationCreated(): void;
  /**
   * Whether the voice is handed texts. Nothing is appended while `false`:
   * before a session starts and for a moment after, during a replacement,
   * after an end.
   */
  setReady(ready: boolean): void;
  /**
   * The vendor session is being replaced under the same person: every fact
   * the old engine produced is retired (its playback, its acknowledgement and
   * the detector it was heard through), while the items themselves stay queued,
   * now under no delegation (the old session's ids mean nothing to the new
   * one). A text not read through yet goes again before what follows it, from
   * the start of the sentence its sound had reached, or whole where no detector
   * told the sound, unless the person had cut it short; the first time, that
   * costs it no attempt. An item with a closing goes again from its first text,
   * unless it was heard whole. What the person said and nothing has acknowledged is
   * owed a line. Appends wait for `setReady(true)`.
   */
  handoff(): void;
  activity(): SpeechActivity;
  /**
   * Whether nobody speaks, by the words and by the microphone's level, no text
   * is out, and no acknowledgement is owed.
   */
  isClear(): boolean;
  /** Items waiting or in flight. */
  pendingCount(): number;
  /**
   * The id of the item the voice was last given to say; `null` for none. An
   * acknowledgement it owed is no item.
   */
  lastAppended(): string | null;
  /** What was counted since the last `reset`. */
  counts(): SpeechCounts;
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
 * of it for 33 words), so a short item's whole audio fits inside this wait. A
 * longer one is given {@link estimateSpeechMs} as well: none of the probe's
 * 383 whole readings outlasted the two.
 */
export const OUTPUT_HANGOVER_WITHOUT_LEVEL_MS = 4_000;
/**
 * The time the voice is given to say a text: a lead to begin, then a budget by
 * its letters ({@link lettersOf}). The probe took 52 ms a letter over a long
 * reply.
 */
const SPEECH_LEAD_MS = 1_000;
const SPEECH_MS_PER_LETTER = 60;

export function estimateSpeechMs(text: string): number {
  return SPEECH_LEAD_MS + lettersOf(text) * SPEECH_MS_PER_LETTER;
}
/**
 * The sound a letter ({@link spokenLength}) takes of what must be heard whole:
 * 94 in 100 of the probe's whole readings took it. One that lost its closing
 * question took 23 to 37, though the transcript could still hold it.
 */
const WHOLE_SOUND_MS_PER_LETTER = 53;
/**
 * The sound such a letter takes of what else the voice says, which is no sound
 * of the text: 93 in 100 of the probe's readings took less.
 */
const OTHER_SOUND_MS_PER_LETTER = 84;
/**
 * A sound that begins this soon after the last one ended goes on with what was
 * being said. In the probe's 455 recordings no pause inside a reading was longer
 * than 0.92 s. No line there sounded sooner than 0.64 s after it was given, and
 * it is given once the voice was quiet for {@link SPEAKING_HANGOVER_MS}: 1.14 s
 * after the sound before it.
 */
const SAME_SPEECH_GAP_MS = 1_000;
/**
 * The most letters of an item that {@link isShortReading} can tell was read. Of
 * the probe's 110 whole first readings that short, 109 count with it and 87 by
 * {@link WHOLE_SOUND_MS_PER_LETTER} alone. Of 131 with their closing question
 * cut off, 3 count either way.
 */
const SHORT_READING_LETTERS = 50;
/** The least sound a letter takes there, and the least time it takes to transcribe. */
const SHORT_READING_SOUND_MS_PER_LETTER = 40;
const SHORT_READING_WORDS_MS_PER_LETTER = 20;
/** How long the sound goes on there after the last word is transcribed. */
const SOUND_AFTER_LAST_WORD_MS = 400;
/** How far apart its sound and its first transcribed word begin at most. */
const SOUND_BEGINS_WITHIN_MS = 600;
/**
 * The model's automatic acknowledgement starts about half a second after a
 * delegation and is a few words long. One that never comes (a request the
 * model answered itself) must not hold the queue forever.
 */
export const ACK_TIMEOUT_MS = 4_000;
/** The least time an append's words are awaited in the output transcript. */
export const CONFIRM_WINDOW_MS = 8_000;
export const MAX_DELIVERY_ATTEMPTS = 3;
/** The least a letter of a text sounds, but for its quiet edges. */
const LEAST_SOUND_MS_PER_LETTER = 45;

/** The least time `text` takes to say. */
export function leastSpeechMs(text: string): number {
  return spokenLength(text, text).letters * LEAST_SOUND_MS_PER_LETTER;
}
/**
 * The most of a text's least sound that its quiet edges can take, so that no
 * text counts as said on a moment's sound. With it 372 of the probe's 383 whole
 * readings took their least; two had lost their endings, and nine were lines of
 * a few words.
 */
const QUIET_EDGES_MOST = 1 / 3;
/**
 * How far the transcript is taken to run ahead of the sound where a reading was
 * cut off. With this and {@link LEAST_SOUND_MS_PER_LETTER} none of 21,000 cuts
 * made into the probe's readings passed over a sentence not said to its end.
 */
const TRANSCRIPT_LEAD_MS = 1_500;
/** The longest one of the voice's own lines sounded in the probe's 402. */
const OWN_LINE_SOUND_MS = 700;
/**
 * The fewest {@link tellingWords} that tell whether a text was read. Of fewer,
 * one transcribed another way is too large a part.
 */
const FEWEST_TELLING_WORDS = 4;
/**
 * The least share of them in the transcript of a text that was read. In the
 * probe 829 texts that were read held 0.59 or more, and 57 that were not 0.12
 * or less.
 */
const READ_SHARE = 1 / 2;
/**
 * How long the voice may pause inside a reading, silent and with nothing new in
 * its transcript. The probe's longest such pause was 2.0 s.
 */
export const READING_PAUSE_MS = 3_000;
/**
 * The sound of one of the voice's own lines begins and ends this soon after its
 * last word; any that begins or ends later is a text's. In the probe's 402 it
 * began at most 0.46 s after that word, and its level fell at most 1.6 s after.
 */
export const OWN_LINE_BEGINS_WITHIN_MS = 1_000;
export const OWN_LINE_ENDS_WITHIN_MS = 2_000;
/**
 * How long nothing more is heard from the person before the voice is given the
 * acknowledgement it owes them. In the probe the voice's own began within 2.8 s
 * of the last word in 243 uninterrupted utterances, and after 2 of 6
 * interruptions never.
 */
export const OWED_LINE_QUIET_MS = 3_000;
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

/** How long a sound lasted, and when it ended. */
interface Sound {
  readonly ms: number;
  readonly endedAt: number;
}

const NO_SOUND: Sound = { ms: 0, endedAt: 0 };

/** What the voice said without a pause long enough to have ended it. */
interface Speech {
  /** Its words so far, up to its last sound; more of them can still sound. */
  readonly said: string;
  readonly sound: Sound;
}

const NO_SPEECH: Speech = { said: "", sound: NO_SOUND };

/** One text of an item: what one append carries. */
interface SpokenText {
  readonly text: string;
  /** The words of this text that prove it was said. */
  readonly confirmWords: ReadonlyArray<string>;
  /** Its appends so far, each spent whatever became of it. */
  attempts: number;
  /** Some of it sounded before a lost connection cut it off, or a reply for as long as it takes. */
  heard: boolean;
  /** The voice sounded for as long as it takes, and the transcript did not show that it was read. */
  soundedUnread: boolean;
  /** The person spoke over an attempt at it that had not begun to say it. */
  spokenOver: boolean;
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
  /** How long texts had waited for the person's sounds when it was queued. */
  readonly heldBeforeMs: number;
  /** When it first waited for one since the last hand-over; `null` while it has not. */
  firstHeldAt: number | null;
}

/** A line the voice may have to be given for the person's words. */
interface OwedLine {
  /** When it first waited for a sound of theirs; `null` while it has not. */
  firstHeldAt: number | null;
}

/** A part of the transcript, and how long the whole was with it. */
interface Arrival extends VoicedWords {
  readonly length: number;
}

/** The first text of an item, from its append until the voice is done with it. */
interface InFlight {
  readonly queued: QueuedItem;
  readonly text: SpokenText;
  readonly appendId: string | null;
  readonly reading: TextReading;
  /**
   * It is an acknowledgement owed to the person, not a reading: speaking over it
   * cuts nothing short, and is owed no other.
   */
  readonly acknowledges: boolean;
  transcript: string;
  /** The parts of the transcript as they came. */
  readonly arrivals: Arrival[];
  readonly handedOverAt: number;
  /** Until when the voice is waited on to say any of it. */
  readonly awaitedUntil: number;
  /** When the last of the voice's words since the append came. */
  wordsAt: number | null;
  /** When the voice's sound last began since the append. */
  soundBeganAt: number | null;
  /** When it first did. */
  firstSoundAt: number | null;
  /** Its pauses since then that were too long to be one in what was being said. */
  readonly silences: Silence[];
  /** When it last began or ended. */
  soundAt: number | null;
  /** How long it sounded, but for a sound still going on. */
  soundMs: number;
  /** What of that sound can be the rest of what was said before the append. */
  owedMs: number;
  /** The detector was lost since the append: the sound is not known. */
  unwatched: boolean;
  /** A sound that has ended was the text's: a later line of the voice's own takes nothing back. */
  sounded: boolean;
  /** The person spoke once the voice was heard, and before it had stopped. */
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
  /** What the voice has transcribed since it was last quiet, and from when. */
  let outputRun = { began: 0, said: "" };
  let ackPending = false;
  let ackHeardSpeech = false;
  let ackTimer: unknown = null;
  /** What the voice has said since its sound last ended, by a trusted detector. */
  let unsounded = "";
  /** What it said up to then. */
  let speech = NO_SPEECH;
  /** When the sound going on began. */
  let levelBeganAt = 0;
  /** The first words of the session with both times on them. */
  let firstTimed: TimedWords | null = null;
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
  /** When the person was last heard. */
  let heardAt: number | null = null;
  /**
   * The voice may have to be given a line for what the person said: they spoke
   * over a reading, or the voice they spoke to was replaced. It outlives the
   * engine, as their words do, and holds only while words of theirs are open.
   */
  let owed: OwedLine | null = null;
  let owedTimer: unknown = null;
  const personSound = createPersonSound(deps.now, () => {
    counts = { ...counts, soundsPastVoice: counts.soundsPastVoice + 1 };
  });
  let inputLevelDetection = false;
  /** Whether the person's sound counted when that was last told. */
  let isSoundTold = false;
  /** Since when a text waits for the person's sound alone; `null` while none does. */
  let heldSince: number | null = null;
  /** How long texts had so waited before, and up to the person's last word. */
  let heldMs = 0;
  let heldToLastWordMs = 0;
  let counts = NO_COUNTS;

  const outputHangoverMs = (): number =>
    levelDetection ? OUTPUT_HANGOVER_MS : OUTPUT_HANGOVER_WITHOUT_LEVEL_MS;

  const outputPlaying = (): boolean =>
    outputLevelPlaying ||
    (outputTranscriptUntil !== null && outputTranscriptUntil > deps.now());

  const isHeardInWords = (): boolean =>
    inputActiveUntil !== null && inputActiveUntil > deps.now();

  const activity = (): SpeechActivity => ({
    inputActiveUntil: isHeardInWords() ? inputActiveUntil : personSound.until(),
    outputPlaying: outputPlaying(),
    ackPending,
  });

  /** By the words alone: a text in flight is judged by this. */
  const nobodySpeaks = (): boolean =>
    !isHeardInWords() && !outputPlaying() && !ackPending;

  const canHandOver = (): boolean => inFlight === null && nobodySpeaks();

  const owedLine = (): string | null =>
    owed === null ? null : deps.owedAcknowledgement();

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

  /** By when the voice has said the words of the run, at a usual pace. */
  const runSaidBy = (): number =>
    outputRun.began + estimateSpeechMs(outputRun.said);

  /**
   * Arms the quiet deadline: the hangover in force, measured from the last
   * transcript delta, and with no detector not before what was transcribed can
   * have been said. Re-armed when the rule changes with the detector's health,
   * so a deadline is never judged early under the shorter rule.
   */
  function armOutputQuiet(): void {
    if (lastOutputTranscriptAt === null) return;
    const deadline = Math.max(
      lastOutputTranscriptAt + outputHangoverMs(),
      levelDetection ? 0 : runSaidBy(),
    );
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

  /** Hands the owed line over in `ms`, if it is still owed. */
  const armOwedLine = (ms: number): void => {
    if (owedTimer !== null) deps.clearTimer(owedTimer);
    owedTimer = deps.setTimer(() => {
      owedTimer = null;
      onFactsChanged();
    }, ms);
  };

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

  /** The sound that what was said can still take, if it goes on after `quietMs`. */
  const stillToSound = (quietMs: number): number => {
    const { letters, isKnown } = spokenLength(speech.said, "");
    const left = (msPerLetter: number): number =>
      Math.max(0, letters * msPerLetter - speech.sound.ms);
    if (quietMs < SAME_SPEECH_GAP_MS) {
      return isKnown ? left(OTHER_SOUND_MS_PER_LETTER) : Infinity;
    }
    return quietMs < READING_PAUSE_MS ? left(WHOLE_SOUND_MS_PER_LETTER) : 0;
  };

  /** Until when the quiet can still be a pause in what was said. */
  const canSoundUntil = (): number => {
    const { endedAt } = speech.sound;
    if (stillToSound(SAME_SPEECH_GAP_MS) > 0) return endedAt + READING_PAUSE_MS;
    return stillToSound(0) > 0 ? endedAt + SAME_SPEECH_GAP_MS : 0;
  };

  /** How long a sound going on has lasted; its level falls only a while after it ends. */
  const soundingMs = ({ soundBeganAt }: InFlight): number =>
    outputLevelPlaying && soundBeganAt !== null
      ? Math.max(0, deps.now() - soundBeganAt - SPEAKING_HANGOVER_MS)
      : 0;

  /** A sound begins after `quietMs`, `owedMs` of it for what was said before. */
  const beginSound = (
    current: InFlight,
    quietMs: number,
    owedMs: number,
  ): void => {
    if (current.soundAt === null) {
      current.owedMs = owedMs;
      current.firstSoundAt = deps.now();
    } else if (quietMs >= SAME_SPEECH_GAP_MS) {
      current.silences.push({ from: deps.now() - quietMs, to: deps.now() });
    }
  };

  /** The voice's sound since the append; `null` where no detector tells it. */
  const soundOf = (current: InFlight): Sound | null => {
    const { soundAt, soundMs, unwatched } = current;
    if (!levelDetection || unwatched) return null;
    const levelUntil = outputLevelPlaying ? deps.now() : soundAt;
    if (levelUntil === null) return NO_SOUND;
    return {
      ms: soundMs + soundingMs(current),
      endedAt: levelUntil - SPEAKING_HANGOVER_MS,
    };
  };

  /** The sound a text spoken over is judged by; `null` where its transcript will do. */
  const soundInDoubt = (current: InFlight): Sound | null =>
    current.interrupted ? soundOf(current) : null;

  /**
   * The item as the voice has said it whole, up to the end of the text in
   * flight, if it sounded for as long as that text takes; `null` if not. What
   * else it said since the append, or had not sounded by then, takes its share
   * of the sound first.
   */
  const saidForLongEnough = (current: InFlight): SaidWhole | null => {
    const { queued, text, transcript, soundMs, owedMs } = current;
    const sound = soundOf(current);
    if (sound === null) return null;
    const soFar = [...queued.done, text].map((part) => part.text).join(" ");
    const said = `${queued.transcript} ${transcript}`;
    const around = aroundWhole(said, soFar, queued.mayPrecede);
    if (around === null) return null;
    const { front, own, after } = around;
    const isFirst = queued.done.length === 0;
    const others = spokenLength(isFirst ? front + after : after, "");
    const ofText = spokenLength(isFirst ? own : transcript, text.text);
    if (!others.isKnown || !ofText.isKnown) return null;
    const letters = ofText.letters - (isFirst ? 0 : others.letters);
    const ownMs = soundMs - owedMs - others.letters * OTHER_SOUND_MS_PER_LETTER;
    if (ownMs >= letters * WHOLE_SOUND_MS_PER_LETTER) return around;
    const isAlone = isFirst && others.letters === 0;
    return isAlone && isShortReading(current, own, sound) ? around : null;
  };

  /**
   * Whether the sound of a text went on to its last word, by the vendor's times
   * on the words; `null` where they do not tell.
   */
  const soundedToItsEnd = (
    current: InFlight,
    { after }: SaidWhole,
  ): boolean | null => {
    const { firstSoundAt, silences, text, transcript } = current;
    const sound = soundOf(current);
    const words = wordsBefore(current, after);
    const last = words.at(-1);
    if (sound === null || firstSoundAt === null) return null;
    if (firstTimed === null || last === undefined) return null;
    const said = spokenLength(transcript.slice(0, last.length), text.text);
    return soundedThrough(
      words,
      said.letters,
      { beganAt: firstSoundAt, silences, endedAt: sound.endedAt },
      firstTimed,
    );
  };

  /** Whether the voice was heard to say the item whole, up to the end of the text in flight. */
  const isHeardWhole = (current: InFlight): boolean => {
    const whole = saidForLongEnough(current);
    return whole !== null && soundedToItsEnd(current, whole) !== false;
  };

  /** Counts a reading that only the times on its words refused, or that they did not tell of. */
  const countByTimes = (current: InFlight): void => {
    const whole = saidForLongEnough(current);
    if (whole === null) return;
    const isToItsEnd = soundedToItsEnd(current, whole);
    if (isToItsEnd === false) {
      counts = { ...counts, cutReadings: counts.cutReadings + 1 };
    } else if (isToItsEnd === null) {
      counts = { ...counts, untimedReadings: counts.untimedReadings + 1 };
    }
  };

  /**
   * Whether the voice has said what the item needs of the text: enough to have
   * read it, something of it where the person cut it short, or all of it where
   * the item only counts whole.
   */
  const isSaidEnough = (current: InFlight): boolean => {
    if (current.queued.item.closing !== null) return isHeardWhole(current);
    return current.interrupted
      ? hasSounded(current, soundOf(current))
      : isRead(current);
  };

  /** Whether the text was said to its last word, and not only transcribed to it. */
  const isSaidThrough = (current: InFlight): boolean => {
    if (current.queued.item.closing !== null && !current.withdrawn) {
      return isHeardWhole(current);
    }
    if (!isReadThrough(current)) return false;
    const sound = soundInDoubt(current);
    return sound === null || sound.ms >= leastSoundMs(current.text.text);
  };

  /**
   * The voice is done with a text it said enough of. What follows it in its
   * item is next, unless the person cut the text short, which ends an item that
   * need not be heard whole. One spoken over counts as cut short where its
   * reading could not be followed to its end.
   */
  const finishText = (current: InFlight): void => {
    const { queued, interrupted, transcript, soundAt } = current;
    const countsWhole = queued.item.closing !== null;
    const rest = queued.texts.slice(1);
    const goesOn = countsWhole || !interrupted || isSaidThrough(current);
    if (rest.length > 0 && goesOn) {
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
   * before it goes again with it where the item only counts whole. Any other
   * ends where the person speaks over it a second time: they do not want it.
   */
  const goAgainOrGiveUp = (current: InFlight): void => {
    const { queued, text, interrupted } = current;
    const countsWhole = queued.item.closing !== null;
    if (countsWhole) startOver(queued);
    const isUnwanted = !countsWhole && interrupted && text.spokenOver;
    text.spokenOver ||= interrupted;
    if (!isUnwanted && canGoAgain(current)) queue.unshift(queued);
    else queued.item.onGivenUp?.(isUnwanted || text.heard);
  };

  /**
   * Until when a text is waited on that the voice has not spoken for. A reply
   * is given less once the voice was heard: it has said something else instead.
   */
  const unspokenUntil = (current: InFlight): number => {
    const { queued, soundAt, unwatched, handedOverAt, awaitedUntil } = current;
    const wasHeard = levelDetection && !unwatched && soundAt !== null;
    return queued.item.closing === null && wasHeard
      ? handedOverAt + CONFIRM_WINDOW_MS
      : awaitedUntil;
  };

  /** Whether the voice is done with the text in flight; if not yet, when to ask again. */
  const isDoneWith = (current: InFlight): boolean => {
    if (isSaidThrough(current)) {
      const soundsForMs =
        silenceTimer === null ? 0 : canSoundUntil() - deps.now();
      if (soundsForMs > 0) armInFlight(soundsForMs);
      return soundsForMs <= 0;
    }
    const spokeAt = lastHeardAt(current);
    const spoken = current.withdrawn ? spokeAt !== null : isSpokenFor(current);
    const pausedUntil = spokeAt === null ? 0 : spokeAt + READING_PAUSE_MS;
    const waitMs =
      Math.max(pausedUntil, spoken ? 0 : unspokenUntil(current)) - deps.now();
    if (waitMs > 0) {
      armInFlight(waitMs);
      return false;
    }
    // One that was not is kept until something can be handed over again: words
    // that come late still count for it.
    return spoken || nobodySpeaks();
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
    if (current.queued.item.closing !== null) countByTimes(current);
    // An interruption ends the text in flight once any of that text has sounded.
    // Where only something else was heard, the person spoke over that: the text
    // was never read, and goes again.
    if (isSaidEnough(current)) {
      finishText(current);
      return;
    }
    const { queued, text } = current;
    if (queued.item.closing === null && soundsInFull(current, 0)) {
      text.soundedUnread = true;
      text.heard = true;
    }
    goAgainOrGiveUp(current);
  };

  /** The connection was lost during a text: what its sound had not reached is left. */
  const cutOff = (current: InFlight): void => {
    const { queued, text, interrupted } = current;
    const sound = soundOf(current);
    const sounded = hasSounded(current, sound);
    // Without its sound no word of it is known to be said, nor where only the
    // voice's own line sounded, which may hold words of the text.
    const read = sounded && sound !== null ? wordsSounded(current, sound) : 0;
    const isOver = read > 0 && read === countSpokenWords(text.text);
    if (sounded && (interrupted || isOver)) {
      finishText(current);
      return;
    }
    const soundMs = sound === null ? 0 : sound.ms;
    const left = {
      ...fromSentenceReached(text, read),
      heard: text.heard || sounded || soundsInFull({ ...current, soundMs }, 0),
      refunded: true,
      attempts: text.refunded ? text.attempts : text.attempts - 1,
    };
    queued.texts = [left, ...queued.texts.slice(1)];
    goAgainOrGiveUp({ ...current, text: left });
  };

  /** The same for an item that only counts whole: all of it is left. */
  const cutOffWhole = (current: InFlight): void => {
    countByTimes(current);
    if (isHeardWhole(current)) {
      finishText(current);
      return;
    }
    const { queued, text } = current;
    text.heard ||= hasSounded(current, soundOf(current));
    for (const lost of [...queued.done, text]) {
      if (lost.refunded) continue;
      lost.refunded = true;
      lost.attempts -= 1;
    }
    goAgainOrGiveUp(current);
  };

  /** How long the hold going on has lasted. */
  const holdMs = (): number =>
    heldSince === null ? 0 : deps.now() - heldSince;

  /** Whether what has waited for the person's sounds since then did so long enough. */
  const isHeldLongEnough = (heldBeforeMs: number): boolean =>
    heldMs + holdMs() - heldBeforeMs >= LAST_LEVEL_WITHOUT_WORDS_MS;

  /** Whether only words hold it back from here on. */
  const hasWaitedEnough = ({
    heldBeforeMs,
    firstHeldAt,
  }: Pick<QueuedItem, "heldBeforeMs" | "firstHeldAt">): boolean =>
    isHeldLongEnough(heldBeforeMs) ||
    (firstHeldAt !== null &&
      deps.now() - firstHeldAt >= LAST_LEVEL_OF_A_WAIT_MS);

  /** Whether it has waited for a sound of the person's and never went. */
  const wasHeldBack = (queued: QueuedItem): boolean =>
    !queued.appended && heldMs + holdMs() > queued.heldBeforeMs;

  const endHold = (): void => {
    const ms = holdMs();
    heldSince = null;
    heldMs += ms;
    counts = { ...counts, longestHoldMs: Math.max(counts.longestHoldMs, ms) };
  };

  /**
   * Whether what is due waits for a sound of the person's. It is asked again
   * with each level, so a limit ends a hold at the last one before it. What is
   * queued waits behind a line, so its limits are the line's too. The line's own
   * hold adds up from the person's last word on, but no word gives it more time.
   */
  const isHeldForSound = (): boolean => {
    if (owed === null && queue.length === 0) return false;
    const isOverLimit =
      personSound.isNoSpeech() ||
      queue.some(hasWaitedEnough) ||
      (owed !== null &&
        hasWaitedEnough({ ...owed, heldBeforeMs: heldToLastWordMs }));
    if (!isOverLimit && personSound.until() !== null) return true;
    if (isOverLimit && heldSince !== null) {
      counts = { ...counts, endedByLimit: counts.endedByLimit + 1 };
    }
    return false;
  };

  /** Takes what the voice is given now, if anything is due and nothing holds it back. */
  const takeDue = (): { next: QueuedItem; acknowledges: boolean } | null => {
    const line = owedLine();
    if (line === null) owed = null;
    // The voice's own usually comes within the wait, and what is queued goes
    // after it: a text handed over before it would leave the words open.
    const waitMs =
      line === null || heardAt === null
        ? 0
        : heardAt + OWED_LINE_QUIET_MS - deps.now();
    if (waitMs > 0) {
      endHold();
      armOwedLine(waitMs);
      return null;
    }
    if (isHeldForSound()) {
      heldSince ??= deps.now();
      for (const waiting of owed === null ? queue : [owed, ...queue]) {
        waiting.firstHeldAt ??= deps.now();
      }
      return null;
    }
    owed = null;
    endHold();
    const next =
      line === null ? takeNext() : acknowledgementOf(line, heldToLastWordMs);
    return next === null ? null : { next, acknowledges: line !== null };
  };

  const dispatch = (): void => {
    if (disposed || !ready || !canHandOver()) {
      endHold();
      return;
    }
    const due = takeDue();
    if (due === null) return;
    const { next, acknowledges } = due;
    for (const entry of [next, ...queue]) entry.firstHeldAt = null;
    const text = next.texts[0];
    text.attempts += 1;
    if (wasHeldBack(next)) {
      counts = { ...counts, textsHeld: counts.textsHeld + 1 };
    }
    next.appended = true;
    if (!acknowledges) lastAppendedId = next.item.id;
    // What the voice says of the text is no part of the word it said last.
    unsounded += " ";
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
      acknowledges,
      transcript: "",
      arrivals: [],
      handedOverAt: deps.now(),
      awaitedUntil: deps.now() + awaitedMs,
      wordsAt: null,
      soundBeganAt: null,
      firstSoundAt: null,
      silences: [],
      soundAt: null,
      soundMs: 0,
      owedMs: 0,
      unwatched: false,
      sounded: false,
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

  /** What the person's sound tells has changed: it settles no text in flight. */
  const onSoundChanged = (): void => {
    const isSoundHeard = personSound.until() !== null;
    if (isSoundHeard !== isSoundTold) {
      isSoundTold = isSoundHeard;
      notify();
    }
    if (heldSince !== null) dispatch();
  };

  const trustSound = (): void => {
    const isTrusted = inputLevelDetection && levelDetection;
    personSound.setTrusted(isTrusted);
    if (isTrusted) counts = { ...counts, wasReliable: true };
  };

  return {
    enqueue(item) {
      if (disposed) return;
      if (!hasSpokenWords(item.text)) {
        item.onGivenUp?.(false);
        return;
      }
      queue.push(queuedItem(item, false, heldMs + holdMs()));
      dispatch();
    },
    enqueueFirst(item) {
      if (disposed) return;
      if (!hasSpokenWords(item.text)) {
        item.onGivenUp?.(false);
        return;
      }
      queue.unshift(queuedItem(item, true, heldMs + holdMs()));
      dispatch();
    },
    withdraw,
    cutShort(itemId) {
      if (inFlight?.queued.item.id === itemId) {
        // Before it is withdrawn, or a pause in it would pass for its end.
        deps.setAudible(false);
        if (silenceTimer !== null) deps.clearTimer(silenceTimer);
        silenceTimer = deps.setTimer(
          endSilence,
          CONFIRM_WINDOW_MS + estimateSpeechMs(inFlight.text.text),
        );
      }
      withdraw(itemId);
    },
    relabel(itemId, delegationId) {
      const entry = queue.find((candidate) => candidate.item.id === itemId);
      if (entry === undefined) return;
      entry.item = { ...entry.item, delegationId };
    },
    noteInputTranscript() {
      heardAt = deps.now();
      personSound.noteWord();
      endHold();
      heldToLastWordMs = heldMs;
      const spokeAt = inFlight === null ? null : lastHeardAt(inFlight);
      // Over a reading, once the voice was heard since it was handed over.
      if (inFlight !== null && !inFlight.acknowledges && spokeAt !== null) {
        // A voice quiet for longer than a reading pauses had stopped by itself.
        inFlight.interrupted ||=
          outputPlaying() || deps.now() - spokeAt < READING_PAUSE_MS;
        owed ??= { firstHeldAt: null };
      }
      inputActiveUntil = deps.now() + INPUT_ACTIVE_WINDOW_MS;
      if (inputTimer !== null) deps.clearTimer(inputTimer);
      inputTimer = deps.setTimer(() => {
        inputTimer = null;
        onFactsChanged();
      }, INPUT_ACTIVE_WINDOW_MS);
      // A text cut short is waited on for less than one that was not.
      settleInFlight();
      notify();
    },
    noteInputLevel(sounding) {
      personSound.noteLevel(sounding);
      onSoundChanged();
    },
    setInputLevelDetection(available) {
      if (inputLevelDetection === available) return;
      inputLevelDetection = available;
      trustSound();
      onSoundChanged();
    },
    noteOutputTranscript(text, beganAt, endedAt) {
      const voiced = { at: deps.now(), beganAt, endedAt };
      if (firstTimed === null && isTimed(voiced)) firstTimed = voiced;
      if (levelDetection) unsounded += text;
      if (inFlight !== null) {
        inFlight.transcript += text;
        inFlight.reading.hear(text);
        inFlight.wordsAt = deps.now();
        inFlight.arrivals.push({
          ...voiced,
          length: inFlight.transcript.length,
        });
      }
      // Said between two texts of an item, so inside it, whatever it was for.
      const begun = queue.find(({ done }) => done.length > 0);
      if (begun !== undefined) begun.transcript += text;
      if (!outputPlaying()) outputRun = { began: deps.now(), said: "" };
      outputRun.said += text;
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
      if (inFlight !== null) inFlight.soundMs += soundingMs(inFlight);
      if (playing) {
        const quietMs = deps.now() - speech.sound.endedAt;
        const owedMs = stillToSound(quietMs);
        if (owedMs === 0) speech = NO_SPEECH;
        if (inFlight !== null) beginSound(inFlight, quietMs, owedMs);
        levelBeganAt = deps.now();
      } else {
        const endedAt = deps.now() - SPEAKING_HANGOVER_MS;
        const ms = speech.sound.ms + Math.max(0, endedAt - levelBeganAt);
        speech = {
          said: `${speech.said} ${unsounded}`,
          sound: { ms, endedAt },
        };
        unsounded = "";
      }
      if (inFlight !== null) inFlight.soundAt = deps.now();
      // A pause in the sound is no new run while its words can still be said.
      if (!outputPlaying() && deps.now() >= runSaidBy()) {
        outputRun = { began: deps.now(), said: "" };
      }
      outputLevelPlaying = playing;
      personSound.noteVoice(playing);
      if (inFlight !== null) {
        if (playing) inFlight.soundBeganAt = deps.now();
        // Judged at its end: a sound can begin before its words are transcribed.
        else inFlight.sounded = hasSounded(inFlight, soundOf(inFlight));
      }
      if (playing && ackPending) ackHeardSpeech = true;
      if (!playing && ackPending && ackHeardSpeech) clearAck();
      onFactsChanged();
    },
    setLevelDetection(available) {
      if (levelDetection === available) return;
      levelDetection = available;
      trustSound();
      unsounded = "";
      speech = NO_SPEECH;
      // The quiet deadline follows the rule in force: lost health moves it to
      // the longer hangover from the last delta, regained health back to the
      // shorter one, with playback quiet still required.
      armOutputQuiet();
      if (available) return;
      if (inFlight !== null) inFlight.unwatched = true;
      outputLevelPlaying = false;
      personSound.noteVoice(false);
      onFactsChanged();
    },
    setReady(next) {
      ready = next;
      if (ready) dispatch();
    },
    handoff() {
      ready = false;
      const current = takeInFlight();
      // The next voice heard none of what is still open, whatever became of a
      // line the last one was given for it.
      owed ??= { firstHeldAt: null };
      if (current !== null && !current.withdrawn) {
        if (current.queued.item.closing === null) cutOff(current);
        else cutOffWhole(current);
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
    isClear: () =>
      canHandOver() && owedLine() === null && personSound.until() === null,
    pendingCount: () => queue.length + (inFlight === null ? 0 : 1),
    lastAppended: () => lastAppendedId,
    counts: () => ({
      ...counts,
      textsHeld: counts.textsHeld + queue.filter(wasHeldBack).length,
      longestHoldMs: Math.max(counts.longestHoldMs, holdMs()),
    }),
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
    if (owedTimer !== null) deps.clearTimer(owedTimer);
    owedTimer = null;
    heardAt = null;
    owed = null;
    queue.length = 0;
    lastAppendedId = null;
    ready = false;
    inputLevelDetection = false;
    heldSince = null;
    heldMs = 0;
    heldToLastWordMs = 0;
    counts = NO_COUNTS;
    notify();
  }

  /** Forgets every fact and timer of the engine that produced them. */
  function retireFacts(): void {
    endHold();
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
    personSound.noteVoice(false);
    levelDetection = false;
    trustSound();
    ackPending = false;
    ackHeardSpeech = false;
    unsounded = "";
    speech = NO_SPEECH;
    firstTimed = null;
    textBefore = "";
  }
}

function queuedItem(
  item: SpeechItem,
  first: boolean,
  heldBeforeMs: number,
): QueuedItem {
  const texts = chunkText(item.text, CHUNK_MAX_CHARS);
  return {
    item,
    texts: texts
      .filter(hasSpokenWords)
      .map((text) =>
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
    heldBeforeMs,
    firstHeldAt: null,
  };
}

/** An acknowledgement the voice is given to say, once, whether it does or not. */
function acknowledgementOf(line: string, heldBeforeMs: number): QueuedItem {
  return queuedItem(
    {
      id: "acknowledgement",
      priority: "ask",
      text: line,
      delegationId: null,
      retry: false,
      confirmWords: wordsProving(line),
      closing: null,
      onDelivered: null,
      onGivenUp: null,
    },
    false,
    heldBeforeMs,
  );
}

function spokenText(
  text: string,
  confirmWords: ReadonlyArray<string>,
): SpokenText {
  return {
    text,
    confirmWords,
    attempts: 0,
    heard: false,
    soundedUnread: false,
    spokenOver: false,
    refunded: false,
  };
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

/**
 * What is left to say of a text cut off after `read` of its words: from the
 * start of the sentence the last of them is in, whose sound may not have ended.
 */
function fromSentenceReached(text: SpokenText, read: number): SpokenText {
  let start = 0;
  for (const end of text.text.matchAll(SENTENCE_BREAKS_RE)) {
    const before = text.text.slice(0, end.index);
    if (countSpokenWords(before) >= read) break;
    if (!SHORT_TITLE_RE.test(before)) start = end.index + end[0].length;
  }
  if (start === 0) return text;
  const left = text.text.slice(start);
  return { ...text, text: left, confirmWords: wordsProving(left) };
}

/** Where a sentence ends, with the quotes and brackets that close with it. */
const SENTENCE_BREAKS_RE =
  /(?<=[.!?]["'”’)\]]*)\s+|(?<=[。！？][」』）]*)(?![」』）])\s*/gu;
/** A title written short, whose full stop ends no sentence ("Dr. Patel"). */
const SHORT_TITLE_RE = /\b(?:Dr|Mr|Mrs|Ms|Prof|St)\.$/u;

/**
 * How many of a cut off text's words were surely said: those transcribed long
 * enough before the sound ended, and no more than it can have lasted for.
 */
function wordsSounded(
  { arrivals, transcript, text }: InFlight,
  sound: Sound,
): number {
  const by = sound.endedAt - TRANSCRIPT_LEAD_MS;
  const length = arrivals.findLast(({ at }) => at <= by)?.length ?? 0;
  let letters = sound.ms / LEAST_SOUND_MS_PER_LETTER;
  let said = "";
  for (const char of transcript.slice(0, length)) {
    letters -= lettersOf(char);
    if (letters < 0) break;
    said += char;
  }
  const reading = createTextReading(text.text);
  reading.hear(said);
  return reading.wordsRead();
}

/** What holds a word of the transcript, but for the words of `after` at its end. */
function wordsBefore(
  { arrivals, transcript }: InFlight,
  after: string,
): ReadonlyArray<Arrival> {
  let left = countLetters(after);
  const words = arrivals.flatMap((part, index) => {
    const from = index === 0 ? 0 : arrivals[index - 1].length;
    const letters = countLetters(transcript.slice(from, part.length));
    return letters === 0 ? [] : [{ part, letters }];
  });
  while (left > 0 && words.length > 0) left -= words.pop()?.letters ?? 0;
  return words.map(({ part }) => part);
}

function countLetters(text: string): number {
  return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
}

/**
 * Whether an item the voice said whole as `own`, and nothing else with it, is a
 * short one read quicker than {@link WHOLE_SOUND_MS_PER_LETTER}. Words are
 * transcribed before they sound, so a sound that goes on well after the last of
 * them had time for the closing. That holds only where both keep their usual
 * time: the sound begins with the words, they come at the pace of speech, and
 * no later sound is taken for the end of this one.
 */
function isShortReading(current: InFlight, own: string, sound: Sound): boolean {
  const { queued, transcript, arrivals, soundMs, owedMs } = current;
  const { firstSoundAt, silences } = current;
  const { text } = queued.item;
  const written = spokenLength(text, text);
  const letters = Math.max(written.letters, spokenLength(own, text).letters);
  const arrivedAt = (place: number): number | undefined =>
    arrivals.find(({ length }) => length > place)?.at;
  const firstWordAt = arrivedAt(transcript.search(/[\p{L}\p{N}]/u));
  const lastWordAt = arrivedAt(
    transcript.search(/[\p{L}\p{N}][^\p{L}\p{N}]*$/u),
  );
  if (firstWordAt === undefined || lastWordAt === undefined) return false;
  return (
    written.isKnown &&
    letters <= SHORT_READING_LETTERS &&
    soundMs - owedMs >= letters * SHORT_READING_SOUND_MS_PER_LETTER &&
    lastWordAt - firstWordAt >= letters * SHORT_READING_WORDS_MS_PER_LETTER &&
    firstSoundAt !== null &&
    Math.abs(firstSoundAt - firstWordAt) <= SOUND_BEGINS_WITHIN_MS &&
    silences.every(({ to }) => to < lastWordAt) &&
    sound.endedAt - lastWordAt >= SOUND_AFTER_LAST_WORD_MS
  );
}

/** The least the detector reports of a text said whole; it misses the quiet edges. */
function leastSoundMs(text: string): number {
  const least = lettersOf(text) * LEAST_SOUND_MS_PER_LETTER;
  return least - Math.min(SPEAKING_HANGOVER_MS, least * QUIET_EDGES_MOST);
}

/** A refused text as it goes again: halved, in case the vendor found it too long. */
function shorterTexts(refused: SpokenText): ReadonlyArray<SpokenText> {
  const texts = chunkText(
    refused.text,
    Math.max(SHORTEST_CUT_CHARS, weightOf(refused.text) / 2),
  );
  if (texts.length === 1) return [refused];
  return texts.filter(hasSpokenWords).map((text) => ({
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
 * Whether the voice has spoken for the text, so that it is done with it once it
 * falls quiet: read it, or said any of it where that is enough to go on from.
 */
function isSpokenFor(current: InFlight): boolean {
  return current.interrupted || current.queued.item.closing !== null
    ? hasSounded(current, null)
    : isRead(current);
}

/**
 * Whether a text nobody spoke over was read: enough of its words were
 * transcribed, or the voice sounded for as long as the text takes on top of
 * what else was transcribed, as words can come late or never. What else there
 * is can be the text in another spelling or script, so the second time the
 * voice sounds for that long, it counts as read. Where its words do not tell,
 * it counts once it sounded.
 */
function isRead(current: InFlight): boolean {
  if (!isToldByWords(current)) return hasSounded(current, null);
  if (isReadThrough(current)) return true;
  const words = tellingWords(current.text.text);
  const transcript = current.transcript.normalize("NFC");
  const { found, saying } = findWords(words, tellingWords(transcript));
  if (found >= words.length * READ_SHARE) return true;
  const otherLetters = current.text.soundedUnread
    ? 0
    : lettersOf(transcript) - lettersOf(saying.join(" "));
  return soundsInFull(current, otherLetters);
}

/** Whether the voice sounded for as long as the text takes, and for so many letters of something else. */
function soundsInFull(
  { text, soundMs }: InFlight,
  otherLetters: number,
): boolean {
  return (
    soundMs - otherLetters * OTHER_SOUND_MS_PER_LETTER >=
    leastSoundMs(text.text.normalize("NFC"))
  );
}

/**
 * How many of a text's `words` were said, and which of the words `said` say
 * them: one as it is, in pieces or as a part of one ("sign up", "signup"), or
 * in full ("Monday" for "Mon"). No letter that was said counts twice.
 */
function findWords(
  words: ReadonlyArray<string>,
  said: ReadonlyArray<string>,
): { readonly found: number; readonly saying: ReadonlyArray<string> } {
  const starts: number[] = [];
  let unused = "";
  for (const word of said) {
    starts.push(unused.length);
    unused += word;
  }
  const use = (word: string, at: number): boolean => {
    if (at === -1) return false;
    const after = unused.slice(at + word.length);
    unused = unused.slice(0, at) + " ".repeat(word.length) + after;
    return true;
  };
  const startOf = (word: string): number =>
    starts.find((at) => unused.startsWith(word, at)) ?? -1;
  const whole = (word: string): number =>
    starts.find(
      (at, index) => said[index] === word && unused.startsWith(word, at),
    ) ?? -1;
  const missing = words
    .filter((word) => !use(word, whole(word)))
    .filter((word) => word.length < 4 || !use(word, unused.indexOf(word)))
    .filter((word) => word.length < 3 || !use(word, startOf(word)));
  return {
    found: words.length - missing.length,
    saying: said.filter(
      (word, index) => !unused.startsWith(word, starts[index]),
    ),
  };
}

/**
 * Whether the voice spoke for the text at all. Its sound is the evidence: only
 * what is known to be something else is not the text, so words that never came,
 * or stopped while the sound went on, prove nothing. Words of the text prove it
 * alone, unless its sound is given: then it must have lasted for more than the
 * lines of the voice's own that came first.
 */
function hasSounded(current: InFlight, sound: Sound | null): boolean {
  const { transcript, text, wordsAt, soundBeganAt, soundAt, sounded } = current;
  if (sounded) return true;
  if (isBegun(current) || isReadThrough(current)) {
    const ownLines = ownLinesFirst(transcript) - ownLinesFirst(text.text);
    if (sound === null || sound.ms > Math.max(0, ownLines) * OWN_LINE_SOUND_MS)
      return true;
  }
  if (soundAt === null) return false;
  return (
    wordsAt === null ||
    soundAt - wordsAt > OWN_LINE_ENDS_WITHIN_MS ||
    (soundBeganAt !== null &&
      soundBeganAt - wordsAt > OWN_LINE_BEGINS_WITHIN_MS)
  );
}

/**
 * Whether the transcript holds something of the text: its first word, or one of
 * the words that prove it, in whatever way it is written ({@link findWords}).
 * Where its words do not tell, anything counts that is more than the voice's
 * own lines.
 */
function isBegun(current: InFlight): boolean {
  const { transcript, text, reading } = current;
  if (!isMoreThanItsOwn(transcript)) return false;
  if (!isToldByWords(current) || reading.wordsRead() > 0) return true;
  if (confirmedByContent(transcript, text)) return true;
  const said = tellingWords(transcript);
  const first = tellingWords(text.text).slice(0, 1);
  return (
    findWords(text.confirmWords.filter(isContentWord), said).found > 0 ||
    findWords(first, said.slice(0, 1)).found > 0
  );
}

/** Whether the words transcribed can tell if the text was read; one that only counts whole is held to more. */
function isToldByWords({ queued, text }: InFlight): boolean {
  return (
    queued.item.closing === null &&
    tellingWords(text.text).length >= FEWEST_TELLING_WORDS
  );
}

/**
 * Whether the text was read to its last word; not by one of the voice's own
 * lines that only holds it ("One moment." for "1").
 */
function isReadThrough({ transcript, text, reading }: InFlight): boolean {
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

const OWN_LINES_FIRST_RE = new RegExp(`^(?:${OWN_LINES_RE.source}\\s*)+`, "u");

/** A text in the words of {@link wordsOf}, without its hums. */
function withoutHums(text: string): string {
  return wordsOf(text)
    .filter((word) => !HUMS.has(word))
    .join(" ");
}

/** Whether `text` holds anything but what the voice says of its own. */
function isMoreThanItsOwn(text: string): boolean {
  return withoutHums(text).replace(OWN_LINES_RE, "").trim().length > 0;
}

/**
 * The words that tell a text from anything else the voice says: none of its own
 * lines, and no numbers, which are transcribed in words or in digits.
 */
function tellingWords(text: string): string[] {
  return spokenWords(text)
    .join(" ")
    .replace(OWN_LINES_RE, " ")
    .split(/\s+/u)
    .filter(
      (word) =>
        /^[\p{L}\p{M}]+$/u.test(word) &&
        !HUMS.has(word) &&
        !NUMBER_WORDS.has(word) &&
        !NUMBER_CONTEXT_WORDS.has(word),
    );
}

/** How many of the voice's own lines `text` begins with. */
function ownLinesFirst(text: string): number {
  const first = OWN_LINES_FIRST_RE.exec(withoutHums(text))?.[0] ?? "";
  return first.match(OWN_LINES_RE)?.length ?? 0;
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

/** Scripts whose every character is a syllable or more: the probe took 210 ms for one. */
const SYLLABIC_RE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;
const LETTERS_PER_SYLLABLE = 4;

/** How long `text` takes to say, in letters of English. */
function lettersOf(text: string): number {
  let letters = 0;
  for (const char of text) {
    letters += SYLLABIC_RE.test(char) ? LETTERS_PER_SYLLABLE : 1;
  }
  return letters;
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
