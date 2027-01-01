/**
 * Diagnostic only: the boundaries of one connect to a computer through the
 * relay, for the app that wants to time them. The transport only names the
 * boundary. The observer reads its own clock and writes its own log.
 * The session is an opaque
 * key for overlapping connections to the same computer.
 *
 * `dial` starts an attempt, `grant-post`/`grant-answer` bracket the relay
 * pass mint through its caller's await, `adopt`/`adopted` the save of the token it brought, `socket`
 * and `attached` the relay leg, `parked` a wait for an absent computer,
 * `opening` the end of the end-to-end handshake, `ready` the accepted open,
 * `closed` the session's end. Stream ids only match handoffs to replies in memory.
 */
export type RemoteDialStep =
  | "dial"
  | "grant-post"
  | "grant-answer"
  | "adopt"
  | "adopted"
  | "socket"
  | "attached"
  | "parked"
  | "opening"
  | "ready"
  | "closed";

export type RemoteTraffic = "request" | "subscribe" | "answer";

export interface RemoteDialObserver {
  step(session: object, hostId: string, step: RemoteDialStep): void;
  traffic(
    session: object,
    hostId: string,
    kind: RemoteTraffic,
    streamId: number,
  ): void;
}

// Module state, as `observeOpenStreams` is: no session option to thread through.
let observer: RemoteDialObserver | null = null;

export function observeRemoteDials(next: RemoteDialObserver | null): void {
  observer = next;
}

export function noteRemoteDial(
  session: object,
  hostId: string,
  step: RemoteDialStep,
): void {
  observer?.step(session, hostId, step);
}

export function noteRemoteTraffic(
  session: object,
  hostId: string,
  kind: RemoteTraffic,
  streamId: number,
): void {
  observer?.traffic(session, hostId, kind, streamId);
}
