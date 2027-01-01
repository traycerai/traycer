/**
 * Request header: the record majors the caller can parse, highest wins, e.g.
 * `1,2,3`. Absent, empty or malformed means major 1 - negotiation is an
 * assertion about compatibility, not a credential, so a bad value degrades
 * to the safe shape instead of failing a sign-in.
 */
export const USER_RECORD_MAJORS_REQUEST_HEADER = "x-traycer-user-record-majors";

/**
 * Response header: the `major.minor` this response was serialized at, e.g.
 * `3.0`. Set on every versioned send, including the frozen route, so a
 * client never has to infer the shape from the URL it happened to call.
 */
export const USER_RECORD_VERSION_RESPONSE_HEADER =
  "x-traycer-user-record-version";

/** A response identifies a single major.minor. A prefix alone cannot identify a decoder. */
export function servedRecordMajor(header: string | null): number | null {
  const match = /^(\d{1,4})\.(\d{1,6})$/u.exec(header?.trim() ?? "");
  return match === null ? null : Number(match[1]);
}
