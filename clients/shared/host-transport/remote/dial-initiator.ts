/**
 * Who asked for the dial that a shared remote session is attempting.
 *
 * The session is cached on its first acquirer, so the value is read when a
 * failure is logged, not frozen at construction. A later, more specific
 * note replaces an earlier one. Tokens are a fixed set so a user or account
 * id cannot be written here.
 */

export const DIAL_INITIATORS = [
  "unspecified",
  "explicit-open",
  "other-origin-copy-delta",
  "host-stream",
  "host-messenger",
  "pool",
] as const;

export type DialInitiator = (typeof DIAL_INITIATORS)[number];

const noted = new Map<string, DialInitiator>();

export function noteDialInitiator(
  hostId: string,
  initiator: DialInitiator,
): void {
  noted.set(hostId, initiator);
}

export function readDialInitiator(hostId: string): DialInitiator {
  return noted.get(hostId) ?? "unspecified";
}

export function resetDialInitiatorsForTests(): void {
  noted.clear();
}
