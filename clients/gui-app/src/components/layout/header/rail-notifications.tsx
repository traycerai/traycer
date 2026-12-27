import type { ReactNode } from "react";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { HeaderNotificationsBell } from "@/components/layout/header/header-actions";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { useStatusColumn } from "@/lib/layout/status-column";
import { cn } from "@/lib/utils";
import "./mobile-header-controls.css";

/**
 * The iPhone Duo's bell: first in the column beside the content, however the
 * phone is held. Outside the header, so it stays when the keyboard sends the
 * other controls back there or takes the header's row. Upright and closed there
 * is no room for a center beside it, and it opens the sheet.
 */
export function RailNotifications(): ReactNode {
  const column = useStatusColumn();
  const upright = useMobileStripForm() === null;
  if (column === null) return null;
  const left = column === "closed-left";
  return (
    <div
      data-mobile-rail-bell={column}
      data-mobile-shell-touch-scope=""
      className={cn(
        "fixed z-20 flex justify-center",
        left ? "left-0 w-safe-left" : "right-0 w-safe-right",
      )}
    >
      {upright ? (
        <MobileNotificationsButton />
      ) : (
        <ColumnEdgeContext value={left ? "left" : "right"}>
          <HeaderNotificationsBell />
        </ColumnEdgeContext>
      )}
    </div>
  );
}
