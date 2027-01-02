import {
  soundedThrough,
  type Silence,
  type TimedWords,
} from "@/lib/voice/sounded-through";
import { describe, expect, it } from "vitest";

/** When the sound began, on this computer's clock; the session's times begin at 0. */
const BEGAN_AT = 10_000;
const SESSIONS_FIRST: TimedWords = { at: 0, beganAt: 0, endedAt: 0 };

function word(at: number, beganAt: number, endedAt: number): TimedWords {
  return { at, beganAt, endedAt };
}

/** Two words over `span` ms, which come as fast as they are timed. */
function twoWords(span: number): ReadonlyArray<TimedWords> {
  return [word(0, 0, span / 2), word(span, span / 2, span)];
}

/** Whether `words` of so many letters sounded, for `soundsFor` ms in one go. */
function inOneGo(
  words: ReadonlyArray<TimedWords>,
  letters: number,
  soundsFor: number,
): boolean | null {
  return soundedThrough(
    words,
    letters,
    { beganAt: BEGAN_AT, silences: [], endedAt: BEGAN_AT + soundsFor },
    SESSIONS_FIRST,
  );
}

describe("soundedThrough", () => {
  it.each([
    { short: 300, expected: true },
    { short: 301, expected: false },
  ])(
    "says $expected of a sound that ends $short ms before the last word does",
    ({ short, expected }) => {
      expect(inOneGo(twoWords(1_000), 10, 1_000 - short)).toBe(expected);
    },
  );

  it.each([
    { span: 299, expected: null },
    { span: 300, expected: true },
    { span: 1_400, expected: true },
    { span: 1_401, expected: null },
  ])(
    "says $expected where ten letters are timed over $span ms",
    ({ span, expected }) => {
      expect(inOneGo(twoWords(span), 10, span)).toBe(expected);
    },
  );

  it.each([
    { timed: 16_999, expected: null },
    { timed: 17_000, expected: true },
    { timed: 23_000, expected: true },
    { timed: 23_001, expected: null },
  ])(
    "says $expected where the session's times ran $timed ms in 20 000 of the clock",
    ({ timed, expected }) => {
      const words = [
        word(19_000, timed - 1_000, timed - 500),
        word(20_000, timed - 500, timed),
      ];

      expect(inOneGo(words, 10, 1_000)).toBe(expected);
    },
  );

  it("does not take words with equal times to run backwards", () => {
    const words = [word(0, 0, 500), word(500, 0, 500)];

    expect(inOneGo(words, 10, 500)).toBe(true);
  });

  it.each([
    {
      name: "ends before it begins",
      words: [word(500, 0, 500), word(550, 600, 550)],
    },
    {
      name: "begins before the one before it",
      words: [word(500, 100, 500), word(600, 50, 600)],
    },
    {
      name: "ends before the one before it does",
      words: [word(500, 0, 500), word(400, 100, 400)],
    },
  ])("says nothing where a word $name", ({ words }) => {
    expect(inOneGo(words, 10, 1_000)).toBe(null);
  });

  it.each<Silence & { readonly endsAt: number; readonly expected: boolean }>([
    // The middle word was due 300 ms inside both ends of this one.
    { from: 300, to: 900, endsAt: 1_200, expected: false },
    { from: 301, to: 900, endsAt: 1_200, expected: true },
    { from: 300, to: 899, endsAt: 1_200, expected: true },
    // The sound comes back only once the last word was due.
    { from: 300, to: 1_199, endsAt: 2_000, expected: true },
    { from: 300, to: 1_200, endsAt: 2_000, expected: false },
    // The silence begins as little before the last word's end as may be.
    { from: 900, to: 2_500, endsAt: 3_000, expected: true },
    { from: 899, to: 2_500, endsAt: 3_000, expected: false },
  ])(
    "says $expected of a silence from $from to $to ms",
    ({ from, to, endsAt, expected }) => {
      const words = [
        word(0, 0, 400),
        word(400, 400, 800),
        word(1_200, 800, 1_200),
      ];

      expect(
        soundedThrough(
          words,
          12,
          {
            beganAt: BEGAN_AT,
            silences: [{ from: BEGAN_AT + from, to: BEGAN_AT + to }],
            endedAt: BEGAN_AT + endsAt,
          },
          SESSIONS_FIRST,
        ),
      ).toBe(expected);
    },
  );
});
