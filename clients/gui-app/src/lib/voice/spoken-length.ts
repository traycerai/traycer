import { atomsOf, plainOf, type Atom } from "@/lib/voice/said-whole";
import { spokenInteger } from "@/lib/voice/spoken-numbers";

/** How long a text is as it is said, in letters of plain English words. */
export interface SpokenLength {
  readonly letters: number;
  /**
   * Whether that is all of it. It is the least with a sign that has no name
   * here, or a script the probe never recorded: each is one letter then.
   */
  readonly isKnown: boolean;
}

/**
 * What a letter counts for where the voice slows down, by the probe's 69 whole
 * readings of four lines with paths, flags and a version. At the usual pace the
 * same part of them can then be missing as of plain words, which took 67.5 ms a
 * letter: a letter in the name of a sign ("slash"), and one said by its own
 * name, as in "src".
 */
const WEIGHT_IN_SIGN_NAME = 1.9;
const WEIGHT_OF_SPELLED_LETTER = 3;
/**
 * The probe's Japanese, one text begun three times, took 100 ms a mora. A kana
 * is one and its kanji were two. Kanji with no kana near them can be Chinese,
 * which it never recorded.
 */
const LETTERS_PER_KANA = 1.5;
const LETTERS_PER_KANJI = 3;

const WORD_RE = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
const VOWEL_RE = /[aeiouyæœøı]/u;
const ORDINAL_END_RE = /^(?:st|nd|rd|th)$/u;
const KANA_RE = /[\p{scx=Hira}\p{scx=Kana}]/u;
/** A dash the voice names: of a flag or alone after one, not of "read-back". */
const NAMED_DASH_RE = /(?<![\p{L}\p{M}\p{N}])-(?=[^\s\p{N}])|(?<=-)-(?!\S)/uy;
/** A dot the voice names, as in "call.ts". */
const NAMED_DOT_RE = /(?<=[\p{L}\p{M}\p{N}])\.(?=[\p{L}\p{M}\p{N}])/uy;
const SCALES = ["", "thousand", "million", "billion", "trillion"];

/**
 * The length of `said`. The names in it of signs that `text` is written with
 * count as such, where the transcript has "slash" and not "/".
 */
export function spokenLength(said: string, text: string): SpokenLength {
  const plain = plainOf(said);
  const hasKana = KANA_RE.test(plain);
  const names = new Set(
    atomsOf(text).flatMap((atom) => (isSlow(atom) ? atom.names : [])),
  );
  const lengths = [
    ...Array.from(plain.matchAll(WORD_RE)).flatMap(({ 0: word, index }) =>
      names.has(word)
        ? [word.length * WEIGHT_IN_SIGN_NAME]
        : lengthsIn(word, plain.charAt(index - 1), hasKana),
    ),
    ...atomsOf(said).flatMap((atom) =>
      atom.kind === "letter" ? [] : [lengthOfSign(atom, plain)],
    ),
  ];
  return {
    letters: lengths.reduce<number>((sum, length) => sum + (length ?? 1), 0),
    isKnown: !lengths.includes(null),
  };
}

/** Whether it can be told that `text` was heard whole: only where its length is known. */
export function canBeHeardWhole(text: string): boolean {
  return spokenLength(text, text).isKnown;
}

/** A sign the voice was measured to slow down at; "minus" and "percent" are plain words. */
function isSlow({ kind, value, inNumber }: Atom): boolean {
  return kind === "sign" && (!inNumber || value === ".");
}

/** The lengths a word is made of, `null` for a letter that was never measured. */
function lengthsIn(
  word: string,
  before: string,
  hasKana: boolean,
): ReadonlyArray<number | null> {
  const letters = Array.from(
    word
      .normalize("NFD")
      .replace(/[\p{M}'’]/gu, "")
      .normalize("NFC"),
  );
  if (letters.every((letter) => /\p{Script=Latin}/u.test(letter))) {
    const isSpelled =
      letters.length > 1 &&
      !letters.some((letter) => VOWEL_RE.test(letter)) &&
      !(/\d/.test(before) && ORDINAL_END_RE.test(word));
    return [letters.length * (isSpelled ? WEIGHT_OF_SPELLED_LETTER : 1)];
  }
  return letters.map((letter) => {
    if (/\p{Script=Latin}/u.test(letter)) return 1;
    if (KANA_RE.test(letter)) return LETTERS_PER_KANA;
    return hasKana && /\p{Script=Han}/u.test(letter) ? LETTERS_PER_KANJI : null;
  });
}

/** Of a sign or a number; `null` for a sign that can be said and has no name. */
function lengthOfSign(atom: Atom, plain: string): number | null {
  const { kind, value, index, isMark, names } = atom;
  if (kind === "digits") return numberInWords(atom).length;
  if (isMark) {
    const isNamed =
      (value === "-" && standsAt(NAMED_DASH_RE, plain, index)) ||
      (value === "." && standsAt(NAMED_DOT_RE, plain, index));
    if (!isNamed) return 0;
  }
  // Pictures have no sound: the voice passes over them.
  if (names.length === 0) return /[\p{Sm}\p{Sc}]/u.test(value) ? null : 0;
  return names[0].length * (isSlow(atom) ? WEIGHT_IN_SIGN_NAME : 1);
}

function standsAt(sticky: RegExp, plain: string, index: number): boolean {
  sticky.lastIndex = index;
  return sticky.test(plain);
}

/** The words of a run of digits, joined: one by one after a point or a zero. */
function numberInWords({ value, isFraction }: Atom): string {
  const groups = value.match(/\d{1,3}(?=(?:\d{3})*$)/g) ?? [];
  if (isFraction || value.startsWith("0") || groups.length > SCALES.length) {
    return Array.from(value, (digit) => spokenInteger(Number(digit))[0]).join(
      "",
    );
  }
  return groups
    .map((group, at) => {
      const words = belowThousand(Number(group));
      return words === "" ? "" : words + SCALES[groups.length - 1 - at];
    })
    .join("");
}

function belowThousand(value: number): string {
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  return [
    hundreds === 0 ? "" : `${spokenInteger(hundreds)[0]}hundred`,
    rest === 0 ? "" : spokenInteger(rest)[0].replace("-", ""),
  ].join("");
}
