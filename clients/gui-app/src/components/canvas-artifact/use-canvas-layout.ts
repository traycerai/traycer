import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type * as Y from "yjs";

import {
  CanvasLayoutStore,
  type CanvasLayoutState,
  type CanvasLayoutStorePort,
} from "./canvas-layout-store";
import {
  RecordsCanvasLayoutStore,
  type CanvasStreamClient,
} from "./records-canvas-layout-store";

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
  const [entry, setEntry] = useState<{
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
    const publish = () => {
      if (next.isReady() || next.hasOpenFailed()) {
        setEntry({
          client: wsStreamClient,
          epicId,
          artifactId,
          store: next,
        });
      }
    };
    const unsubscribe = next.subscribe(publish);
    publish();
    return () => {
      unsubscribe();
      next.dispose();
      setEntry((current) => (current?.store === next ? null : current));
    };
  }, [wsStreamClient, epicId, artifactId]);

  if (
    entry === null ||
    wsStreamClient === null ||
    !entry.store.isActive() ||
    entry.client !== wsStreamClient ||
    entry.epicId !== epicId ||
    entry.artifactId !== artifactId
  ) {
    return null;
  }
  return entry.store;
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
