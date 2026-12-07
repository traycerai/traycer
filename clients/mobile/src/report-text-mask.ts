/**
 * Masks whatever in a phone report's free text could point at an account: the
 * message of an error, a console line in the trail. By SHAPE, never by a list
 * of the id formats known today - a list is out of date the day a new id
 * appears, and the miss would send it. Over-masking an ordinary word only
 * costs a little readability.
 *
 * The text is cut to a fixed length first, so nothing below runs on an
 * unbounded input, and is then read a whitespace-separated word at a time:
 *
 * - A word with `://` in it becomes `<url>`, and one with `@` inside it,
 *   in any script, `<email>`.
 * - Inside a word, two or more tokens joined by dots become `<host>`: a host
 *   name, an address, or a dotted path a host name cannot be told from.
 * - Any other token with a digit in it becomes `<id>`, except a number of one
 *   to three digits standing alone (a status code, a small count), as does a
 *   UUID or a `word_` prefix followed by an id-like run.
 *
 * What passes, on purpose: ordinary words, including a name or a slug that is
 * an ordinary word. Phone only; the desktop sends its reports through the
 * shared scrub alone.
 */

/** What a value becomes when nothing of it can be kept. */
export const REDACTED = "<redacted>";
const EMAIL = "<email>";
const ID = "<id>";
const URL_MASK = "<url>";
const HOST = "<host>";

const MAX_TEXT_LENGTH = 4_000;
const CUT_MARKER = " <cut>";

// Splits keep their separators (capturing groups): words or tokens at even
// indexes, what separates them at odd ones.
const WHITESPACE_RUN = /(\s+)/u;
const SEPARATOR_RUN = /([^\p{L}\p{N}_-]+)/u;
const DIGIT = /\p{Nd}/u;
const SMALL_NUMBER = /^\d{1,3}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// No `_` in the run, so a snake_case word is not taken for one.
const PREFIXED_ID = /^[A-Za-z]+_[A-Za-z0-9-]{12,}$/u;

/**
 * The origin a URL names, or `<redacted>` when it names none: a relative URL,
 * a value that is not a URL, or one with no host (`data:`, `file:`). For the
 * trail's URL fields only; a URL in free text is masked whole.
 */
export function originOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return REDACTED;
  }
  // A `blob:` URL answers with the origin of the page that made it.
  if (url.origin !== "null") return url.origin;
  // "null" for a custom scheme such as iOS's `capacitor:`, which still names
  // its host.
  return url.host.length > 0 ? `${url.protocol}//${url.host}` : REDACTED;
}

/** `text` with every account-shaped part masked; see the module comment. */
export function maskIdentifyingText(text: string): string {
  const bounded =
    text.length > MAX_TEXT_LENGTH
      ? `${text.slice(0, MAX_TEXT_LENGTH)}${CUT_MARKER}`
      : text;
  return bounded
    .split(WHITESPACE_RUN)
    .map((part, index) => (index % 2 === 0 ? maskWord(part) : part))
    .join("");
}

function maskWord(word: string): string {
  if (word.includes("://")) return URL_MASK;
  if (word.slice(1, -1).includes("@")) return EMAIL;
  const parts = word.split(SEPARATOR_RUN);
  let masked = "";
  let start = 0;
  while (start < parts.length) {
    const end = endOfDottedRun(parts, start);
    masked += end > start ? HOST : maskToken(parts[start] ?? "");
    masked += parts[end + 1] ?? "";
    start = end + 2;
  }
  return masked;
}

/**
 * The index of the last token in the run of tokens joined by single dots that
 * starts at `start`: `start` itself when no dot follows it.
 */
function endOfDottedRun(parts: readonly string[], start: number): number {
  let end = start;
  while (
    parts[end] !== "" &&
    parts[end + 1] === "." &&
    (parts[end + 2] ?? "") !== ""
  ) {
    end += 2;
  }
  return end;
}

function maskToken(token: string): string {
  if (SMALL_NUMBER.test(token)) return token;
  if (DIGIT.test(token) || UUID.test(token) || PREFIXED_ID.test(token)) {
    return ID;
  }
  return token;
}
