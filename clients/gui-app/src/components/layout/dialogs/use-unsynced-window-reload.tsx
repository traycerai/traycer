import { useCallback, useEffect, useRef, useState } from "react";
import {
  boundedFlushHeldBodyJournal,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { readWindowUnsyncedEdits } from "@/lib/windows/window-unsynced-edits";
import { UnsyncedCloseDialog } from "./unsynced-close-dialog";

const RELOAD_JOURNAL_FLUSH_TIMEOUT_MS = 150;

interface ReloadConfirmation {
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function useUnsyncedWindowReload() {
  const [pendingReload, setPendingReload] = useState<ReloadConfirmation | null>(
    null,
  );
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestReload = useCallback((reload: () => void): void => {
    if (inFlightRef.current) return;
    if (readWindowUnsyncedEdits().length === 0) {
      setPendingReload(null);
      reload();
      return;
    }
    inFlightRef.current = true;
    void boundedFlushHeldBodyJournal(
      getOpenEpicRegistry(),
      RELOAD_JOURNAL_FLUSH_TIMEOUT_MS,
    )
      .then(() => {
        if (!mountedRef.current) return;
        if (readWindowUnsyncedEdits().length === 0) {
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
      })
      .finally(() => {
        inFlightRef.current = false;
      });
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
