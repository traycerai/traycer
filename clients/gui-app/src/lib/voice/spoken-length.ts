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
/**
 * What the number of an option in a list and the pause before it add, by the
 * probe's 21 whole readings of the one list it had, of three options.
 */
const LETTERS_PER_OPTION = 4;

const LATIN = String.raw`[\p{Script=Latin}\p{M}]`;
/**
 * A word, as far as it is in Latin letters or in none: "API" of "APIキー". Or
 * letters that stand alone one after another: "A P I", "s-r-c".
 */
const WORD_RE = new RegExp(
  [
    String.raw`(?<alone>(?<![\p{L}\p{M}\p{N}])${LATIN}(?:[\s-]${LATIN})+(?![\p{L}\p{M}\p{N}]))`,
    String.raw`${LATIN}+(?:['’]${LATIN}+)*`,
    String.raw`(?:(?!${LATIN}|\d)[\p{L}\p{N}]\p{M}*)+`,
  ].join("|"),
  "gu",
);
const VOWEL_RE = /[aeiouyæœøı]/u;
const ORDINAL_END_RE = /^(?:st|nd|rd|th)$/u;
/**
 * Initials: the voice says "API" letter by letter as it does "src". The weight
 * is carried over from "src" and "npm": the probe had no line with initials.
 * Longer ones without a vowel ("HTTP") count as any such word does, and longer
 * ones with one are said as a word ("JSON") more often than not.
 */
const INITIALS_RE = new RegExp(
  String.raw`(?<!${LATIN})[A-Z]{2,3}(?=s?(?!${LATIN}))`,
  "gu",
);
/** Initials that are spelled in small letters too, as in "src/api/user_id.ts", or longer. */
const KNOWN_INITIALS =
  "api url uri ui id ip os ai cpu gpu cli sdk ide iam aws usb uuid oidc hdmi icmp isbn nvme".split(
    " ",
  );
/** Capitals as short as initials that are said as a word. */
const SAID_AS_WORD = new Set(
  [
    "all and any not no yes ok or the now new old one two do go on off in out up to of is it if",
    "an as at be by my are but can has was how who why you",
    "ram rom sim pin lan wan gif get put set add end for key max min sum top use run log map zip",
    "tar git app web dev env bin lib var dry fix low pro row tag try",
    "bad big hot mid red",
  ].flatMap((words) => words.split(" ")),
);
/** The number of an option in a list: "The choices are: 1. Staging; 2. Production". */
const OPTION_RE = /[:;]\s\d+\.\s/gu;
const KANA_RE = /[\p{scx=Hira}\p{scx=Kana}]/u;
/** A dash the voice names: of a flag or alone after one, not of "read-back". */
const NAMED_DASH_RE = /(?<![\p{L}\p{M}\p{N}])-(?=[^\s\p{N}])|(?<=-)-(?!\S)/uy;
/** A dot the voice names, as in "call.ts". */
const NAMED_DOT_RE = /(?<=[\p{L}\p{M}\p{N}])\.(?=[\p{L}\p{M}\p{N}])/uy;
const SCALES = ["", "thousand", "million", "billion", "trillion"];

/**
 * The length of `said`. What it has of `text`, the names of its signs and its
 * initials, counts as `text` is written, where the transcript has "slash" and
 * not "/". With an empty `text` it counts as it is written itself.
 */
export function spokenLength(said: string, text: string): SpokenLength {
  const written = text === "" ? said : text;
  const initials = initialsIn(written);
  const plain = plainOf(said);
  const hasKana = KANA_RE.test(plain);
  const names = new Set(
    atomsOf(text).flatMap((atom) => (isSlow(atom) ? atom.names : [])),
  );
  const lengthsOf = ({ 0: word, index, groups }: RegExpExecArray) => {
    if (groups?.alone !== undefined) {
      return [word.replace(/[\s-]/gu, "").length * WEIGHT_OF_SPELLED_LETTER];
    }
    if (names.has(word)) return [word.length * WEIGHT_IN_SIGN_NAME];
    return (
      lengthOfInitials(word, initials) ??
      lengthsIn(word, plain.charAt(index - 1), hasKana)
    );
  };
  const lengths = [
    ...Array.from(plain.matchAll(WORD_RE)).flatMap(lengthsOf),
    ...atomsOf(said).flatMap((atom) =>
      atom.kind === "letter" ? [] : [lengthOfSign(atom, plain)],
    ),
    ...Array.from(written.matchAll(OPTION_RE), () => LETTERS_PER_OPTION),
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

function initialsIn(text: string): ReadonlySet<string> {
  const inCapitals = Array.from(
    text.normalize("NFKC").matchAll(INITIALS_RE),
    ([word]) => word.toLowerCase(),
  ).filter((word) => !SAID_AS_WORD.has(word));
  return new Set([...KNOWN_INITIALS, ...inCapitals]);
}

/** Of initials, one or several of them ("APIs"); `null` for another word. */
function lengthOfInitials(
  word: string,
  initials: ReadonlySet<string>,
): ReadonlyArray<number> | null {
  if (initials.has(word)) return [word.length * WEIGHT_OF_SPELLED_LETTER];
  const one = word.replace(/['’]?s$/u, "");
  return initials.has(one) ? [one.length * WEIGHT_OF_SPELLED_LETTER, 1] : null;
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
