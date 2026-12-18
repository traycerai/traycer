import { use, useCallback, useSyncExternalStore } from "react";
import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

/**
 * The permission mode the host says this settings-less chat starts in, or
 * `null` when it says none (no session, another epic, or no such row).
 */
export function useEpicChatInitialPermissionMode(
  epicId: string,
  ownerUserId: string | null,
  originHostId: string | null,
  chatId: string,
): PermissionMode | null {
  const handle = use(EpicSessionContext);
  const store =
    handle !== null && handle.epicId === epicId ? handle.store : null;
  const key =
    ownerUserId === null ||
    ownerUserId.length === 0 ||
    originHostId === null ||
    originHostId.length === 0
      ? null
      : chatRecordKey(ownerUserId, originHostId, chatId);
  const subscribe = useCallback(
    (onChange: () => void) =>
      store === null ? () => undefined : store.subscribe(onChange),
    [store],
  );
  const getSnapshot = useCallback((): PermissionMode | null => {
    if (store === null || key === null) return null;
    const modes = store.getState().chatRecordInitialPermissionModes;
    return Object.hasOwn(modes, key) ? modes[key] : null;
  }, [store, key]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
