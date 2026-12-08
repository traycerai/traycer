import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type * as Y from "yjs";

import { useEpicArtifactFragment } from "@/lib/epic-selectors";
import {
  CanvasLayoutStore,
  type CanvasLayoutState,
  type CanvasLayoutStorePort,
} from "./canvas-layout-store";
import {
  RecordsCanvasLayoutStore,
  type CanvasStreamClient,
} from "./records-canvas-layout-store";

export function useCanvasLayout(artifactId: string): CanvasLayoutStore | null {
  // The fragment accessor leases the body and returns its projection, including
  // all four layout roots. It never reads the root epic document.
  const fragment = useEpicArtifactFragment(artifactId, undefined);
  return useCanvasLayoutDocument(fragment?.doc ?? null, artifactId);
}
export function useCanvasLayoutDocument(
  doc: Y.Doc | null,
  artifactId: string,
): CanvasLayoutStore | null {
  return useMemo(
    () => (doc === null ? null : new CanvasLayoutStore(doc, artifactId)),
    [doc, artifactId],
  );
}
export function useRecordsCanvasLayout(
  wsStreamClient: CanvasStreamClient | null,
  epicId: string,
  artifactId: string,
): RecordsCanvasLayoutStore | null {
  const [readyEntry, setReadyEntry] = useState<{
    readonly client: CanvasStreamClient;
    readonly epicId: string;
    readonly artifactId: string;
    readonly store: RecordsCanvasLayoutStore;
  } | null>(null);

  useEffect(() => {
    if (wsStreamClient === null) return;
    const next = new RecordsCanvasLayoutStore(
      wsStreamClient,
      epicId,
      artifactId,
    );
    const unsubscribe = next.subscribe(() => {
      if (next.isReady()) {
        setReadyEntry({
          client: wsStreamClient,
          epicId,
          artifactId,
          store: next,
        });
      }
    });
    return () => {
      unsubscribe();
      next.dispose();
      setReadyEntry((current) => (current?.store === next ? null : current));
    };
  }, [wsStreamClient, epicId, artifactId]);

  if (
    readyEntry === null ||
    wsStreamClient === null ||
    !readyEntry.store.isActive() ||
    readyEntry.client !== wsStreamClient ||
    readyEntry.epicId !== epicId ||
    readyEntry.artifactId !== artifactId
  ) {
    return null;
  }
  return readyEntry.store;
}
export function useCanvasLayoutState(
  store: CanvasLayoutStorePort,
): CanvasLayoutState {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}
