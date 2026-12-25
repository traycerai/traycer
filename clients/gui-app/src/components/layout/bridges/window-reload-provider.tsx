import { type ReactNode, useCallback, useEffect, useLayoutEffect } from "react";
import { toast } from "sonner";
import { useUnsyncedWindowReload } from "@/components/layout/dialogs/use-unsynced-window-reload";
import {
  boundedFlushHeldBodyJournal,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { isMobileApp } from "@/lib/mobile-app";
import { protectUnsyncedBrowserUnload } from "@/lib/windows/browser-unload-protection";
import { resolveDesktopMenuBridge } from "@/lib/windows/desktop-capabilities";
import { readWindowUnsyncedEdits } from "@/lib/windows/window-unsynced-edits";
import { useRunnerHost } from "@/providers/use-runner-host";
import { WindowReloadContext } from "./window-reload-context";

const RELOAD_JOURNAL_FLUSH_TIMEOUT_MS = 150;

function reportReloadFailure(): void {
  toast.error("Couldn't reload this window.");
}

export function WindowReloadProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const runnerHost = useRunnerHost();
  useEffect(() => {
    if (isMobileApp() || resolveDesktopMenuBridge(runnerHost) !== null) return;
    return protectUnsyncedBrowserUnload();
  }, [runnerHost]);
  const menu = resolveDesktopMenuBridge(runnerHost);

  const { requestReload, promptReload, dismissReload, reloadDialog } =
    useUnsyncedWindowReload();

  const requestFromScreen = useCallback(
    (reload: () => void) => {
      if (typeof menu?.requestWindowReload === "function") {
        void menu.requestWindowReload(false).catch(reportReloadFailure);
        return;
      }
      requestReload(reload);
    },
    [menu, requestReload],
  );

  useLayoutEffect(() => {
    if (
      menu === null ||
      typeof menu.onWindowReloadCommand !== "function" ||
      typeof menu.respondToWindowReload !== "function" ||
      typeof menu.setWindowReloadDialogAvailable !== "function"
    )
      return;

    let presentedRequestId: string | null = null;
    const subscription = menu.onWindowReloadCommand(
      ({ command, reloadRequestId }) => {
        if (reloadRequestId === undefined) return;
        if (command === "view.cancelReload") {
          if (presentedRequestId === reloadRequestId) {
            presentedRequestId = null;
            dismissReload();
          }
          return;
        }
        if (command !== "view.reload" && command !== "view.forceReload") return;
        presentedRequestId = reloadRequestId;
        const respond = (decision: "confirm" | "cancel") => {
          if (presentedRequestId !== reloadRequestId) return;
          presentedRequestId = null;
          void menu
            .respondToWindowReload?.(reloadRequestId, decision)
            .catch(reportReloadFailure);
        };
        if (readWindowUnsyncedEdits().length === 0) {
          respond("confirm");
          return;
        }
        void boundedFlushHeldBodyJournal(
          getOpenEpicRegistry(),
          RELOAD_JOURNAL_FLUSH_TIMEOUT_MS,
        ).then(() => {
          if (presentedRequestId !== reloadRequestId) return;
          if (readWindowUnsyncedEdits().length === 0) {
            respond("confirm");
            return;
          }
          promptReload({
            onConfirm: () => respond("confirm"),
            onCancel: () => respond("cancel"),
          });
        });
      },
    );
    menu.setWindowReloadDialogAvailable(true);
    return () => {
      presentedRequestId = null;
      menu.setWindowReloadDialogAvailable?.(false);
      subscription.dispose();
    };
  }, [dismissReload, menu, promptReload]);

  return (
    <WindowReloadContext.Provider value={requestFromScreen}>
      {children}
      {reloadDialog}
    </WindowReloadContext.Provider>
  );
}
