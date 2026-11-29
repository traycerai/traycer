import { useCallback, useState } from "react";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { UnsyncedCloseDialog } from "./unsynced-close-dialog";

interface ReloadConfirmation {
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function useUnsyncedWindowReload() {
  const [pendingReload, setPendingReload] = useState<ReloadConfirmation | null>(
    null,
  );

  const requestReload = useCallback((reload: () => void): void => {
    if (getOpenEpicRegistry().getUnsyncedEdits().length === 0) {
      setPendingReload(null);
      reload();
      return;
    }
    setPendingReload(
      (previous) =>
        previous ?? {
          onConfirm: reload,
          onCancel: () => undefined,
        },
    );
  }, []);

  const promptReload = useCallback((confirmation: ReloadConfirmation): void => {
    setPendingReload(confirmation);
  }, []);
  const dismissReload = useCallback(() => setPendingReload(null), []);

  return {
    requestReload,
    promptReload,
    dismissReload,
    reloadDialog: (
      <UnsyncedCloseDialog
        open={pendingReload !== null}
        epicId={null}
        mode="reload-window"
        onWait={() => {
          setPendingReload(null);
          pendingReload?.onCancel();
        }}
        onDiscard={() => {
          setPendingReload(null);
          pendingReload?.onConfirm();
        }}
      />
    ),
  };
}
