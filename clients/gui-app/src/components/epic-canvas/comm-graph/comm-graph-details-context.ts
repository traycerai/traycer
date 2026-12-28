import { createContext } from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import type { CommGraphRowWatcher } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphPairGraph } from "@/lib/comm-graph/comm-graph-pair-history";
import type { CommGraphPairReader } from "@/lib/comm-graph/comm-graph-pair-reader";

export type CommGraphDetailsReader = (
  ids: ReadonlyArray<string>,
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>>;

export interface CommGraphTeamDetailKey {
  readonly environmentId: string;
  readonly eventId: string;
}

export interface CommGraphTeamDetailsSource {
  readonly kind: "team";
  readonly scope: object;
  readonly relayHostId: string;
  readonly read:
    | ((
        rows: ReadonlyArray<CommGraphTeamDetailKey>,
        signal: AbortSignal,
      ) => Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>>)
    | null;
}

/** The person-feed relay for the graph surface that contains this panel. */
export interface CommGraphDetailsSource {
  readonly scope: object;
  readonly relayHostId: string | null;
  readonly read: CommGraphDetailsReader | null;
  readonly teams?: CommGraphTeamDetailsSource;
}

export const CommGraphDetailsContext =
  createContext<CommGraphDetailsSource | null>(null);

/** Changes when a feed is withdrawn, independently of held history. */
export const CommGraphSelectionScopeContext = createContext<object | null>(
  null,
);

/** Where a pair's panel gets the messages from before the graph's own. */
export interface CommGraphPairSource extends CommGraphPairGraph {
  /** `null` while no computer can be asked. */
  readonly read: CommGraphPairReader | null;
  /** Follows every message the feeds bring, until told to stop. */
  readonly watch: (watcher: CommGraphRowWatcher) => () => void;
}

export const CommGraphPairSourceContext =
  createContext<CommGraphPairSource | null>(null);
