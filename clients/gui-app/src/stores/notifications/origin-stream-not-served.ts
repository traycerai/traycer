import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  getNegotiatedStreamMethodVersion,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";

const FEED_SUBSCRIBE = "host.notifications.feed.subscribe";

interface Refusal {
  readonly hostId: string;
  /** The host's negotiated `feed.subscribe` version when it refused. */
  readonly refusedAt: SchemaVersion | null;
}

/**
 * The hosts that closed this client's other-origin copy-delta stream with
 * `STREAM_METHOD_NOT_FOUND`. A team computer answers that way: it does not
 * serve this person's notification streams.
 *
 * Keyed by the stable transport identity the stream binds
 * (`remoteAwareOwnerIdentity`: host, account and endpoint), not by the stream
 * client. A client goes when its last surface releases it, as another
 * origin's does when an outage ends. The identity outlives it, so the next
 * outage does not ask again.
 *
 * A refusal stands while the host's negotiated `feed.subscribe` version
 * stays the one it refused at. Both transports publish that version at every
 * handshake (`negotiated-stream-version-registry.ts`), from whichever client
 * made it. The first handshake that records another version retires the
 * refusal, and a later return to the old version does not bring it back.
 * A handshake that records the same version keeps it. A changed identity has
 * no refusal. Nothing here runs on a timer, and nothing is kept past the app
 * session.
 */
const refusalsByIdentity = new Map<string, Refusal>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of Array.from(listeners)) listener();
}

function sameVersion(
  left: SchemaVersion | null,
  right: SchemaVersion | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.major === right.major && left.minor === right.minor;
}

// For the life of the app: a refusal must be retired however many outages
// pass before anything reads it.
subscribeNegotiatedStreamVersions((hostId) => {
  const negotiated = getNegotiatedStreamMethodVersion(hostId, FEED_SUBSCRIBE);
  let retired = false;
  for (const [identity, refusal] of refusalsByIdentity) {
    if (
      refusal.hostId === hostId &&
      !sameVersion(refusal.refusedAt, negotiated)
    ) {
      refusalsByIdentity.delete(identity);
      retired = true;
    }
  }
  if (retired) notify();
});

export function noteOriginStreamNotServed(
  identity: string,
  hostId: string,
): void {
  refusalsByIdentity.set(identity, {
    hostId,
    refusedAt: getNegotiatedStreamMethodVersion(hostId, FEED_SUBSCRIBE),
  });
  notify();
}

export function isOriginStreamNotServed(identity: string): boolean {
  return refusalsByIdentity.has(identity);
}

export function subscribeOriginStreamNotServed(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test seam: forgets every refusal. */
export function __resetOriginStreamNotServedForTests(): void {
  refusalsByIdentity.clear();
}
