import type { ReactNode } from "react";
import { useCloseTabFlow } from "@/components/layout/dialogs/use-close-tab-flow";
import { MobileNavDrawer } from "@/components/layout/shell/mobile-nav-drawer";
import { useTabStripCommands } from "@/components/layout/tabs/tab-strip-controller";
import { useCloseOnSurfaceChange } from "@/components/layout/shell/use-close-on-surface-change";

/**
 * The phone's drawer, shut whenever what the window presents changes from
 * outside it (a notification opening another task), so the new surface is
 * never left behind an open drawer.
 */
export function PhoneNavDrawer(): ReactNode {
  useCloseOnSurfaceChange();
  return <MobileNavDrawer />;
}

/**
 * Own the active tab keybindings while the strip is hidden.
 */
export function PhoneTabCommands(): ReactNode {
  const closeTabFlow = useCloseTabFlow();
  useTabStripCommands(closeTabFlow);
  return null;
}
