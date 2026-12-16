import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "../host/agent/system-sender";

/**
 * The name Traycer's own messages are shown under. Only the host itself (its
 * notices, a person's answer about a held call) and a server-written decision
 * on a screened message speak as Traycer, under
 * {@link TRAYCER_SYSTEM_SENDER_AGENT_ID}; presentation as Traycer follows that
 * id. No ordinary peer may carry the id or this name, so the id stays the
 * proof that a message is Traycer's. One rule for the host, which refuses a
 * peer speaking as Traycer and drops a Traycer-like title at admission, and
 * for every client that names a peer.
 */
export const TRAYCER_SYSTEM_SENDER_TITLE = "Traycer";

/** How a reader compares two names: case, spacing and invisible marks aside. */
function asRead(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/**
 * Whether a peer's sender id or address would read as Traycer's own, however
 * it is cased or padded.
 */
export function readsAsTraycerSenderId(id: string): boolean {
  return asRead(id) === TRAYCER_SYSTEM_SENDER_AGENT_ID;
}

/**
 * A peer's display name as anything shows it. A name that would read as
 * Traycer's (its name, or one naming its id) is dropped, so the peer is named
 * by its own id instead.
 */
export function peerSenderTitle(title: string | null): string | null {
  if (title === null) return null;
  const read = asRead(title);
  return read === asRead(TRAYCER_SYSTEM_SENDER_TITLE) ||
    read.includes(TRAYCER_SYSTEM_SENDER_AGENT_ID)
    ? null
    : title;
}
