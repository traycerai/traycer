import {
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { SwitcherRenameDialog } from "@/components/epic-canvas/mobile/switcher-rename-dialog";
import {
  SwitcherRowMenuGate,
  type SwitcherRowMenu,
} from "@/components/epic-canvas/mobile/switcher-row-menu-gate";
import type { SwitcherRowMenuHandle } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { HistoryRowMenuItems } from "@/components/epics/history-row-menu";
import { useHistoryTitleCommit } from "@/components/epics/history-title-rename";
import { useHistoryRowRights } from "@/components/epics/use-history-row";
import type { HistoryRowActions } from "@/components/epics/use-history-row-actions";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsEpicDeleteInFlight } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { useRegisteredTaskTitleBusy } from "@/hooks/epic/use-write-field-busy";

/** What the list does for its rows' menus. */
export interface SidebarTaskRowActions extends Pick<
  HistoryRowActions,
  "requestDelete" | "requestSweep" | "setPinned" | "pendingSetPinnedEpicIds"
> {
  readonly canSweep: (item: HistoryItem) => boolean;
}

interface SidebarTaskRowMenuProps {
  readonly item: HistoryItem;
  /** One of the window's tabs shows the task. */
  readonly isOpen: boolean;
  readonly actions: SidebarTaskRowActions;
  /** How the held row opens the menu (`SwitcherRowMenuPress`). */
  readonly pressHandle: Ref<SwitcherRowMenuHandle>;
}

/**
 * The menu a held task row opens in the phone's task list: History's row menu,
 * without Select, which needs History's selection. A task being deleted offers
 * nothing.
 */
export function SidebarTaskRowMenu(props: SidebarTaskRowMenuProps): ReactNode {
  const { item } = props;
  const isDeleteInFlight = useIsEpicDeleteInFlight(item.epicId);
  if (isDeleteInFlight) return null;
  return (
    <SwitcherRowMenuGate
      nodeId={item.epicId}
      name={historyItemDisplayTitle(item)}
      pressHandle={props.pressHandle}
    >
      {(menu) => (
        <SidebarTaskRowMenuBody
          item={item}
          isOpen={props.isOpen}
          actions={props.actions}
          {...menu}
        />
      )}
    </SwitcherRowMenuGate>
  );
}

function SidebarTaskRowMenuBody(
  props: Omit<SidebarTaskRowMenuProps, "pressHandle"> & SwitcherRowMenu,
): ReactNode {
  const { item, actions } = props;
  const rights = useHistoryRowRights(item);
  const titleBusy = useRegisteredTaskTitleBusy(item.epicId);
  const title = useHistoryTitleCommit(item);
  const [isRenaming, setIsRenaming] = useState(false);
  const { afterClose, onCloseAutoFocus } = useDialogAfterMenu(props.triggerRef);
  return (
    <>
      <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
        <DropdownMenuTrigger asChild>{props.trigger}</DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-max max-w-64 min-w-50"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <HistoryRowMenuItems
            item={item}
            rights={rights}
            isOpen={props.isOpen}
            isRenameBlocked={titleBusy}
            isPinPending={actions.pendingSetPinnedEpicIds.has(item.epicId)}
            dropdown
            onRename={afterClose(() => {
              title.begin();
              setIsRenaming(true);
            })}
            onSelect={null}
            onSetPinned={actions.setPinned}
            onOpenInNewWindow={null}
            onSweep={
              actions.canSweep(item)
                ? afterClose(() => actions.requestSweep(item.epicId))
                : null
            }
            onDelete={afterClose(() => actions.requestDelete([item.epicId]))}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <SwitcherRenameDialog
        open={isRenaming}
        onOpenChange={setIsRenaming}
        title="Rename task"
        initialValue={item.title}
        nodeId={item.epicId}
        submitDisabled={titleBusy || !rights.canEditTitle}
        onSubmit={(next) => {
          setIsRenaming(false);
          title.commit(next);
        }}
      />
    </>
  );
}

/**
 * Opens a menu entry's dialog once the menu has closed and given focus to its
 * trigger: a dialog gives focus back to what held it as it opened.
 */
function useDialogAfterMenu(triggerRef: RefObject<HTMLButtonElement | null>): {
  readonly afterClose: (openDialog: () => void) => () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
} {
  const openDialogRef = useRef<(() => void) | null>(null);
  return {
    afterClose: (openDialog) => () => {
      openDialogRef.current = openDialog;
    },
    onCloseAutoFocus: (event) => {
      const openDialog = openDialogRef.current;
      if (openDialog === null) return;
      openDialogRef.current = null;
      event.preventDefault();
      triggerRef.current?.focus({ preventScroll: true });
      openDialog();
    },
  };
}
