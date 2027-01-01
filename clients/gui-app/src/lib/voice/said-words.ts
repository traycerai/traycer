/** Whether the text contains a letter or number the voice can read. */
export function hasSpokenWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/** Scripts written without spaces, which do not show where a word ends. */
const UNSPACED_LETTER_RE =
  /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/gu;

/** A text whose every letter of such a script stands as a word of its own. */
function withLettersApart(text: string): string {
  return text.replace(UNSPACED_LETTER_RE, " $& ");
}

/**
 * Lower-case words with a space on each side, so a phrase matches whole words
 * only. A word loses the punctuation around it and a dash between words goes,
 * but every other sign stays: "C++" is not "C#", nor "R&D" "R/D".
 */
function spokenWords(text: string): string {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .split(/\s+/u)
    .map((word) =>
      word.replace(/^[#'"\p{Ps}\p{Pi}]+|[.,:!'"\p{Pe}\p{Pf}]+$/gu, ""),
    )
    .filter((word) => !/^\p{Pd}*$/u.test(word));
  return ` ${words.join(" ")} `;
}

/**
 * Whether the text is an unbroken run of the words said, whatever its case,
 * punctuation and spacing: "Monday's fine" says "Monday", but "can't" does not
 * say "can". A script written without spaces is compared letter by letter.
 * The answer route holds a text to the same rule, so the two never disagree
 * about one answer.
 */
export function wereSaid(said: string, text: string): boolean {
  return runOfWords(said).includes(runOfWords(text));
}

function runOfWords(text: string): string {
  return spokenWords(
    withLettersApart(
      text
        .normalize("NFKC")
        .replace(/[?;¿¡。、،؛؟۔।]|(?<=\p{L})\p{Pd}(?=\p{L})/gu, " ")
        .replace(/(?<=\p{L})['’](?=(?:s|d|ll)\b)/giu, " "),
    ),
  );
}
