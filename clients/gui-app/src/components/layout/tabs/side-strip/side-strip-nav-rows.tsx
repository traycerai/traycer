import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { createPortal } from "react-dom";
import { HeaderNotificationsBell } from "@/components/layout/header/header-actions";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useStatusColumn } from "@/lib/layout/status-column";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { Button } from "@/components/ui/button";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { cn } from "@/lib/utils";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import { useShownChord } from "@/stores/settings/keybinding-store";
import {
  SIDE_TAB_LEADING_CLASS,
  SIDE_TAB_TITLE_CLASS,
} from "./side-strip-tokens";

/**
 * The strip's bell. On the iPhone Duo it is on the rail instead
 * (`RailNotifications`). In the phone shell's hidden sidebar a tap puts the
 * sidebar away and opens the sheet, which needs nothing on screen to open from.
 */
export function StripNotifications(): ReactNode {
  const form = useMobileStripForm();
  const column = useStatusColumn();
  const admitted = useAuthStore((state) => admitsLocalPlane(state.status));
  if (form === null || (form === "expanded" && column === null)) {
    return <HeaderNotificationsBell />;
  }
  if (column !== null || !admitted) return null;
  return (
    <span className="contents" data-sidebar-pick="">
      <MobileNotificationsButton />
    </span>
  );
}

/**
 * New Task: the button that closes the phone shell's nav list. A
 * row lined up with the nav rows, its shortcut trailing; on the open Duo, a
 * round button on the rail at the screen's right. Solid primary in every view:
 * the strip always keeps one primary action.
 */
export function SideStripNewTask(props: {
  readonly onNewTab: () => void;
}): ReactNode {
  const chord = useShownChord("epic.new");
  const railSlot = useMobileHeaderStore((state) => state.newTaskSlot);
  if (railSlot !== null) {
    return createPortal(
      <Button
        type="button"
        size="icon-round"
        data-testid="side-strip-new-task"
        aria-label={NEW_TASK_LABEL}
        onClick={props.onNewTab}
      >
        <Plus aria-hidden />
      </Button>,
      railSlot,
    );
  }
  return (
    <Button
      type="button"
      size="nav-row"
      // Non-editable chrome, dimmed while a layout session is live (4.2).
      data-layout-passive
      data-sidebar-pick=""
      data-testid="side-strip-new-task"
      onClick={props.onNewTab}
      className="w-full"
    >
      <Plus aria-hidden className={cn(SIDE_TAB_LEADING_CLASS, "shrink-0")} />
      <span
        data-testid="side-strip-new-task-label"
        className={cn(
          SIDE_TAB_TITLE_CLASS,
          "min-w-0 flex-1 truncate text-left",
        )}
      >
        {NEW_TASK_LABEL}
      </span>
      {chord === null ? null : (
        <span className="shrink-0 text-ui-xs font-normal text-primary-foreground/70">
          {formatChordForDisplay(chord)}
        </span>
      )}
    </Button>
  );
}

const NEW_TASK_LABEL = "New Task";
