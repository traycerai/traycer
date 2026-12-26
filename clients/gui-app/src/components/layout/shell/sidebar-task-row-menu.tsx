import type { ReactNode, Ref } from "react";
import {
  SwitcherRowMenuGate,
  type SwitcherRowMenu,
} from "@/components/epic-canvas/mobile/switcher-row-menu-gate";
import type { SwitcherRowMenuHandle } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { HistoryRowMenuItems } from "@/components/epics/history-row-menu";
import { useHistoryRowRights } from "@/components/epics/use-history-row";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsEpicDeleteInFlight } from "@/hooks/epic/use-epic-batch-delete-mutation";

interface SidebarTaskRowMenuProps {
  readonly item: HistoryItem;
  /** One of the window's tabs shows the task. */
  readonly isOpen: boolean;
  /** How the held row opens the menu (`SwitcherRowMenuPress`). */
  readonly pressHandle: Ref<SwitcherRowMenuHandle>;
}

/**
 * The menu a held task row opens in the phone's task list: History's row menu,
 * without the actions only History's page carries out. A phase has none of the
 * rest, and a task being deleted offers nothing.
 */
export function SidebarTaskRowMenu(props: SidebarTaskRowMenuProps): ReactNode {
  const { item } = props;
  const isDeleteInFlight = useIsEpicDeleteInFlight(item.epicId);
  if (item.taskType === "phase" || isDeleteInFlight) return null;
  return (
    <SwitcherRowMenuGate
      nodeId={item.epicId}
      name={historyItemDisplayTitle(item)}
      pressHandle={props.pressHandle}
    >
      {(menu) => (
        <SidebarTaskRowMenuBody item={item} isOpen={props.isOpen} {...menu} />
      )}
    </SwitcherRowMenuGate>
  );
}

function SidebarTaskRowMenuBody(
  props: Omit<SidebarTaskRowMenuProps, "pressHandle"> & SwitcherRowMenu,
): ReactNode {
  const rights = useHistoryRowRights(props.item);
  return (
    <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
      <DropdownMenuTrigger asChild>{props.trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max max-w-64 min-w-50">
        <HistoryRowMenuItems
          item={props.item}
          rights={rights}
          isOpen={props.isOpen}
          isRenameBlocked={false}
          isPinPending={false}
          dropdown
          onRename={null}
          onSelect={null}
          onSetPinned={null}
          onOpenInNewWindow={null}
          onSweep={null}
          onDelete={null}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
