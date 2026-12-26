import { useMemo, useState } from "react";
import { useCommGraphRelayHostIds } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";

/** One host's turn at reading, over once it fails or is dialed another way. */
export interface CommGraphReadAttempt {
  readonly hostId: string;
  /** Reports that the host failed the read, which moves it to the next. */
  readonly fail: () => void;
}

export interface CommGraphReadRelay {
  /** Whose turn it is, `null` while no host can be asked. */
  readonly attempt: CommGraphReadAttempt | null;
  /** No host can relay the read, and the directory has said so. */
  readonly missing: boolean;
  /** Every host that could relay the read has failed it. */
  readonly failed: boolean;
}

interface RelayTurns {
  /** The host being asked, and what it was dialed by when its turn began. */
  readonly current: { readonly hostId: string; readonly key: string } | null;
  /** What each host that failed was dialed by. */
  readonly failed: ReadonlyMap<string, string>;
}

const NO_TURNS: RelayTurns = { current: null, failed: new Map() };

/**
 * `turns` against the hosts there are now, in the order they are tried. A host
 * keeps its turn while it stays as it is, whoever joins ahead of it, and a
 * failure is forgotten once its host leaves or is dialed another way.
 */
function nextTurns(
  turns: RelayTurns,
  keys: ReadonlyMap<string, string>,
): RelayTurns {
  const failed = new Map(
    [...turns.failed].filter(([hostId, key]) => keys.get(hostId) === key),
  );
  const { current } = turns;
  const goesOn =
    current !== null &&
    keys.get(current.hostId) === current.key &&
    !failed.has(current.hostId);
  const next = goesOn ? current : firstUntried(keys, failed);
  return next === current && failed.size === turns.failed.size
    ? turns
    : { current: next, failed };
}

function firstUntried(
  keys: ReadonlyMap<string, string>,
  failed: ReadonlyMap<string, string>,
): RelayTurns["current"] {
  for (const [hostId, key] of keys) {
    if (!failed.has(hostId)) return { hostId, key };
  }
  return null;
}

/**
 * The host a reader of cloud history asks: the first of the feed's relays that
 * has not failed it.
 *
 * Each host is asked once. One that failed is asked again when it leaves the
 * relays and comes back, or when its version or what it is dialed by changes,
 * so a cloud that cannot be reached ends in `failed` instead of a loop.
 */
export function useCommGraphReadRelay(
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphReadRelay {
  const { relayHostIds, relayReadinessKeys, directory } =
    useCommGraphRelayHostIds(hostIds, tabHostId);
  const keys = useMemo(() => {
    const versions = new Map(
      directory?.map((entry) => [entry.hostId, entry.version]),
    );
    return new Map(
      relayHostIds.map((hostId): [string, string] => [
        hostId,
        [relayReadinessKeys.get(hostId) ?? "", versions.get(hostId) ?? ""].join(
          "\u0000",
        ),
      ]),
    );
  }, [directory, relayHostIds, relayReadinessKeys]);
  const [held, setHeld] = useState(NO_TURNS);
  const turns = nextTurns(held, keys);
  if (turns !== held) setHeld(turns);
  const { current } = turns;
  const attempt = useMemo((): CommGraphReadAttempt | null => {
    if (current === null) return null;
    return {
      hostId: current.hostId,
      fail: () => {
        // A turn that is already over says nothing about the one after it.
        setHeld((latest) =>
          latest.current === current
            ? {
                ...latest,
                failed: new Map(latest.failed).set(current.hostId, current.key),
              }
            : latest,
        );
      },
    };
  }, [current]);
  return {
    attempt,
    missing: directory !== undefined && relayHostIds.length === 0,
    failed: relayHostIds.length > 0 && attempt === null,
  };
}
