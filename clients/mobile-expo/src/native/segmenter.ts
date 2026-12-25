/**
 * The part of `Intl.Segmenter` the shared `@/…` modules use, for an engine
 * that has none: grapheme clusters, and words split at anything that is not a
 * letter, a mark, a digit or an apostrophe inside a word.
 */
export interface TextSegment {
  readonly segment: string;
  readonly index: number;
  readonly input: string;
  readonly isWordLike: boolean | undefined;
}

export interface TextSegments extends Iterable<TextSegment> {
  containing(index: number): TextSegment | undefined;
}

type Granularity = "grapheme" | "word";

// Thai and Lao have one vowel each that counts as a letter and still belongs to
// the letter before it.
const EXTENDS =
  "\\p{M}\\u0e33\\u0eb3\\u200c\\u{1f3fb}-\\u{1f3ff}\\u{e0020}-\\u{e007f}";
const EXTEND = `[${EXTENDS}]`;
const EXTEND_OR_JOINER = `[${EXTENDS}\\u200d]`;
// Indic and Khmer consonants with a virama between them are drawn as one letter.
const CONSONANT =
  "[\\u0915-\\u0939\\u0958-\\u095f\\u0978-\\u097f\\u0995-\\u09b9\\u09dc-\\u09df\\u09f0\\u09f1\\u0a95-\\u0ab9\\u0af9\\u0b15-\\u0b39\\u0b5c-\\u0b5f\\u0b71\\u0c15-\\u0c39\\u0c58-\\u0c5a\\u0d15-\\u0d3a\\u1780-\\u17b3]";
const VIRAMA = "[\\u094d\\u09cd\\u0acd\\u0b4d\\u0c4d\\u0d4d\\u17d2]";
const JOINING = "[\\p{Mn}\\u200d]*";
const PICTOGRAPH = "\\p{Extended_Pictographic}";
const GRAPHEME = [
  "\\r\\n",
  "[\\r\\n]",
  `\\p{Regional_Indicator}{2}${EXTEND_OR_JOINER}*`,
  `${PICTOGRAPH}${EXTEND}*(?:\\u200d${PICTOGRAPH}${EXTEND}*)*${EXTEND_OR_JOINER}*`,
  `[\\u1100-\\u115f]+[\\uac00-\\ud7a3]?[\\u1160-\\u11ff]*${EXTEND_OR_JOINER}*`,
  `[\\uac00-\\ud7a3][\\u1160-\\u11ff]*${EXTEND_OR_JOINER}*`,
  `${CONSONANT}(?:${JOINING}${VIRAMA}${JOINING}${CONSONANT})*${EXTEND_OR_JOINER}*`,
  `[^]${EXTEND_OR_JOINER}*`,
].join("|");
const WORD_CHARACTER = "[\\p{L}\\p{N}\\p{M}_]";
const WORD = `${WORD_CHARACTER}+(?:['’.]${WORD_CHARACTER}+)*|${GRAPHEME}`;

const wordLike = new RegExp(`^${WORD_CHARACTER}`, "u");

/** Two printable ASCII characters never share a cluster. */
function isPlain(code: number): boolean {
  return code >= 0x20 && code <= 0x7e;
}

function clusterSearchStart(text: string, index: number): number {
  let start = index;
  while (
    start > 0 &&
    !(isPlain(text.charCodeAt(start)) && isPlain(text.charCodeAt(start - 1)))
  ) {
    start -= 1;
  }
  return start;
}

function* segmentsFrom(
  text: string,
  granularity: Granularity,
  start: number,
): Generator<TextSegment> {
  const pattern = new RegExp(granularity === "word" ? WORD : GRAPHEME, "gu");
  pattern.lastIndex = start;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const segment = match[0];
    yield {
      segment,
      index: match.index,
      input: text,
      isWordLike: granularity === "word" ? wordLike.test(segment) : undefined,
    };
  }
}

export class Segmenter {
  private readonly granularity: Granularity;

  constructor(
    _locale: string | readonly string[] | undefined,
    options: { readonly granularity: Granularity },
  ) {
    this.granularity = options.granularity;
  }

  segment(text: string): TextSegments {
    const { granularity } = this;
    return {
      [Symbol.iterator]: () => segmentsFrom(text, granularity, 0),
      containing(index) {
        if (index < 0 || index >= text.length) return undefined;
        const start =
          granularity === "word" ? 0 : clusterSearchStart(text, index);
        for (const found of segmentsFrom(text, granularity, start)) {
          if (index < found.index + found.segment.length) return found;
        }
        return undefined;
      },
    };
  }
}
