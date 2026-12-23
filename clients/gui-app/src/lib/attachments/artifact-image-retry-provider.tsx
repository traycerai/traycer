import { useMemo, type ReactNode } from "react";
import type { XmlFragment } from "yjs";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ArtifactRoomsSlice } from "@/stores/epics/open-epic/types";
import {
  ArtifactImageRetryContext,
  type SubscribeImageRetry,
} from "./artifact-image-retry-context";

/** Whether the host is serving this body now, not only showing its last copy. */
function isServed(rooms: ArtifactRoomsSlice, artifactId: string): boolean {
  return (
    rooms.stateByArtifactId[artifactId] === "ready" &&
    rooms.reconnectingByArtifactId?.[artifactId] !== true
  );
}

function createRetrySubscription(
  artifactId: string,
  fragment: XmlFragment,
  handle: OpenEpicStoreHandle | null,
): SubscribeImageRetry {
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;
  const retry = (): void => {
    for (const listener of listeners) listener();
  };
  return (listener) => {
    listeners.add(listener);
    if (listeners.size === 1) {
      fragment.observeDeep(retry);
      unsubscribe = handle?.store.subscribe((state, previous) => {
        if (state.installedArm === "lanes") {
          const rooms = state.artifactRooms;
          const before = previous.artifactRooms;
          const count = rooms.reconnectsByArtifactId?.[artifactId];
          // A body that comes back keeps its fragment and its mounted images.
          const isBack =
            isServed(rooms, artifactId) && !isServed(before, artifactId);
          if (
            isBack ||
            (count !== undefined &&
              count !== before.reconnectsByArtifactId?.[artifactId])
          ) {
            retry();
          }
        } else if (
          state.hostTransportStatus === "open" &&
          previous.hostTransportStatus !== "open"
        ) {
          retry();
        }
      });
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      fragment.unobserveDeep(retry);
      unsubscribe?.();
      unsubscribe = undefined;
    };
  };
}

export function ArtifactImageRetryProvider(props: {
  readonly artifactId: string;
  readonly fragment: XmlFragment;
  readonly children: ReactNode;
}): ReactNode {
  const { artifactId, fragment, children } = props;
  const handle = useMaybeOpenEpicHandle();
  const subscribe = useMemo(
    () => createRetrySubscription(artifactId, fragment, handle),
    [artifactId, fragment, handle],
  );
  return (
    <ArtifactImageRetryContext.Provider value={subscribe}>
      {children}
    </ArtifactImageRetryContext.Provider>
  );
}
