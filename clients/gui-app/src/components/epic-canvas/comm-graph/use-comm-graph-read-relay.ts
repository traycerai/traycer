import { useCallback, useState } from "react";
import { useCommGraphRelayHostIds } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";

export interface CommGraphReadRelay {
  /** The host to read through, `null` while none can be asked. */
  readonly relayHostId: string | null;
  /** No host can relay the read, and the directory has said so. */
  readonly missing: boolean;
  /** Every host that could relay the read has failed it. */
  readonly failed: boolean;
  /** Reports that `relayHostId` failed, which moves the read to the next. */
  readonly reject: () => void;
  /** Asks every host again, from the first. */
  readonly retry: () => void;
}

const NONE_REJECTED: ReadonlyMap<string, string> = new Map();

/**
 * The host a reader of cloud history asks: the first of the feed's relays that
 * has not failed it.
 *
 * Each host is asked once. One that failed is asked again when what it is
 * dialed by changes (it came back, or was updated) or on `retry`, so a cloud
 * that cannot be reached ends in `failed` instead of a loop.
 */
export function useCommGraphReadRelay(
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphReadRelay {
  const { relayHostIds, relayReadinessKeys, directory } =
    useCommGraphRelayHostIds(hostIds, tabHostId);
  const [rejected, setRejected] = useState(NONE_REJECTED);
  const relayHostId =
    relayHostIds.find(
      (hostId) => rejected.get(hostId) !== relayReadinessKeys.get(hostId),
    ) ?? null;
  // Bound to what the host is dialed by now, so a read that fails after the
  // host has come back does not count against it.
  const readinessKey =
    relayHostId === null ? undefined : relayReadinessKeys.get(relayHostId);
  const reject = useCallback(() => {
    if (relayHostId === null || readinessKey === undefined) return;
    setRejected((current) => new Map(current).set(relayHostId, readinessKey));
  }, [readinessKey, relayHostId]);
  const retry = useCallback(() => {
    setRejected(NONE_REJECTED);
  }, []);
  return {
    relayHostId,
    missing: directory !== undefined && relayHostIds.length === 0,
    failed: relayHostIds.length > 0 && relayHostId === null,
    reject,
    retry,
  };
}
