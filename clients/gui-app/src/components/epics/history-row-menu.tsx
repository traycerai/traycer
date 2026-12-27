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
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

/**
 * A task row's menu: the desktop row's ⋯ button and right click, and the held
 * row of the phone's task list. An action that is null is one the list does not
 * offer.
 */
export function HistoryRowMenuItems(props: {
  readonly item: HistoryItem;
  readonly rights: HistoryRowRights;
  readonly isOpen: boolean;
  readonly isRenameBlocked: boolean;
  readonly isPinPending: boolean;
  /** Drawn in a dropdown menu rather than a context menu. */
  readonly dropdown: boolean;
  readonly onRename: (() => void) | null;
  readonly onSelect: (() => void) | null;
  readonly onSetPinned: ((epicId: string, pinned: boolean) => void) | null;
  /** Null where this app opens no second window. */
  readonly onOpenInNewWindow: (() => void) | null;
  /** Null for a task with no worktrees to sweep. */
  readonly onSweep: (() => void) | null;
  readonly onDelete: (() => void) | null;
}): ReactNode {
  const { item, rights, dropdown, onSetPinned } = props;
  const isPhase = item.taskType === "phase";
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  const pin = useHistoryRowPin(item);
  return (
    <>
      {isPhase || props.onRename === null ? null : (
        <Item
          disabled={!rights.canEditTitle || props.isRenameBlocked}
          onSelect={props.onRename}
          data-testid="epics-list-row-rename-menu"
        >
          <Pencil />
          Rename
        </Item>
      )}
      {props.onSelect === null ? null : (
        <Item
          disabled={!rights.canDeleteItem}
          onSelect={props.onSelect}
          data-testid="epics-list-row-select-menu"
        >
          <SquareCheck />
          Select
        </Item>
      )}
      {isPhase || onSetPinned === null ? null : (
        <Item
          disabled={pin.unavailable !== null || props.isPinPending}
          onSelect={() => onSetPinned(item.epicId, !item.isPinned)}
          data-testid="epics-list-row-pin-menu"
        >
          <Pin />
          <MenuItemText reason={pin.unavailable}>
            {item.isPinned ? "Unpin" : "Pin"}
          </MenuItemText>
        </Item>
      )}
      <HistoryTaskOrganizationMenu
        item={item}
        canEdit={rights.canEditTitle}
        dropdown={dropdown}
      />
      <HistoryOpenInBackgroundMenuItem
        item={item}
        isOpen={props.isOpen}
        dropdown={dropdown}
      />
      {props.onOpenInNewWindow === null ? null : (
        <HistoryOpenInNewWindowMenuItem onSelect={props.onOpenInNewWindow} />
      )}
      <RemovalItems
        rights={rights}
        dropdown={dropdown}
        onSweep={props.onSweep}
        onDelete={props.onDelete}
      />
    </>
  );
}

/** What takes something away, set apart at the end of the menu. */
function RemovalItems(props: {
  readonly rights: HistoryRowRights;
  readonly dropdown: boolean;
  readonly onSweep: (() => void) | null;
  readonly onDelete: (() => void) | null;
}): ReactNode {
  const { rights, dropdown, onSweep, onDelete } = props;
  if (onSweep === null && onDelete === null) return null;
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator;
  return (
    <>
      <Separator />
      {onSweep === null ? null : (
        <Item onSelect={onSweep} data-testid="epics-list-row-sweep-menu">
          <Paintbrush />
          Sweep Worktrees…
        </Item>
      )}
      {onDelete === null ? null : (
        <Item
          variant="destructive"
          disabled={!rights.canDeleteItem}
          onSelect={onDelete}
          data-testid="epics-list-row-delete-menu"
        >
          <Trash2 />
          <MenuItemText
            reason={rights.canDeleteItem ? null : rights.deleteDisabledTooltip}
          >
            Delete
          </MenuItemText>
        </Item>
      )}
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
