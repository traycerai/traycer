import { useCallback, useSyncExternalStore } from "react";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  hasDirectTaskTitleReservation,
  subscribeToDirectTaskTitleReservations,
  tryReserveDirectTaskTitle,
} from "@/lib/registries/task-title-admission";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  writeFieldKey,
  type WriteField,
} from "@/stores/epics/open-epic/write-field-key";

export function readWriteFieldBusy(
  handle: OpenEpicStoreHandle | null,
  field: WriteField,
  artifactId: string | null,
): boolean {
  if (artifactId === null && field !== "epic-title") return false;
  return (
    handle?.store.getState().occupiedWriteFields[
      writeFieldKey(field, artifactId)
    ] === true
  );
}

export function useWriteFieldBusy(
  handle: OpenEpicStoreHandle | null,
  field: WriteField,
  artifactId: string | null,
): boolean {
  const subscribe = useCallback(
    (notify: () => void) =>
      handle !== null && (field === "epic-title" || artifactId !== null)
        ? handle.store.subscribe(notify)
        : () => {},
    [handle, field, artifactId],
  );
  const read = useCallback(
    () => readWriteFieldBusy(handle, field, artifactId),
    [handle, field, artifactId],
  );
  return useSyncExternalStore(subscribe, read, read);
}

export function readTaskTitleBusy(
  epicId: string | null,
  handle: OpenEpicStoreHandle | null,
): boolean {
  return (
    (epicId !== null && hasDirectTaskTitleReservation(epicId)) ||
    readWriteFieldBusy(handle, "epic-title", null)
  );
}

export function readRegisteredTaskTitleBusy(epicId: string | null): boolean {
  return (
    epicId !== null &&
    readTaskTitleBusy(epicId, getOpenEpicRegistry().peek(epicId))
  );
}

export function useTaskTitleBusy(
  epicId: string | null,
  handle: OpenEpicStoreHandle | null,
): boolean {
  const readDirect = useCallback(
    () => epicId !== null && hasDirectTaskTitleReservation(epicId),
    [epicId],
  );
  const directBusy = useSyncExternalStore(
    subscribeToDirectTaskTitleReservations,
    readDirect,
    () => false,
  );
  const liveBusy = useWriteFieldBusy(handle, "epic-title", null);
  return directBusy || liveBusy;
}

export function useRegisteredTaskTitleBusy(epicId: string | null): boolean {
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (notify: () => void) => registry.subscribe(notify),
    [registry],
  );
  const handle = useSyncExternalStore(
    subscribe,
    () => (epicId === null ? null : registry.peek(epicId)),
    () => null,
  );
  return useTaskTitleBusy(epicId, handle);
}

/** Take the direct slot at dispatch, including when the task has no session. */
export async function runDirectTaskTitleWrite(
  epicId: string,
  write: () => Promise<unknown>,
): Promise<void> {
  const release = tryReserveDirectTaskTitle(epicId, () =>
    readWriteFieldBusy(getOpenEpicRegistry().peek(epicId), "epic-title", null),
  );
  if (release === null) return;

  try {
    await write();
  } finally {
    release();
  }
}
