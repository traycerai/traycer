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
import {
  historyPinUnavailableTooltip,
  type HistoryPinUnavailableReason,
} from "@/components/epics/history-pin-availability";
import { TaskOrganizationMenu } from "@/components/organization/task-organization-menu";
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
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly pinUnavailableReason: HistoryPinUnavailableReason | null;
  readonly canRename: boolean;
  readonly isRenaming: boolean;
  readonly titleBusy: boolean;
  readonly canSelect: boolean;
  /** Null where Delete sits beside the menu already, or can't be done. */
  readonly onDelete: (() => void) | null;
  readonly onTogglePinned: () => void;
  readonly onRename: () => void;
  readonly onSelect: () => void;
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
  const { item } = props;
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
        {props.pinUnavailableReason === "phase" ? null : (
          <DropdownMenuItem
            disabled={props.pinUnavailableReason !== null}
            onSelect={props.onTogglePinned}
          >
            {item.isPinned ? <PinOff /> : <Pin />}
            <span className="flex min-w-0 flex-col">
              {item.isPinned ? "Unpin" : "Pin"}
              {props.pinUnavailableReason === null ? null : (
                <span className="text-ui-xs text-muted-foreground">
                  {historyPinUnavailableTooltip(props.pinUnavailableReason)}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        )}
        {props.canRename ? (
          <DropdownMenuItem
            disabled={props.titleBusy}
            onSelect={props.onRename}
          >
            <Pencil />
            Rename
          </DropdownMenuItem>
        ) : null}
        <OrganizeItems item={item} canEdit={props.canRename} />
        {props.canSelect ? (
          <DropdownMenuItem onSelect={props.onSelect}>
            <ListChecks />
            Select
          </DropdownMenuItem>
        ) : null}
        {props.onDelete === null ? null : (
          <DropdownMenuItem variant="destructive" onSelect={props.onDelete}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        )}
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
  if (item.taskType === "phase" || item.isLocalHome || item.isPreservedOrphan) {
    return null;
  }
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
