import { use, useCallback, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

const NO_HELD_RECORDS: ReadonlySet<string> = new Set();

/**
 * A body held for the current user keeps its tile through a missing record
 * in the successor. A tombstone or loss of access ends that protection.
 */
export function useHeldArtifactRecordIds(
  enabled: boolean,
): ReadonlySet<string> {
  const handle = use(EpicSessionContext);
  const userId = enabled ? (handle?.userId ?? null) : null;
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (changed: () => void) => {
      if (handle === null || userId === null) return () => undefined;
      const unsubscribeRegistry = registry.subscribe(changed);
      const unsubscribeProjection = handle.store.subscribe(changed);
      return () => {
        unsubscribeRegistry();
        unsubscribeProjection();
      };
    },
    [handle, registry, userId],
  );
  const read = useShallow<void, ReadonlySet<string>>(() => {
    if (handle === null || userId === null) return NO_HELD_RECORDS;
    const held = registry.heldArtifactBodies(handle.epicId);
    if (held.length === 0) return NO_HELD_RECORDS;
    const { accessLost, epicDeleted, deletedArtifacts } =
      handle.store.getState();
    if (accessLost || epicDeleted !== null) return NO_HELD_RECORDS;
    return new Set(
      held
        .filter(
          ({ artifactId, source }) =>
            source.userId === userId &&
            !Object.hasOwn(deletedArtifacts.byId, artifactId),
        )
        .map(({ artifactId }) => artifactId),
    );
  });
  return useSyncExternalStore(
    subscribe,
    () => read(undefined),
    () => NO_HELD_RECORDS,
  );
}
