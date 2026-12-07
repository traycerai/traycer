/**
 * Masks whatever in a phone report's free text could point at an account: the
 * message of an error, a console line in the trail. By SHAPE, never by a list
 * of the id formats known today - a list is out of date the day a new id
 * appears, and the miss would send it. Over-masking an ordinary word only
 * costs a little readability.
 *
 * - A URL keeps its origin, as a trail URL does (`originOf`).
 * - An email becomes `<email>`.
 * - A token becomes `<id>` when it is a UUID; a `word_` prefix followed by a
 *   run with a digit or a run of 12 characters or more; 10 characters or more
 *   that mix letters and digits; or 6 digits or more, which takes the
 *   6-digit sign-in code along with ordinary sizes and times.
 *
 * Phone only. The desktop sends its reports through the shared scrub alone.
 */

/** What a URL becomes when it names no origin to keep. */
export const NO_ORIGIN = "<redacted>";
const EMAIL = "<email>";
const ID = "<id>";

const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>()]+/gi;
const EMAIL_IN_TEXT =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const TOKEN = /[A-Za-z0-9_-]+/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED_ID = /^[A-Za-z]+_(?:[A-Za-z0-9_-]*\d|[A-Za-z0-9_-]{12,})/;
const LETTER = /[A-Za-z]/;
const DIGIT = /\d/;
const LONG_NUMBER = /^\d{6,}$/;

/**
 * The origin a URL names, or `<redacted>` when it names none: a relative URL,
 * a value that is not a URL, or one with no host (`data:`, `file:`).
 */
export function originOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return NO_ORIGIN;
  }
  // A `blob:` URL answers with the origin of the page that made it.
  if (url.origin !== "null") return url.origin;
  // "null" for a custom scheme such as iOS's `capacitor:`, which still names
  // its host.
  return url.host.length > 0 ? `${url.protocol}//${url.host}` : NO_ORIGIN;
}

/** `text` with every account-shaped part masked; see the module comment. */
export function maskIdentifyingText(text: string): string {
  return text
    .replace(URL_IN_TEXT, originOf)
    .replace(EMAIL_IN_TEXT, EMAIL)
    .replace(TOKEN, maskToken);
}

function maskToken(token: string): string {
  if (UUID.test(token) || PREFIXED_ID.test(token) || LONG_NUMBER.test(token)) {
    return ID;
  }
  if (token.length >= 10 && LETTER.test(token) && DIGIT.test(token)) {
    return ID;
  }
  return token;
}
