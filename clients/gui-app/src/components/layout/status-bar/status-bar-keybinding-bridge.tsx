import { useEffect, type ReactNode } from "react";
import { ACTION_META } from "@/lib/keybindings/actions";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import { toggleStatusBarSurface } from "@/lib/layout/layout-arrangement";
import { isMobileApp } from "@/lib/mobile-app";
import { useLayoutStore } from "@/stores/layout/layout-store";

/**
 * Mount app-wide so moving the readings to the header leaves the command
 * available to bring them back. Share the desktopOnly flag with the palette
 * so mobile omits both the command and its handler.
 */
export function StatusBarKeybindingBridge(): ReactNode {
  const setArrangement = useLayoutStore((state) => state.setArrangement);
  useEffect(() => {
    if (ACTION_META["app.status-bar.toggle"].desktopOnly && isMobileApp()) {
      return undefined;
    }
    return registerDynamicActionHandler("app.status-bar.toggle", () => {
      // Read at invocation, not at registration: the handler is registered
      // once and the arrangement changes underneath it.
      const arrangement = useLayoutStore.getState().arrangement;
      // Remember which readings moved so two presses restore even a mixed
      // arrangement.
      setArrangement(toggleStatusBarSurface(arrangement));
    });
  }, [setArrangement]);
  return null;
}
