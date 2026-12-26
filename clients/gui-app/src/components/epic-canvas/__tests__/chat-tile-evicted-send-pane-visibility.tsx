import { useSyncExternalStore, type ReactNode } from "react";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import {
  evictedTilePaneVisible,
  evictedTileTabSelected,
  subscribeEvictedTilePaneVisible,
} from "./chat-tile-evicted-send-pane-visibility-state";

export function PaneVisibleHost(props: { readonly children: ReactNode }) {
  const visible = useSyncExternalStore(
    subscribeEvictedTilePaneVisible,
    evictedTilePaneVisible,
    evictedTilePaneVisible,
  );
  const selected = useSyncExternalStore(
    subscribeEvictedTilePaneVisible,
    evictedTileTabSelected,
    evictedTileTabSelected,
  );
  return (
    <KeptSurface visible={visible} focused={visible}>
      <TabBodySelectedContext.Provider value={selected}>
        {props.children}
      </TabBodySelectedContext.Provider>
    </KeptSurface>
  );
}
