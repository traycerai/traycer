import { hasSpokenWords } from "./said-words";
import { spokenInteger } from "./spoken-numbers";

/**
 * How far the voice has read a text it was handed, told from its transcript:
 * the place, which goes through the text one word after the next. Only the word
 * at the place moves it on. What the voice says beside the text ("dash" for "-")
 * is passed over, but no word of the text is: one read or transcribed another
 * way keeps the place before it, so the place is never past what was not said.
 */
export interface TextReading {
  /** Hears the next piece of the transcript, which may end inside a word. */
  readonly hear: (piece: string) => void;
  /** How many of the text's words were read, as {@link countSpokenWords} counts them. */
  readonly wordsRead: () => number;
  /** Whether the text was read through, to its last word. */
  readonly isOver: () => boolean;
}

/** The words read before it, and those of the number at it that were said. */
interface Place {
  readonly read: number;
  readonly ofNumber: number;
}

export function createTextReading(text: string): TextReading {
  const words = spokenWords(text);
  let place: Place = { read: 0, ofNumber: 0 };
  /** The word the transcript ends in, which its next piece may go on with. */
  let unfinished = "";

  const after = ({ read, ofNumber }: Place, said: string): Place => {
    if (read === words.length) return { read, ofNumber };
    const next: Place = { read: read + 1, ofNumber: 0 };
    if (canonicalWord(said) === words[read]) return next;
    const number = numberWords(words[read]);
    if (said !== number[ofNumber]) return { read, ofNumber: 0 };
    return ofNumber + 1 === number.length
      ? next
      : { read, ofNumber: ofNumber + 1 };
  };

  const wordsRead = (): number => after(place, unfinished).read;

  return {
    hear: (piece) => {
      const heard = normalizeReadingText(unfinished + piece);
      const said = wordTokens(heard);
      // Keep an unfinished token even if it needs the next delta to contain a word.
      unfinished = /[\p{L}\p{M}\p{N}]$/u.test(heard) ? (said.pop() ?? "") : "";
      place = said.filter(hasSpokenWords).reduce(after, place);
    },
    wordsRead,
    // A text of no words has nothing to follow.
    isOver: () => words.length > 0 && wordsRead() === words.length,
  };
}

/** The words a number of one or two digits is read in; none for anything else. */
function numberWords(word: string): ReadonlyArray<string> {
  return /^\d{1,2}$/u.test(word)
    ? spokenInteger(Number(word))[0].split("-")
    : [];
}

/** The scripts written without spaces: each of their characters is a word here. */
const UNSPACED =
  "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}";
const SPOKEN_WORD_RE = new RegExp(
  `[${UNSPACED}]\\p{M}*|(?:(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}])+`,
  "gu",
);

/** Spellings the transcriber chooses between for one word. */
const WORD_ALIASES: ReadonlyMap<string, string> = new Map([["ok", "okay"]]);

export function canonicalWord(word: string): string {
  return WORD_ALIASES.get(word) ?? word;
}

export function countSpokenWords(text: string): number {
  return spokenWords(text).length;
}

/** The words of a text, as the voice says them one after the next. */
export function spokenWords(text: string): string[] {
  return wordTokens(normalizeReadingText(text))
    .filter(hasSpokenWords)
    .map(canonicalWord);
}

function wordTokens(text: string): string[] {
  return text.match(SPOKEN_WORD_RE) ?? [];
}

/**
 * An accent can be written in its letter or after it. Apostrophes, variation
 * selectors and keycap marks add nothing to a word.
 */
function normalizeReadingText(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/['’]|\uFE0E|\uFE0F|\u20E3/gu, "");
}
