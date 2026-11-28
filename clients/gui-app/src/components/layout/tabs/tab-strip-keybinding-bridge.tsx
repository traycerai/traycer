import { useEffect, type ReactNode } from "react";
import { ACTION_META } from "@/lib/keybindings/actions";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import { isMobileApp } from "@/lib/mobile-app";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";

/**
 * Registers "Toggle the task list" with the keybinding registry: the list
 * collapses to its rail, and the next press expands it.
 *
 * Mounted app-wide rather than by the strip, because the list is not on
 * screen in every window and the command has to exist in both. The build
 * gate reads the action's own `desktopOnly` flag, the same fact the palette
 * filters its row on.
 *
 * Collapsed lives on the strip store, outside the layout arrangement, so this
 * is not an undo step. The arrangement's placement is left where it was.
 */
export function TabStripKeybindingBridge(): ReactNode {
  useEffect(() => {
    if (ACTION_META["app.tabs.vertical.toggle"].desktopOnly && isMobileApp()) {
      return undefined;
    }
    return registerDynamicActionHandler("app.tabs.vertical.toggle", () => {
      // Read at invocation: the handler is registered once and the strip
      // collapses underneath it.
      const { collapsed, setCollapsed } = useSideTabStripStore.getState();
      setCollapsed(!collapsed);
    });
  }, []);
  return null;
}
