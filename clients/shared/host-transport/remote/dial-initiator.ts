/**
 * Who asked for the dial that a shared remote session is attempting.
 *
 * The session is cached on its first acquirer, so the value is read when a
 * failure is logged, not frozen at construction. A later note replaces an
 * earlier one, and a note is cleared only by the owner that wrote it. A
 * read with no live note answers `unspecified`, and the trace falls back
 * to whichever builder is dialing now. Tokens are a fixed set so a user
 * or account id cannot be written here.
 */

import {
  ATTACH_ACK_TIMEOUT_MS,
  NOISE_HANDSHAKE_TIMEOUT_MS,
  RELAY_DIAL_TIMEOUT_MS,
  SESSION_OPEN_ACK_TIMEOUT_MS,
} from "@traycer/protocol/host-transport/remote/config";

export const DIAL_INITIATORS = [
  "unspecified",
  "explicit-open",
  "other-origin-copy-delta",
  "host-stream",
  "host-messenger",
  "pool",
] as const;

export type DialInitiator = (typeof DIAL_INITIATORS)[number];

/**
 * How long an `explicit-open` note still names a dial when the attempt
 * never reports that it settled. One attempt is a relay dial, the Noise
 * handshake, the attach ack and the session open ack, plus one more dial
 * timeout for the grant mint that precedes them.
 */
export const EXPLICIT_OPEN_DIAL_NOTE_MS =
  RELAY_DIAL_TIMEOUT_MS +
  NOISE_HANDSHAKE_TIMEOUT_MS +
  ATTACH_ACK_TIMEOUT_MS +
  SESSION_OPEN_ACK_TIMEOUT_MS +
  RELAY_DIAL_TIMEOUT_MS;

interface NotedDial {
  readonly initiator: DialInitiator;
  readonly notedAt: number;
}

const noted = new Map<string, NotedDial>();
let readNow: () => number = () => Date.now();

export function noteDialInitiator(
  hostId: string,
  initiator: DialInitiator,
): void {
  noted.set(hostId, { initiator, notedAt: readNow() });
}

/**
 * Drops `hostId`'s note only when `initiator` is still the one written.
 * A newer note from another owner stays.
 */
export function clearDialInitiator(
  hostId: string,
  initiator: DialInitiator,
): void {
  const current = noted.get(hostId);
  if (current === undefined || current.initiator !== initiator) return;
  noted.delete(hostId);
}

export function readDialInitiator(hostId: string): DialInitiator {
  const current = noted.get(hostId);
  if (current === undefined) return "unspecified";
  if (
    current.initiator === "explicit-open" &&
    readNow() - current.notedAt >= EXPLICIT_OPEN_DIAL_NOTE_MS
  ) {
    noted.delete(hostId);
    return "unspecified";
  }
  return current.initiator;
}

export function setDialInitiatorClockForTests(
  clock: (() => number) | null,
): void {
  readNow = clock ?? (() => Date.now());
}

export function resetDialInitiatorsForTests(): void {
  noted.clear();
  readNow = () => Date.now();
}
