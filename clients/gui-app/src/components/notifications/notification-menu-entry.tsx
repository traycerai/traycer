import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { NotificationWatch, type WatchTarget } from "./notification-watch-menu";
export function notificationMenuEntry(
  target: WatchTarget,
): SidebarRowMenuEntry {
  return {
    kind: "submenu",
    id: "notifications",
    render: (surface) => <NotificationWatch {...target} surface={surface} />,
  };
}
