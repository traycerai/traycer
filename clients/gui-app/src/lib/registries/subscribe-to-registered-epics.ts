import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";

/**
 * Subscribes to the registry and to the session mounted for each of `epicIds`,
 * moving a store subscription whenever the mounted session changes: acquired,
 * released, or replaced in place by `replaceMounted`. `listener` runs on every
 * change of a watched store and on every registry change.
 */
export function subscribeToRegisteredEpics(
  registry: OpenEpicSessionRegistry,
  epicIds: readonly string[],
  listener: () => void,
): () => void {
  const unsubscribeByHandle = new Map<object, () => void>();
  const reconcileHandleSubscriptions = () => {
    const currentHandles = new Set<object>();
    for (const epicId of epicIds) {
      const handle = registry.peek(epicId);
      if (handle === null || currentHandles.has(handle)) continue;
      currentHandles.add(handle);
      if (!unsubscribeByHandle.has(handle)) {
        unsubscribeByHandle.set(handle, handle.store.subscribe(listener));
      }
    }
    for (const [handle, unsubscribe] of unsubscribeByHandle) {
      if (currentHandles.has(handle)) continue;
      unsubscribe();
      unsubscribeByHandle.delete(handle);
    }
  };
  reconcileHandleSubscriptions();
  const unsubscribeRegistry = registry.subscribe(() => {
    reconcileHandleSubscriptions();
    listener();
  });
  return () => {
    unsubscribeRegistry();
    for (const unsubscribe of unsubscribeByHandle.values()) unsubscribe();
  };
}
