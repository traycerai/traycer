import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type * as Y from "yjs";

import {
  CanvasLayoutStore,
  type CanvasLayoutState,
  type CanvasLayoutStorePort,
} from "./canvas-layout-store";
import { openCanvasRecordsSession } from "./canvas-records-sessions";
import type {
  CanvasStreamClose,
  RecordsCanvasLayoutStore,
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
interface RecordsCanvas {
  readonly store: RecordsCanvasLayoutStore;
  /** Set when the canvas could not be opened. */
  readonly failure: CanvasStreamClose | null;
}

/** The canvas over the task's current peer, null while it opens. */
export function useRecordsCanvasLayout(
  epicId: string,
  artifactId: string,
): RecordsCanvas | null {
  const [entry, setEntry] = useState<
    | (RecordsCanvas & {
        readonly epicId: string;
        readonly artifactId: string;
      })
    | null
  >(null);

  useEffect(() => {
    const { store, release } = openCanvasRecordsSession(epicId, artifactId);
    const publish = () => {
      const failure = store.openFailure();
      setEntry((current) => {
        if (!store.isReady() && failure === null) return null;
        return current?.store === store && current.failure === failure
          ? current
          : { epicId, artifactId, store, failure };
      });
    };
    const unsubscribe = store.subscribe(publish);
    publish();
    return () => {
      unsubscribe();
      release();
      setEntry((current) => (current?.store === store ? null : current));
    };
  }, [epicId, artifactId]);

  return entry !== null &&
    entry.store.isActive() &&
    entry.epicId === epicId &&
    entry.artifactId === artifactId
    ? entry
    : null;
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
