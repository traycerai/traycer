/**
 * Single React hook for reading the active per-Epic store. Resolves the
 * handle from `EpicSessionContext` and delegates to Zustand's `useStore`,
 * so call-sites look like a regular Zustand selector hook:
 *
 *   const title = useEpicStore(s => s.epic.title);
 *   const ids   = useEpicStore(s => s.tree.rootIds);
 *
 * For object-shaped selectors that would otherwise return a fresh object
 * every render, wrap with `useShallow` from `zustand/react/shallow`:
 *
 *   const { chat, childIds } = useEpicStore(useShallow(
 *     s => ({ chat: s.chats.byId[id], childIds: s.tree.childrenByParent[id] }),
 *   ));
 *
 * Chat message rows are owned by `chat.subscribe`; do not project them through
 * this root Epic store.
 */
import { use, useCallback, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { OpenChatRowsContext } from "@/providers/open-chat-rows-context";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

export function useEpicStore<T>(selector: (state: OpenEpicState) => T): T {
  const handle = useOpenEpicHandle();
  const rows = use(OpenChatRowsContext);
  return useStore(
    handle.store,
    rows === null
      ? selector
      : (state: OpenEpicState) => selector(rows.read(state)),
  );
}

/**
 * The tolerant read, for surfaces that legitimately mount OUTSIDE an
 * `<EpicSessionProvider>` and still want the open epic's answer when there is
 * one - the Epic sidebar is a sibling of the canvas, and a split surface can
 * mount it before (or without) a session in context.
 *
 * `fallback` is returned whole while there is no session, so callers state the
 * no-epic answer explicitly instead of inheriting whatever a partial state
 * would have produced. Selectors passed here must return a stable value: the
 * snapshot is read on every store notification and an object literal would
 * hand `useSyncExternalStore` a fresh reference each time unless the selector uses `useShallow`.
 */
export function useMaybeEpicStore<T>(
  selector: (state: OpenEpicState) => T,
  fallback: T,
): T {
  return useMaybeEpicStoreWhen(selector, fallback, true);
}

/** Drop the session listener while a retained view has no use for its rows. */
export function useMaybeEpicStoreWhen<T>(
  selector: (state: OpenEpicState) => T,
  fallback: T,
  enabled: boolean,
): T {
  const current = useMaybeOpenEpicHandle();
  const handle = enabled ? current : null;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (handle === null) return () => undefined;
      return handle.store.subscribe(onChange);
    },
    [handle],
  );
  const rows = use(OpenChatRowsContext);
  const getSnapshot = useCallback(() => {
    if (handle === null) return fallback;
    const state = handle.store.getState();
    return selector(rows === null ? state : rows.read(state));
  }, [handle, rows, selector, fallback]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
