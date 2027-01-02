/** Words of the voice: when they came, and when it said them on its session's clock. */
export interface VoicedWords {
  readonly at: number;
  /** `null` where the vendor did not say. */
  readonly beganAt: number | null;
  readonly endedAt: number | null;
}

/** Words the vendor gave both times of. */
export interface TimedWords extends VoicedWords {
  readonly beganAt: number;
  readonly endedAt: number;
}

/** A time the voice did not sound for, longer than it pauses in a reading. */
export interface Silence {
  readonly from: number;
  readonly to: number;
}

/** The voice's sound since it was given a text, on this computer's clock. */
export interface SoundSpan {
  readonly beganAt: number;
  readonly silences: ReadonlyArray<Silence>;
  readonly endedAt: number;
}

/**
 * The least and the most time a letter of a reading can take. The probe's 281
 * whole readings took 42 to 96 ms.
 */
const LEAST_MS_PER_LETTER = 30;
const MOST_MS_PER_LETTER = 140;
/**
 * How much slower or faster than this computer's clock the words' times may run.
 * From 3 s into a session on, the probe's ran at 0.90 to 1.12 of it. On a
 * computer whose clock was slow they ran faster, and whole readings looked cut.
 */
const SLOWEST_CLOCK = 0.85;
const FASTEST_CLOCK = 1.15;
/**
 * How far the sound and the words' times may differ. With it the probe's whole
 * readings count as before, and 1 of 281 that lost their closing question does.
 */
const TIMES_DIFFER_MS = 300;

export function isTimed(words: VoicedWords): words is TimedWords {
  return words.beganAt !== null && words.endedAt !== null;
}

/**
 * Whether the voice sounded until the last of `words` was said, by the times on
 * them. They are all it said since it was given the text, up to the end of it,
 * and have so many letters. `null` where the times cannot be those of such words,
 * or do not run as this computer's clock has since the session's first words.
 */
export function soundedThrough(
  words: ReadonlyArray<VoicedWords>,
  letters: number,
  sound: SoundSpan,
  sessionsFirst: TimedWords,
): boolean | null {
  const times = words.filter(isTimed);
  const first = times.at(0);
  const last = times.at(-1);
  if (first === undefined || last === undefined) return null;
  const areTold =
    times.length === words.length &&
    !runsBackwards(times) &&
    isWithin(
      (last.endedAt - first.beganAt) / letters,
      LEAST_MS_PER_LETTER,
      MOST_MS_PER_LETTER,
    ) &&
    isSteady(sessionsFirst, last);
  if (!areTold) return null;
  // A sound before the words' own, such as the end of what was said before,
  // can have been the first.
  const starts = [sound.beganAt, ...sound.silences.map(({ to }) => to)];
  return starts.some((start) => reachesLast(times, start, sound));
}

function isWithin(value: number, least: number, most: number): boolean {
  return value >= least && value <= most;
}

function runsBackwards(times: ReadonlyArray<TimedWords>): boolean {
  return times.some(({ beganAt, endedAt }, index) => {
    const before = times[Math.max(0, index - 1)];
    return (
      endedAt < beganAt || beganAt < before.beganAt || endedAt < before.endedAt
    );
  });
}

/** Whether the times went on from `first` to `last` about as fast as the words came. */
function isSteady(first: TimedWords, last: TimedWords): boolean {
  const rate = (last.endedAt - first.endedAt) / (last.at - first.at);
  return isWithin(rate, SLOWEST_CLOCK, FASTEST_CLOCK);
}

/**
 * Whether the sound that began at `start` with the first of the words went on to
 * the last. Where words should have sounded during a silence, the sound stopped
 * at the first of them, and goes on with it after the silence at the earliest.
 */
function reachesLast(
  times: ReadonlyArray<TimedWords>,
  start: number,
  { silences, endedAt }: SoundSpan,
): boolean {
  const lastEndsAt = times[times.length - 1].endedAt;
  let ahead = start - times[0].beganAt;
  for (const { from, to } of silences) {
    if (from >= lastEndsAt + ahead - TIMES_DIFFER_MS) return true;
    // What sounds once the last word was due is something else.
    if (to >= lastEndsAt + ahead) return false;
    const hasMissed = times.some((word) =>
      isWithin(
        (word.beganAt + word.endedAt) / 2 + ahead,
        from + TIMES_DIFFER_MS,
        to - TIMES_DIFFER_MS,
      ),
    );
    const next = times.find((word) => word.beganAt + ahead >= from);
    if (hasMissed && next !== undefined) ahead = to - next.beganAt;
  }
  return endedAt >= lastEndsAt + ahead - TIMES_DIFFER_MS;
}
