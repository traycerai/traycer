import { WindowReloadContext } from "./window-reload-context";
import { protectUnsyncedBrowserUnload } from "@/lib/windows/browser-unload-protection";
import { isMobileApp } from "@/lib/mobile-app";
import { type ReactNode, useEffect, useLayoutEffect } from "react";
import { toast } from "sonner";
import { useUnsyncedWindowReload } from "@/components/layout/dialogs/use-unsynced-window-reload";
import { resolveDesktopMenuBridge } from "@/lib/windows/desktop-capabilities";
import { useRunnerHost } from "@/providers/use-runner-host";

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
  const { requestReload, reloadDialog } = useUnsyncedWindowReload();
  useLayoutEffect(() => {
    const menu = resolveDesktopMenuBridge(runnerHost);
    if (
      menu === null ||
      typeof menu.reloadWindow !== "function" ||
      typeof menu.setWindowReloadHandlerReady !== "function"
    )
      return;
    const subscription = menu.onCommand(({ command }) => {
      if (command !== "view.reload" && command !== "view.forceReload") return;
      requestReload(() => {
        void menu.reloadWindow?.(command === "view.forceReload").catch(() => {
          toast.error("Couldn't reload this window.");
        });
      });
    });
    menu.setWindowReloadHandlerReady(true);
    return () => {
      menu.setWindowReloadHandlerReady?.(false);
      subscription.dispose();
    };
  }, [requestReload, runnerHost]);

  return (
    <WindowReloadContext.Provider value={requestReload}>
      {children}
      {reloadDialog}
    </WindowReloadContext.Provider>
  );
}
