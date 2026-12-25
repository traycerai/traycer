/**
 * How far the voice has read a text it was handed, told from its transcript:
 * to the place in the text whose words, from its start, are the fewest words
 * apart from what was said. Words count in their order, so an ending that also
 * stands earlier in the text proves nothing there, and one the voice spells out
 * ("dash" for "-") moves the place nowhere.
 */
export interface TextReading {
  /** Hears the next piece of the transcript, which may end inside a word. */
  readonly hear: (piece: string) => void;
  /** How many of its words the place read to has before it: 0 for a text not begun. */
  readonly place: () => number;
  /** Whether the text was read through: more than half its words, and its last. */
  readonly isOver: () => boolean;
}

export function createTextReading(text: string): TextReading {
  const words = spokenWords(text);
  /** For each length of the text's start, how many words apart it is from what was said. */
  let apart: ReadonlyArray<number> = [0, ...words.map((_, index) => index + 1)];
  /** The word the transcript ends in, which its next piece may go on with. */
  let unfinished = "";

  const afterWord = (said: string): ReadonlyArray<number> => {
    const next = [apart[0] + 1];
    words.forEach((word, index) => {
      const without = Math.min(apart[index + 1], next[index]) + 1;
      next.push(word === said ? Math.min(apart[index], without) : without);
    });
    return next;
  };

  const place = (): number => {
    const now = unfinished === "" ? apart : afterWord(unfinished);
    return now.indexOf(Math.min(...now));
  };

  return {
    hear: (piece) => {
      const heard = unfinished + piece;
      const said = spokenWords(heard);
      unfinished = /[\p{L}\p{M}\p{N}'’]$/u.test(heard)
        ? (said.pop() ?? "")
        : "";
      for (const word of said) apart = afterWord(word);
    },
    place,
    isOver: () => place() === words.length,
  };
}

/** The scripts written without spaces: each of their characters is a word here. */
const UNSPACED =
  "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}";
const UNSPACED_RE = new RegExp(`[${UNSPACED}]`, "u");
const SPOKEN_WORD_RE = new RegExp(
  `[${UNSPACED}]\\p{M}*|(?:(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}])+`,
  "gu",
);

export function isUnspaced(text: string): boolean {
  return UNSPACED_RE.test(text);
}

/** A text's words as they are compared: lowercased, with no apostrophe or dash. */
function spokenWords(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/['’]/gu, "")
      .match(SPOKEN_WORD_RE) ?? []
  );
}
