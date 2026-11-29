import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";

const FEED_SUBSCRIBE = "host.notifications.feed.subscribe";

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
 * Each record holds the host's negotiated `feed.subscribe` version at the
 * refusal. Both transports publish that version at every handshake
 * (`negotiated-stream-version-registry.ts`). While it stands, the host is not
 * asked again. Once a handshake records another version, the host is asked
 * once more. A changed identity has no record. Nothing here runs on a timer,
 * and nothing is kept past the app session.
 */
const refusedAtByIdentity = new Map<string, SchemaVersion | null>();
const listeners = new Set<() => void>();

export function noteOriginStreamNotServed(
  identity: string,
  hostId: string,
): void {
  refusedAtByIdentity.set(
    identity,
    getNegotiatedStreamMethodVersion(hostId, FEED_SUBSCRIBE),
  );
  for (const listener of Array.from(listeners)) listener();
}

export function isOriginStreamNotServed(
  identity: string,
  hostId: string,
): boolean {
  if (!refusedAtByIdentity.has(identity)) return false;
  const refusedAt = refusedAtByIdentity.get(identity) ?? null;
  const negotiated = getNegotiatedStreamMethodVersion(hostId, FEED_SUBSCRIBE);
  if (refusedAt === null || negotiated === null) {
    return refusedAt === negotiated;
  }
  return (
    refusedAt.major === negotiated.major && refusedAt.minor === negotiated.minor
  );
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
  refusedAtByIdentity.clear();
}
