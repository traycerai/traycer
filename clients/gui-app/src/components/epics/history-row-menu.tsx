import type { ReactNode } from "react";
import { Paintbrush, Pencil, Pin, SquareCheck, Trash2 } from "lucide-react";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  HistoryOpenInBackgroundMenuItem,
  HistoryOpenInNewWindowMenuItem,
} from "@/components/epics/history-row-open-menu-items";
import {
  useHistoryRowPin,
  type HistoryRowRights,
} from "@/components/epics/use-history-row";
import { HistoryTaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";

/** A row's menu, the same from its ⋯ button and from a right click. */
export function HistoryRowMenuItems(props: {
  readonly item: HistoryItem;
  readonly rights: HistoryRowRights;
  readonly isOpen: boolean;
  readonly isRenameBlocked: boolean;
  readonly isPinPending: boolean;
  readonly onRename: () => void;
  readonly onSelect: () => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  /** Null where this app opens no second window. */
  readonly onOpenInNewWindow: (() => void) | null;
  /** Null for a task with no worktrees to sweep. */
  readonly onSweep: (() => void) | null;
  readonly onDelete: () => void;
}): ReactNode {
  const { item, rights } = props;
  const isPhase = item.taskType === "phase";
  const pin = useHistoryRowPin(item);
  return (
    <>
      {isPhase ? null : (
        <ContextMenuItem
          disabled={!rights.canEditTitle || props.isRenameBlocked}
          onSelect={props.onRename}
          data-testid="epics-list-row-rename-menu"
        >
          <Pencil />
          Rename
        </ContextMenuItem>
      )}
      <ContextMenuItem
        disabled={!rights.canDeleteItem}
        onSelect={props.onSelect}
        data-testid="epics-list-row-select-menu"
      >
        <SquareCheck />
        Select
      </ContextMenuItem>
      {isPhase ? null : (
        <ContextMenuItem
          disabled={pin.unavailable !== null || props.isPinPending}
          onSelect={() => props.onSetPinned(item.epicId, !item.isPinned)}
          data-testid="epics-list-row-pin-menu"
        >
          <Pin />
          <MenuItemText reason={pin.unavailable}>
            {item.isPinned ? "Unpin" : "Pin"}
          </MenuItemText>
        </ContextMenuItem>
      )}
      <HistoryTaskOrganizationMenu item={item} canEdit={rights.canEditTitle} />
      <HistoryOpenInBackgroundMenuItem item={item} isOpen={props.isOpen} />
      {props.onOpenInNewWindow === null ? null : (
        <HistoryOpenInNewWindowMenuItem onSelect={props.onOpenInNewWindow} />
      )}
      <ContextMenuSeparator />
      {props.onSweep === null ? null : (
        <ContextMenuItem
          onSelect={props.onSweep}
          data-testid="epics-list-row-sweep-menu"
        >
          <Paintbrush />
          Sweep Worktrees…
        </ContextMenuItem>
      )}
      <ContextMenuItem
        variant="destructive"
        disabled={!rights.canDeleteItem}
        onSelect={props.onDelete}
        data-testid="epics-list-row-delete-menu"
      >
        <Trash2 />
        <MenuItemText
          reason={rights.canDeleteItem ? null : rights.deleteDisabledTooltip}
        >
          Delete
        </MenuItemText>
      </ContextMenuItem>
    </>
  );
}

/** An item's name, with why it is off beneath: a disabled item has no tooltip. */
export function MenuItemText(props: {
  readonly reason: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="flex max-w-56 flex-col">
      <span>{props.children}</span>
      {props.reason === null ? null : (
        <span className="text-ui-xs">{props.reason}</span>
      )}
    </span>
  );
}
