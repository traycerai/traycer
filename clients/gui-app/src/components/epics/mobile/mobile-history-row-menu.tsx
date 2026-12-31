import type { ReactNode } from "react";
import {
  ListChecks,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { historyItemIsOrganizable } from "@/components/epics/history-row-facts";
import { MenuItemText } from "@/components/epics/history-row-menu";
import {
  useHistoryRowPin,
  type HistoryRowRights,
} from "@/components/epics/use-history-row";
import { TaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import { TaskSpendLimitMenuItem } from "@/components/task-bots/task-spend-limit-menu-item";
import { TaskTypeMenu } from "@/components/task-bots/task-type-menu";
import { TaskMoveSubmenu } from "@/components/task-move/task-move-submenu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface MobileHistoryRowMenuProps {
  readonly item: HistoryItem;
  readonly displayTitle: string;
  readonly rights: HistoryRowRights;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly isRenaming: boolean;
  readonly titleBusy: boolean;
  /** False where the open tray has a Delete already. */
  readonly hasDelete: boolean;
  readonly isPinPending: boolean;
  readonly onTogglePinned: () => void;
  readonly onRename: () => void;
  readonly onSelect: () => void;
  readonly onDelete: () => void;
}

/**
 * Everything a row can do besides opening. The swipe's More opens it, and so
 * does its own "⋯", which is how a screen reader or a keyboard gets here
 * without swiping.
 *
 * The "⋯" is one transparent pixel wide until it is focused, or until a mouse
 * is over the row in a narrow desktop window. It is not `sr-only`: VoiceOver
 * presses a control by touching its centre, and a clipped element can't be
 * touched. It also opens on `click`, since an assistive press may come with no
 * pointer events.
 */
export function MobileHistoryRowMenu(
  props: MobileHistoryRowMenuProps,
): ReactNode {
  const { item, rights } = props;
  const pin = useHistoryRowPin(item);
  const isPhase = item.taskType === "phase";
  return (
    <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Actions for ${props.displayTitle}`}
          className="absolute inset-y-0 right-0 z-20 flex w-px items-center justify-center overflow-hidden rounded-md text-muted-foreground opacity-0 outline-none group-hover/history-row:w-[44px] group-hover/history-row:bg-background group-hover/history-row:opacity-100 focus-visible:w-[44px] focus-visible:bg-background focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          onClick={() => props.onOpenChange(true)}
        >
          <MoreHorizontal className="size-4 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max max-w-64 min-w-50 [&_[role^=menuitem]]:min-h-[44px]"
        // Rename puts the caret in the row's title, and focus going back to
        // the "⋯" would end the edit.
        onCloseAutoFocus={(event) => {
          if (props.isRenaming) event.preventDefault();
        }}
      >
        {isPhase ? null : (
          <>
            <DropdownMenuItem
              disabled={pin.unavailable !== null || props.isPinPending}
              onSelect={props.onTogglePinned}
            >
              {item.isPinned ? <PinOff /> : <Pin />}
              <MenuItemText reason={pin.unavailable}>
                {item.isPinned ? "Unpin" : "Pin"}
              </MenuItemText>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!rights.canEditTitle || props.titleBusy}
              onSelect={props.onRename}
            >
              <Pencil />
              Rename
            </DropdownMenuItem>
          </>
        )}
        <OrganizeItems item={item} canEdit={rights.canEditTitle} />
        <DropdownMenuItem
          disabled={!rights.canDeleteItem}
          onSelect={props.onSelect}
        >
          <ListChecks />
          Select
        </DropdownMenuItem>
        {props.hasDelete ? (
          <DropdownMenuItem
            variant="destructive"
            disabled={!rights.canDeleteItem}
            onSelect={props.onDelete}
          >
            <Trash2 />
            <MenuItemText
              reason={
                rights.canDeleteItem ? null : rights.deleteDisabledTooltip
              }
            >
              Delete
            </MenuItemText>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Labels, Type and Move to, for a task the account holds. */
function OrganizeItems(props: {
  readonly item: HistoryItem;
  readonly canEdit: boolean;
}): ReactNode {
  const { item, canEdit } = props;
  if (!historyItemIsOrganizable(item)) return null;
  return (
    <>
      <TaskOrganizationMenu
        taskId={item.epicId}
        canEdit={canEdit}
        title={item.title}
        dropdown
        includeType={false}
        rightsUnknown={false}
      />
      <DropdownMenuSeparator />
      <TaskTypeMenu taskId={item.epicId} canEdit={canEdit} dropdown />
      <TaskSpendLimitMenuItem taskId={item.epicId} canEdit={canEdit} dropdown />
      {/* Nothing may follow it, and a menu does not end on a divider. */}
      <DropdownMenuSeparator className="last:hidden" />
      <TaskMoveSubmenu
        taskId={item.epicId}
        title={item.title}
        source={{
          teamId: item.teamId ?? null,
          permissionRole: item.permissionRole,
        }}
        dropdown
      />
    </>
  );
}
