/**
 * Per-tile host binding context.
 *
 * CLAUDE.md mandates that chat, terminal and machine-content tiles are bound
 * to a host for life, and that task-record tiles follow the server holding the
 * task. The renderer addresses **two host scopes** simultaneously:
 *
 *   - **Default host** - machine-local host for app-wide features
 *     (Epic list, opening artifacts, host-status footer). Read with
 *     `useAddressableHostId()` / `useHostClient()`.
 *   - **Tab-scoped host** - the tile's one host, resolved in `renderTile`:
 *     the task session's host for a task record, else the host stamped at
 *     open (`EpicNodeRef.hostId`). Read with `useTabHostId()` (from
 *     `./use-tab-host-id`); never with `useAddressableHostId()`.
 *
 * The renderer registry wraps every tile in this provider, so consumers
 * inside a tile body read their tile's host, never the global default host.
 */
import { type ReactNode } from "react";
import { TabHostContext } from "./hooks/use-tab-host-id";
import { TabDraftMirrorMount } from "@/hooks/drafts/use-tab-draft-mirror";

export interface TabHostProviderProps {
  readonly hostId: string;
  readonly children: ReactNode;
}

export function TabHostProvider(props: TabHostProviderProps): ReactNode {
  return (
    <TabHostContext.Provider value={props.hostId}>
      <TabDraftMirrorMount />
      {props.children}
    </TabHostContext.Provider>
  );
}
