import { createContext } from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";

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

/** Changes when a feed is withdrawn, independently of held history. */
export const CommGraphSelectionScopeContext = createContext<object | null>(
  null,
);
