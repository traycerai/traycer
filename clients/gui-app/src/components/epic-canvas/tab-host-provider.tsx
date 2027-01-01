/**
 * Tile bodies use `useTabHostId()`. In `renderTile`, task records follow the
 * task session's host. Chat, terminal and machine-content tiles keep the host
 * stamped at open (`EpicNodeRef.hostId`) for life. Reserve the default host
 * hooks `useAddressableHostId()` and `useHostClient()` for app-wide features.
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
