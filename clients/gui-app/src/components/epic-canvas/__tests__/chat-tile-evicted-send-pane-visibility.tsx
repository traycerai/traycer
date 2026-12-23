import { useSyncExternalStore, type ReactNode } from "react";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  evictedTilePaneVisible,
  subscribeEvictedTilePaneVisible,
} from "./chat-tile-evicted-send-pane-visibility-state";

export function PaneVisibleHost(props: { readonly children: ReactNode }) {
  const visible = useSyncExternalStore(
    subscribeEvictedTilePaneVisible,
    evictedTilePaneVisible,
    evictedTilePaneVisible,
  );
  return (
    <PaneVisibilityContext.Provider value={visible}>
      {props.children}
    </PaneVisibilityContext.Provider>
  );
}
