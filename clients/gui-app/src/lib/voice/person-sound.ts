import { LEVEL_EVERY_MS } from "./microphone-level-protocol";

/** A limit as the levels keep it: at the last one within. */
const lastLevelWithin = (ms: number): number => ms - LEVEL_EVERY_MS;

/**
 * How long a sound counts as the person without a transcribed word, and how long
 * a text waits for such sounds in all. In the probe the first word of 766
 * utterances came at most 3.15 s after their first sound.
 */
const SOUND_WITHOUT_WORDS_MS = 3_500;
export const LAST_LEVEL_WITHOUT_WORDS_MS = lastLevelWithin(
  SOUND_WITHOUT_WORDS_MS,
);
/**
 * How long after it first waited for a sound a text can wait for one, until the
 * next hand-over. A television is transcribed too, so no word gives it more time.
 */
export const LAST_LEVEL_OF_A_WAIT_MS = lastLevelWithin(5_000);
/**
 * How long a sound counts after its end. In the probe the first word came at
 * most 1.10 s after the last sound, however short the utterance.
 */
const SOUND_COUNTS_AFTER_MS = 1_200;
/** After a quiet this long, a sound that was found to be no speech is over. */
const NO_SPEECH_ENDS_AFTER_MS = 1_000;

/**
 * Whether the microphone's level says that the person is speaking, which it
 * shows a second before the first word of theirs is transcribed.
 *
 * The voice's own sound can reach the microphone, so nothing is made of the
 * level while the voice sounds: only a sound that outlasts it counts, from
 * then. One that brings no word ({@link SOUND_WITHOUT_WORDS_MS}) is no speech,
 * and counts again only after a second of quiet or a word.
 */
export interface PersonSound {
  /** Until when they count as speaking if no word comes; `null` when they do not. */
  until(): number | null;
  /** Whether the last sound was found to be no speech. */
  isNoSpeech(): boolean;
  /** Every level, while the microphone's watch is trusted. */
  noteLevel(sounding: boolean): void;
  noteWord(): void;
  noteVoice(sounding: boolean): void;
  /** Whether both the microphone's level and the voice's can be relied on. */
  setTrusted(trusted: boolean): void;
}

/** `onPastVoice`: a sound outlasted the voice, and is over without a word. */
export function createPersonSound(
  now: () => number,
  onPastVoice: () => void,
): PersonSound {
  let trusted = false;
  let voiceSounds = false;
  let sounding = false;
  let lastSoundAt = -Infinity;
  /** From when the sound counts, or the last word in it; `null` for none that does. */
  let countsFrom: number | null = null;
  let noSpeech = false;
  /** When the voice ended under the sound going on; `null` once a word came. */
  let pastVoiceSince: number | null = null;

  const settlePastVoice = (): void => {
    if (pastVoiceSince === null) return;
    const isOver =
      now() - lastSoundAt >= SOUND_COUNTS_AFTER_MS ||
      now() - pastVoiceSince >= LAST_LEVEL_WITHOUT_WORDS_MS;
    if (!isOver) return;
    pastVoiceSince = null;
    onPastVoice();
  };

  return {
    until() {
      if (!trusted || voiceSounds || countsFrom === null) return null;
      const until = Math.min(
        countsFrom + LAST_LEVEL_WITHOUT_WORDS_MS,
        lastSoundAt + SOUND_COUNTS_AFTER_MS,
      );
      return until > now() ? until : null;
    },
    isNoSpeech: () => noSpeech,
    noteLevel(next) {
      sounding = next;
      if (next) {
        lastSoundAt = now();
        if (!noSpeech) countsFrom ??= now();
      } else {
        const quietMs = now() - lastSoundAt;
        if (quietMs >= NO_SPEECH_ENDS_AFTER_MS) noSpeech = false;
        if (quietMs >= SOUND_COUNTS_AFTER_MS) countsFrom = null;
      }
      settlePastVoice();
      if (voiceSounds || countsFrom === null) return;
      if (now() - countsFrom < LAST_LEVEL_WITHOUT_WORDS_MS) return;
      countsFrom = null;
      noSpeech = true;
    },
    noteWord() {
      countsFrom = now();
      noSpeech = false;
      pastVoiceSince = null;
    },
    noteVoice(next) {
      if (voiceSounds && !next) {
        countsFrom = sounding && !noSpeech ? now() : null;
        pastVoiceSince = sounding ? now() : null;
      } else if (next) pastVoiceSince = null;
      voiceSounds = next;
    },
    setTrusted(next) {
      if (trusted === next) return;
      trusted = next;
      sounding = false;
      lastSoundAt = -Infinity;
      countsFrom = null;
      noSpeech = false;
      pastVoiceSince = null;
    },
  };
}
