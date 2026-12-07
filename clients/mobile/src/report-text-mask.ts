/**
 * The only form free text in a phone report leaves in: an error's message, a
 * console line in the trail. Built from an ALLOW-list of span shapes, never a
 * list of what to remove - every list of identifier shapes has missed one, and
 * the miss is sent.
 *
 * In order:
 * 1. The text is cut to a fixed length at a whitespace boundary, dropping the
 *    span the limit falls inside, so nothing below runs on an unbounded input
 *    and no half-span (the start of an email) is left looking like a word.
 *    A quote left open by the cut is dropped from its opening mark on: the
 *    redaction below only recognises a quoted credential whole, and would
 *    leave the words of a cut-open passphrase looking like ordinary text.
 * 2. The shared credential and home-folder redaction runs on what is left.
 * 3. The text is split on whitespace, and a span is kept only if it is a word
 *    (letters in any script, with at most inner apostrophes or hyphens) or a
 *    number of one to three digits, either with sentence punctuation around
 *    it. Every other span is replaced whole: anything with a digit, slash,
 *    colon, `@`, underscore, dot or other separator inside it.
 * 4. The result keeps the same length budget, the cut marker included, whole
 *    spans at a time: a placeholder can be longer than the span it replaces.
 * 5. The whole pass repeats until it changes nothing, because text is masked
 *    twice - at record time and again on the way out - and must come out the
 *    same. The shared redaction does not always take a credential field whole
 *    in one call (`Cookie: $ | summary` keeps `summary` for the next call),
 *    and a pass only ever replaces or drops, so it settles in one or two.
 *
 * What passes, on purpose: ordinary words, including a name or a slug that is
 * an ordinary word. Phone only; the desktop sends its reports through the
 * shared scrub alone.
 */
import { scrubClientText } from "@traycer-clients/shared/platform/sentry-scrub";

/** What a value becomes when nothing of it can be kept. */
export const REDACTED = "<redacted>";
const CUT = "<cut>";
const CUT_SUFFIX = ` ${CUT}`;
/** Passes allowed before a text that still changes is replaced whole. */
const MAX_PASSES = 4;

/**
 * Kept under the 2,048 characters the SDK cuts a breadcrumb message to after
 * `beforeBreadcrumb`, marker included, so that cut never lands inside a span
 * and record time and send time see the same text.
 */
const MAX_TEXT_LENGTH = 2_000;

/** Whitespace runs, captured so a split keeps them at its odd indexes. */
const WHITESPACE_RUN = /(\s+)/u;
const WHITESPACE = /\s/u;
const ALLOWED_SPAN =
  /^[(["'“‘«¿¡]*(?:\p{L}[\p{L}\p{M}]*(?:['’-][\p{L}\p{M}]+)*|\d{1,3})[)\]"'”’».,;:!?…]*$/u;

/**
 * The origin a URL names, or `<redacted>` when it names none: a relative URL,
 * a value that is not a URL, or one with no host (`data:`, `file:`). For the
 * trail's URL fields and stack frames' files only; a URL in free text
 * is a span like any other.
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

/** `text` as it may leave the phone; see the module comment. */
export function maskReportText(text: string): string {
  let masked = maskOnce(text);
  for (let pass = 1; pass < MAX_PASSES; pass += 1) {
    const again = maskOnce(masked);
    if (again === masked) return masked;
    masked = again;
  }
  // Never seen, and still safe: the marker is a text no pass changes.
  return REDACTED;
}

function maskOnce(text: string): string {
  const input = withinBudget(text);
  // Spans at even indexes, the whitespace before each at the odd index ahead
  // of it.
  const parts = scrubClientText(input).split(WHITESPACE_RUN);
  const pieces: string[] = [];
  let length = 0;
  let cut = input.length < text.length;
  for (let index = 0; index < parts.length; index += 2) {
    const span = parts[index] ?? "";
    const piece = `${parts[index - 1] ?? ""}${isAllowedSpan(span) ? span : REDACTED}`;
    if (length + piece.length > MAX_TEXT_LENGTH) {
      cut = true;
      break;
    }
    pieces.push(piece);
    length += piece.length;
  }
  if (!cut) return pieces.join("");
  // The marker counts against the budget too; whole spans make room for it.
  while (length + CUT_SUFFIX.length > MAX_TEXT_LENGTH) {
    const dropped = pieces.pop();
    if (dropped === undefined) break;
    length -= dropped.length;
  }
  const kept = pieces.join("").trimEnd();
  return kept.length === 0 ? CUT : `${kept}${CUT_SUFFIX}`;
}

/**
 * `text` up to the budget, ending at a whitespace boundary and before any
 * quote the cut leaves open.
 */
function withinBudget(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) return text;
  let end = MAX_TEXT_LENGTH;
  while (end > 0 && !WHITESPACE.test(text.charAt(end))) end -= 1;
  const kept = text.slice(0, end);
  const openQuote = openQuoteStart(kept);
  return (openQuote < 0 ? kept : kept.slice(0, openQuote)).trimEnd();
}

/** Each quoting mark with the mark that closes it. */
const CLOSING_QUOTES: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
  ["“", "”"],
  ["‘", "’"],
  ["«", "»"],
]);
const LETTER = /\p{L}/u;

/** Where a quote that `text` opens and never closes starts, or -1. */
function openQuoteStart(text: string): number {
  let start = -1;
  let closing = "";
  for (let index = 0; index < text.length; index += 1) {
    const mark = text.charAt(index);
    if (isApostrophe(text, index)) continue;
    if (start >= 0) {
      if (mark === closing) start = -1;
      continue;
    }
    const closes = CLOSING_QUOTES.get(mark);
    if (closes !== undefined) {
      start = index;
      closing = closes;
    }
  }
  return start;
}

/** `'` or `’` between two letters is part of a word (`don't`), not a quote. */
function isApostrophe(text: string, index: number): boolean {
  const mark = text.charAt(index);
  return (
    (mark === "'" || mark === "’") &&
    LETTER.test(text.charAt(index - 1)) &&
    LETTER.test(text.charAt(index + 1))
  );
}

/** The markers this module writes stay as they are, so masking twice is masking once. */
function isAllowedSpan(span: string): boolean {
  return (
    span.length === 0 ||
    span === REDACTED ||
    span === CUT ||
    ALLOWED_SPAN.test(span)
  );
}
