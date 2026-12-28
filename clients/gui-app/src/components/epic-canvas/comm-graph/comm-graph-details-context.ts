import { createContext } from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import type {
  CommGraphPairFeeds,
  CommGraphPairPage,
} from "@/lib/comm-graph/comm-graph-pair-history";
import type { CommGraphPairSides } from "@/lib/comm-graph/comm-graph-pair-page";
import type { StretchPlace } from "@/lib/comm-graph/held-stretch";

export type CommGraphDetailsReader = (
  ids: ReadonlyArray<string>,
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>>;

/** The person-feed relay for the graph surface that contains this panel. */
export const CommGraphDetailsContext =
  createContext<CommGraphDetailsReader | null>(null);

export type CommGraphPairPageReader = (
  sides: CommGraphPairSides,
  before: StretchPlace,
  signal: AbortSignal,
) => Promise<CommGraphPairPage>;

/** Where a pair panel finds the messages from before the graph's part. */
export interface CommGraphPairSource extends CommGraphPairFeeds {
  /** Another object once what was read before counts no more. */
  readonly scope: object;
  /** `null` while nobody can be asked. */
  readonly read: CommGraphPairPageReader | null;
}

export const CommGraphPairSourceContext =
  createContext<CommGraphPairSource | null>(null);
