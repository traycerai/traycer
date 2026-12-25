import type { ReactNode } from "react";
import { Bell, Plus } from "lucide-react";
import { createPortal } from "react-dom";
import { HeaderNotificationsBell } from "@/components/layout/header/header-actions";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { cn } from "@/lib/utils";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import { useShownChord } from "@/stores/settings/keybinding-store";
import {
  SIDE_STRIP_SECTION_LABEL_CLASS,
  SIDE_TAB_LEADING_CLASS,
  SIDE_TAB_TITLE_CLASS,
} from "./side-strip-tokens";

/**
 * The strip's bell. On the open Duo's rail it is drawn there, first, whatever
 * the sidebar's state, and the strip's row keeps no place for it; its center
 * opens toward the content. Otherwise, in the phone shell's hidden sidebar it
 * is drawn in the header instead, beside the sidebar button, until the sidebar
 * slides in over it: one bell, so one center opens. Its place in the strip's
 * row keeps a still glyph meanwhile, which is what a finger pulling the
 * sidebar out sees.
 */
export function StripNotifications(): ReactNode {
  const slot = useMobileHeaderStore((state) => state.notificationSlot);
  const over = useMobileNavStore((state) => state.open);
  const admitted = useAuthStore((state) => admitsLocalPlane(state.status));
  const railSlot = useMobileHeaderStore((state) => state.railNotificationSlot);
  if (railSlot !== null) {
    return createPortal(
      <ColumnEdgeContext value="right">
        <HeaderNotificationsBell />
      </ColumnEdgeContext>,
      railSlot,
    );
  }
  if (slot === null || over || !admitted) {
    // The center opens from the header's bell, not over the sidebar, so a tap
    // on this one puts the sidebar away as History's does.
    return (
      <span className="contents" data-sidebar-pick="">
        <HeaderNotificationsBell />
      </span>
    );
  }
  return (
    <>
      {createPortal(
        <ColumnEdgeContext value={null}>
          <HeaderNotificationsBell />
        </ColumnEdgeContext>,
        slot,
      )}
      <span aria-hidden className="flex size-10 items-center justify-center">
        <Bell className="size-4 text-muted-foreground" />
      </span>
    </>
  );
}

/**
 * New Task: the button that closes the phone shell's nav list, after Home. A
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

/** "Tasks" and the task count, above the task rows. */
export function SideStripTasksLabel(props: {
  readonly count: number;
}): ReactNode {
  return (
    <div
      data-testid="side-strip-tasks-label"
      className={cn(
        SIDE_STRIP_SECTION_LABEL_CLASS,
        "flex items-center text-muted-foreground",
      )}
    >
      <span className="min-w-0 flex-1">Tasks</span>
      <span className="tabular-nums">{props.count}</span>
    </div>
  );
}
