import { createContext } from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import type { CommGraphPairPage } from "@/lib/comm-graph/comm-graph-pair-history";
import type { HeldRange } from "@/lib/comm-graph/held-feed-merge";
import type { CommGraphPairSides } from "@/lib/comm-graph/comm-graph-pair-page";
import type { StretchPlace } from "@/lib/comm-graph/held-stretch";

export type CommGraphDetailsReader = (
  ids: ReadonlyArray<string>,
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>>;

/** The person-feed relay for the graph surface that contains this panel. */
export interface CommGraphDetailsSource {
  readonly scope: object;
  readonly read: CommGraphDetailsReader | null;
}

export const CommGraphDetailsContext =
  createContext<CommGraphDetailsSource | null>(null);

export type CommGraphPairPageReader = (
  sides: CommGraphPairSides,
  before: StretchPlace,
  signal: AbortSignal,
) => Promise<CommGraphPairPage>;

/** Where a pair panel finds the messages from before the graph's part. */
export interface CommGraphPairSource {
  /** The last combined picture, where the panel's earlier pages stop. */
  readonly own: HeldRange;
  /** Another object once what was read before counts no more. */
  readonly scope: object;
  /** `null` while nobody can be asked. */
  readonly read: CommGraphPairPageReader | null;
}

export const CommGraphPairSourceContext =
  createContext<CommGraphPairSource | null>(null);
