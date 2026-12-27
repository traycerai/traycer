import { createContext } from "react";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";

export type CommGraphDetailsReader = (
  ids: ReadonlyArray<string>,
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>>;

/** The person-feed relay for the graph surface that contains this panel. */
export const CommGraphDetailsContext =
  createContext<CommGraphDetailsReader | null>(null);
