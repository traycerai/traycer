import { useSyncExternalStore, type ReactNode } from "react";
import { useStore } from "zustand";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { SurfaceHoldContext } from "@/components/epic-canvas/surface-host/surface-hold";
import {
  evictedTileHold,
  evictedTilePaneVisible,
  subscribeEvictedTilePaneVisible,
} from "./chat-tile-evicted-send-pane-visibility-state";

export function PaneVisibleHost(props: { readonly children: ReactNode }) {
  const visible = useSyncExternalStore(
    subscribeEvictedTilePaneVisible,
    evictedTilePaneVisible,
    evictedTilePaneVisible,
  );
  const hold = useStore(evictedTileHold, (state) => state.hold);
  return (
    <PaneVisibilityContext.Provider value={visible}>
      <SurfaceHoldContext value={hold}>{props.children}</SurfaceHoldContext>
    </PaneVisibilityContext.Provider>
  );
}
