import type { CSSProperties, ReactNode } from "react";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { HeaderNotificationsBell } from "@/components/layout/header/header-actions";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { useMobileQuestionEditingActive } from "@/hooks/ui/use-mobile-question-editing";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import {
  useClockReach,
  useStatusColumn,
  type StatusColumn,
} from "@/lib/layout/status-column";
import { cn } from "@/lib/utils";
import "./mobile-header-controls.css";

const RIGHT = { edge: "right", place: "right-0 w-safe-right" } as const;

/** Its column's edge and place; the strip across the top has neither. */
const PLACES: Readonly<
  Record<
    StatusColumn,
    { readonly edge: EdgeSide | null; readonly place: string | null }
  >
> = {
  open: RIGHT,
  "open-upright": { edge: null, place: null },
  "closed-upright": RIGHT,
  "closed-left": { edge: "left", place: "left-0 w-safe-left" },
  "closed-right": RIGHT,
};

/**
 * The iPhone Duo's bell: next to the clock, first in the column beside the
 * content or, open and upright, in the strip across the top. Upright and closed
 * there is no room for a center beside it, and it opens the sheet. While a
 * question's answer is typed only its card shows.
 */
export function RailNotifications(): ReactNode {
  const column = useStatusColumn();
  const clockReach = useClockReach();
  const upright = useMobileStripForm() === null;
  const questionEditing = useMobileQuestionEditingActive();
  if (column === null) return null;
  const { edge, place } = PLACES[column];
  return (
    <div
      hidden={questionEditing}
      style={{ "--clock-reach": clockReach } as CSSProperties}
      data-mobile-rail-bell={column}
      data-mobile-shell-touch-scope=""
      className={cn(
        "fixed z-20 flex justify-center pointer-coarse:touch-chrome",
        place,
      )}
    >
      {upright ? (
        <MobileNotificationsButton />
      ) : (
        <ColumnEdgeContext value={edge}>
          <HeaderNotificationsBell />
        </ColumnEdgeContext>
      )}
    </div>
  );
}
