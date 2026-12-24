import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { useTaskListTopButtonClass } from "@/components/layout/tabs/side-strip/task-list-in-drawer";
import { History } from "lucide-react";
import { useRouterState } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { isHistoryPath } from "@/stores/tabs/kinds/history";
import { useTabsStore } from "@/stores/tabs/store";
import {
  useSystemOverlayActive,
  useSystemTabModalActions,
} from "@/stores/tabs/use-system-tab-modal";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useShownChord } from "@/stores/settings/keybinding-store";

/**
 * Header trigger that opens History (`openHistory`): the modal on a wide
 * window, the `/epics` page on a phone, or the History tab the person opened
 * from the modal. Lit while any of them shows.
 */
export function HistoryButton() {
  const placement = useColumnOverlayPlacement("foot");
  const sizeClass = useTaskListTopButtonClass();
  const { openHistory } = useSystemTabModalActions();
  const historyOverlayActive = useSystemOverlayActive("history");
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isActive = isHistoryPath(pathname) || historyOverlayActive;
  // With History open as a tab the button selects that tab: no dialog.
  const heldAsTab = useTabsStore(
    (state) => state.systemTabs.history?.openedAsTab === true,
  );
  const chord = useShownChord("app.history.open");
  const tooltip =
    chord === null ? "History" : `History (${formatChordForDisplay(chord)})`;
  const onClick = () => {
    openHistory();
  };
  return (
    <TooltipWrapper
      label={tooltip}
      side={placement?.side ?? "top"}
      sideOffset={6}
      align={placement?.align}
    >
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        // Non-editable chrome, dimmed while a layout session is live (4.2).
        data-layout-passive
        data-sidebar-pick=""
        aria-label="History"
        aria-haspopup={heldAsTab ? undefined : "dialog"}
        aria-expanded={heldAsTab ? undefined : isActive}
        aria-pressed={heldAsTab ? isActive : undefined}
        data-testid="history-button"
        className={sizeClass}
        onClick={onClick}
      >
        <History className="size-4" />
      </Button>
    </TooltipWrapper>
  );
}
