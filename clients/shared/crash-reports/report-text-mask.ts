/**
 * Free text in a report from the phone or the website - an error's message, a
 * console line in the trail - as it may leave the page. The bar: the wording stays as written,
 * code names, file names, URLs, numbers, versions and internal ids included,
 * because that is what makes a report worth reading. An email address and a
 * credential never leave.
 *
 * In order:
 * 1. The text is cut to a fixed length at a whitespace boundary - a bound on
 *    the work below, not a privacy rule - dropping the word the limit falls
 *    inside. A quote the cut leaves open is dropped from its opening mark on:
 *    the shared redaction recognises a quoted credential only whole, and
 *    would leave the rest of a cut-open passphrase as ordinary text.
 * 2. The shared credential and home-folder redaction runs, as on the
 *    desktop; it also takes credentials out of a URL's query.
 * 3. Every email address, in any script, becomes `<email>` (`maskEmails`).
 * 4. The result keeps the same length budget, the cut marker included, whole
 *    words at a time, and the whole pass repeats until it changes nothing:
 *    text is masked at record time and again on the way out and must come out
 *    the same, and the shared redaction does not always take a credential
 *    field whole in one call (`Cookie: $ | summary` keeps `summary` for the
 *    next call).
 *
 * The desktop sends its reports through the shared scrub alone.
 */
import { scrubClientText } from "@traycer-clients/shared/platform/sentry-scrub";

/** What a value becomes when nothing of it can be kept. */
export const REDACTED = "<redacted>";
const EMAIL = "<email>";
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
// An email address in any script: from each `@` or full-width `＠`, the
// longest run of local-part characters to the left and of domain characters
// and label stops - the ASCII, full-width and ideographic ones some scripts
// use - to the right. The local part stops at a URL's delimiters (`/ ? & = #
// :`), so an address in a query value is masked and the URL before it kept.
const LOCAL_PART_BEFORE_AT = /[\p{L}\p{M}\p{N}._%+!$'*^`{|}~-]{1,64}$/u;
const DOMAIN_AFTER_AT = /^[\p{L}\p{M}\p{N}\-.．。｡]{1,255}/u;
const LABEL_STOP = /[.．。｡]/u;
const AT_SIGNS = /[@＠]/gu;

/**
 * The origin a URL names, or `<redacted>` when it names none: a relative URL,
 * a value that is not a URL, or one with no host (`data:`, `file:`). For the
 * trail's URL fields and stack frames' files only; a URL in free text keeps
 * its wording.
 */
export function originOf(value: string | URL): string {
  let url: URL;
  try {
    url = typeof value === "string" ? new URL(value) : value;
  } catch {
    return REDACTED;
  }
  // A `blob:` URL answers with the origin of the page that made it.
  if (url.origin !== "null") return url.origin;
  // "null" for a custom scheme such as iOS's `capacitor:`, which still names
  // its host.
  return url.host.length > 0 ? `${url.protocol}//${url.host}` : REDACTED;
}

/** `text` as it may leave the page; see the module comment. */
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
  const parts = maskEmails(scrubClientText(input)).split(WHITESPACE_RUN);
  const pieces: string[] = [];
  let length = 0;
  let cut = input.length < text.length;
  for (let index = 0; index < parts.length; index += 2) {
    const piece = `${parts[index - 1] ?? ""}${parts[index] ?? ""}`;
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

/**
 * `text` with every email address replaced by `<email>`. An address is a
 * local part (up to 64 characters, or a quoted one) before an `@`, and after
 * it two or more domain labels (up to 255 characters) whose last is at least
 * two characters long and holds a letter. The domain is taken whole before it
 * is judged, so a version such as `@tanstack/router-core@1.171.15` - its last
 * label all digits - is left alone, as is `@handle`, which has no local part.
 */
function maskEmails(text: string): string {
  let masked = "";
  let copiedUpTo = 0;
  for (const at of text.matchAll(AT_SIGNS)) {
    const index = at.index;
    if (index < copiedUpTo) continue;
    const localStart = localPartStart(text, index, copiedUpTo);
    const domain = emailDomainAt(text, index + 1);
    if (localStart < 0 || domain === 0) continue;
    masked += `${text.slice(copiedUpTo, localStart)}${EMAIL}`;
    copiedUpTo = index + 1 + domain;
  }
  return `${masked}${text.slice(copiedUpTo)}`;
}

/**
 * Where the local part ending at the `@` at `at` starts - no earlier than
 * `from` - or -1 when there is none. A quoted local part (`"alice smith"@…`)
 * runs back to its opening quote.
 */
function localPartStart(text: string, at: number, from: number): number {
  const windowStart = Math.max(from, at - 66);
  if (text.charAt(at - 1) === '"') {
    const open = text.slice(windowStart, at - 1).lastIndexOf('"');
    return open < 0 ? -1 : windowStart + open;
  }
  const local = LOCAL_PART_BEFORE_AT.exec(
    text.slice(Math.max(from, at - 64), at),
  );
  return local === null ? -1 : at - local[0].length;
}

/**
 * The length of an address's domain starting at `start`, without a trailing
 * stop that ends the sentence, or 0 when what follows is not one.
 */
function emailDomainAt(text: string, start: number): number {
  const run = DOMAIN_AFTER_AT.exec(text.slice(start, start + 255))?.[0] ?? "";
  let domain = run;
  while (
    domain.length > 0 &&
    LABEL_STOP.test(domain.charAt(domain.length - 1))
  ) {
    domain = domain.slice(0, -1);
  }
  const labels = domain.split(LABEL_STOP);
  const last = labels.at(-1) ?? "";
  return labels.length >= 2 &&
    labels.every((label) => label.length > 0) &&
    [...last].length >= 2 &&
    LETTER.test(last)
    ? domain.length
    : 0;
}
