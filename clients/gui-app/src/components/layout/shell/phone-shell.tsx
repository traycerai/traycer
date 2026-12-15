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
 * The active tab's keybindings while no tab strip is drawn (the phone held
 * upright), with the close flow's dialog: closing a task with unsynced edits
 * still asks first. Mounted by the shell, outside the drawer, so it holds
 * whether the drawer is open or shut.
 */
export function PhoneTabCommands(): ReactNode {
  const closeTabFlow = useCloseTabFlow();
  useTabStripCommands(closeTabFlow);
  return closeTabFlow.unsyncedDialog;
}
