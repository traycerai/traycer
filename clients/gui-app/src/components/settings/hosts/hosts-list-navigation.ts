import { createContext, use } from "react";

/**
 * What the Hosts page's list tells the host it shows: the hosts listed after
 * it, for Save and next, and how to move to one of them.
 *
 * Provided by the Hosts page around its detail pane, and absent anywhere else,
 * where Save and next draws nothing.
 */
export interface HostsListNavigation {
  /** The host the detail pane shows. */
  readonly currentHostId: string | null;
  /** The host the detail pane shows now, read when a save settles. */
  readonly readCurrentHostId: () => string | null;
  /**
   * The host listed after `hostId` that can hold its own values, read from
   * the list as last drawn, or null when it is the last, or when the list is
   * not narrowed by a search or Differs.
   */
  readonly readNextHostId: (hostId: string) => string | null;
  /** The name the list shows for a host, with its short id when two share a name. */
  readonly hostLabel: (hostId: string) => string;
  /** Shows a host in the detail pane and brings its row into view. */
  readonly selectHost: (hostId: string) => void;
  /**
   * Hands the detail pane's Alt+ArrowDown to the Save and next on screen;
   * returns the way to take it back.
   */
  readonly registerAdvance: (advance: () => void) => () => void;
}

export const HostsListNavigationContext =
  createContext<HostsListNavigation | null>(null);

export function useHostsListNavigation(): HostsListNavigation | null {
  return use(HostsListNavigationContext);
}
