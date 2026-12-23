import { createHash } from "node:crypto";

/**
 * Which copy of a cookie a removal ended: the first 16 bytes of the SHA-256
 * of its value, base64url. The desktop takes it from the removal event's own
 * cookie and the home from the copy it holds under the same key, so both ends
 * call this one function (`browserRemovedCookieKeySchema`).
 *
 * The value, not a creation time: a seed sets a new creation time on the
 * cookie it writes, while the value is the same on every machine that holds
 * that session.
 *
 * Node only (desktop main and the host); nothing in a renderer needs it. The
 * digest identifies a session, so it is logged at DEBUG at most, as the value
 * is.
 */
export function browserCookieValueDigest(value: string): string {
  return createHash("sha256")
    .update(value, "utf8")
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}
