import { useMemo, useState } from "react";
import { useCommGraphRelayHostIds } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";

/** One host's turn at reading, over once it fails or is dialed another way. */
export interface CommGraphReadAttempt {
  readonly hostId: string;
  /** Reports that the host failed the read, which moves it to the next. */
  readonly fail: () => void;
  /** Reports that the host served a page: every host may be asked again. */
  readonly served: () => void;
}

export interface CommGraphReadRelay {
  /** Whose turn it is, `null` while no host can be asked. */
  readonly attempt: CommGraphReadAttempt | null;
  /** No host can relay the read, and the directory has said so. */
  readonly missing: boolean;
  /** Every host that could relay the read has failed it. */
  readonly failed: boolean;
  /** More than one host could relay the read. */
  readonly hasOther: boolean;
}

interface RelayTurns {
  /** The host being asked, and what it was dialed by when its turn began. */
  readonly current: { readonly hostId: string; readonly key: string } | null;
  /** The hosts that have failed since a page was last served. */
  readonly failed: ReadonlySet<string>;
}

const NO_TURNS: RelayTurns = { current: null, failed: new Set() };

/**
 * `turns` against the hosts there are now, in the order they are tried. A host
 * keeps its turn while it stays as it is, whoever joins ahead of it. A failure
 * is held against its host even while that is away: hosts that come and go in
 * turn would otherwise take the read from one to the other without end.
 */
function nextTurns(
  turns: RelayTurns,
  keys: ReadonlyMap<string, string>,
): RelayTurns {
  const { current, failed } = turns;
  const goesOn =
    current !== null &&
    keys.get(current.hostId) === current.key &&
    !failed.has(current.hostId);
  const next = goesOn ? current : firstUntried(keys, failed);
  return next === current ? turns : { current: next, failed };
}

function firstUntried(
  keys: ReadonlyMap<string, string>,
  failed: ReadonlySet<string>,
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
 * Each host is asked once, and again only after some host has served a page, so
 * a cloud that cannot be reached ends in `failed` instead of a loop.
 */
export function useCommGraphReadRelay(
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphReadRelay {
  const { relayHostIds, relayReadinessKeys, directory } =
    useCommGraphRelayHostIds(hostIds, tabHostId);
  const [held, setHeld] = useState(NO_TURNS);
  const turns = nextTurns(held, relayReadinessKeys);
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
            ? { ...latest, failed: new Set(latest.failed).add(current.hostId) }
            : latest,
        );
      },
      served: () => {
        setHeld((latest) =>
          latest.current === current
            ? { ...latest, failed: NO_TURNS.failed }
            : latest,
        );
      },
    };
  }, [current]);
  return {
    attempt,
    missing: directory !== undefined && relayHostIds.length === 0,
    failed: relayHostIds.length > 0 && attempt === null,
    hasOther: relayHostIds.length > 1,
  };
}
