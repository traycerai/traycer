import { useSyncExternalStore, type ReactNode } from "react";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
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
    <KeptSurface visible={visible} focused={visible}>
      {props.children}
    </KeptSurface>
  );
}
