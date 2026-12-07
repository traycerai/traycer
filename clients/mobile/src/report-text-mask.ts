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
 * 2. The shared credential and home-folder redaction runs on what is left.
 * 3. The text is split on whitespace, and a span is kept only if it is a word
 *    (letters in any script, with at most inner apostrophes or hyphens) or a
 *    number of one to three digits, either with sentence punctuation around
 *    it. Every other span is replaced whole: anything with a digit, slash,
 *    colon, `@`, underscore, dot or other separator inside it.
 *
 * What passes, on purpose: ordinary words, including a name or a slug that is
 * an ordinary word. Phone only; the desktop sends its reports through the
 * shared scrub alone.
 */
import { scrubClientText } from "@traycer-clients/shared/platform/sentry-scrub";

/** What a value becomes when nothing of it can be kept. */
export const REDACTED = "<redacted>";
const CUT = "<cut>";

const MAX_TEXT_LENGTH = 4_000;

/** Whitespace runs, captured so a split keeps them at its odd indexes. */
const WHITESPACE_RUN = /(\s+)/u;
const WHITESPACE = /\s/u;
const ALLOWED_SPAN =
  /^[(["'“‘«¿¡]*(?:\p{L}[\p{L}\p{M}]*(?:['’-][\p{L}\p{M}]+)*|\d{1,3})[)\]"'”’».,;:!?…]*$/u;

/**
 * The origin a URL names, or `<redacted>` when it names none: a relative URL,
 * a value that is not a URL, or one with no host (`data:`, `file:`). For the
 * trail's URL fields and the app's own bundle files only; a URL in free text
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
  return scrubClientText(capText(text))
    .split(WHITESPACE_RUN)
    .map((part, index) =>
      index % 2 === 1 || isAllowedSpan(part) ? part : REDACTED,
    )
    .join("");
}

function capText(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) return text;
  let end = MAX_TEXT_LENGTH;
  while (end > 0 && !WHITESPACE.test(text.charAt(end))) end -= 1;
  const kept = text.slice(0, end).trimEnd();
  return kept.length === 0 ? CUT : `${kept} ${CUT}`;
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
