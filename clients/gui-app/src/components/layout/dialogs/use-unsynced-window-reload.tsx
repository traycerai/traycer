import { useCallback, useState } from "react";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { UnsyncedCloseDialog } from "./unsynced-close-dialog";

export function useUnsyncedWindowReload() {
  const [pendingReload, setPendingReload] = useState<(() => void) | null>(null);

  const requestReload = useCallback((reload: () => void): void => {
    if (getOpenEpicRegistry().getUnsyncedEdits().length === 0) {
      setPendingReload(null);
      reload();
      return;
    }
    setPendingReload((previous) => previous ?? reload);
  }, []);

  const keepOpen = useCallback(() => setPendingReload(null), []);

  return {
    requestReload,
    reloadDialog: (
      <UnsyncedCloseDialog
        open={pendingReload !== null}
        epicId={null}
        mode="reload-window"
        onWait={keepOpen}
        onDiscard={() => {
          setPendingReload(null);
          pendingReload?.();
        }}
      />
    ),
  };
}
