import { isPreservedOrphanEpic } from "./preserved-orphan-epic";
import {
  useState,
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  TabContextMenuContent,
  type TaskListPinOverride,
} from "@/components/layout/tabs/tab-strip-context-menu";
import type { HeaderTab } from "@/stores/tabs/types";
import type { StripTabItem, StripTabItemInput } from "./use-strip-tab-item";
import { useMobileStripForm } from "./mobile-strip-form-context";
import { useTaskListInDrawer } from "./side-strip/task-list-in-drawer";

/** The tab's right-click (and long-press) menu around its trigger element. */
export function StripTabContextMenu(props: {
  readonly item: Pick<
    StripTabItem,
    | "displayTab"
    | "canEditTitle"
    | "renameDisabledReason"
    | "titleBusy"
    | "canClose"
    | "close"
    | "rename"
    | "setTaskPinned"
  >;
  readonly input: StripTabItemInput;
  /** Resolved pin state from the task list's Pinned block, when inside it. */
  readonly taskListPin?: TaskListPinOverride | null;
  readonly children: ReactElement;
}): ReactNode {
  const { item, input } = props;
  const mobileForm = useMobileStripForm();
  const inDrawer = useTaskListInDrawer();
  const [open, setOpen] = useState(false);
  return (
    // `modal={false}` is load-bearing for Edit Title. A modal menu keeps a
    // TRAPPED focus scope while it closes: the rename input mounts and focuses
    // inside the trigger (outside that scope), the scope pulls focus back, the
    // input blurs, and `useInlineRename` blur-commits and unmounts it before a
    // keystroke lands. Un-trapped, the input keeps the focus it takes on mount.
    <ContextMenu
      modal={false}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (
          !nextOpen ||
          input.tab.kind !== "epic" ||
          input.taskPinnedState?.pinnedKnown === true
        )
          return;
        if (
          (input.taskPinnedState?.home === "local" &&
            input.taskPinnedState.hostId === null) ||
          isPreservedOrphanEpic(input.tab.epicId)
        )
          return;
        input.onTaskPinMenuOpen(input.tab.epicId);
      }}
    >
      <ContextMenuTrigger
        asChild
        // A touch held until the menu opens ends, as it lifts, in a mouse
        // press and a click on the row. Both are the hold's: the press would
        // move focus to the row, which closes the menu, and the click would
        // open the task. A pointer's own press closes the menu before either.
        onMouseDownCapture={swallowWhile(open)}
        onClickCapture={swallowWhile(open)}
      >
        {props.children}
      </ContextMenuTrigger>
      <TabContextMenuContent
        tab={item.displayTab}
        canClose={item.canClose}
        canCloseOtherTabs={input.canCloseOtherTabs}
        canOpenInNewWindow={input.canOpenInNewWindow}
        canEditTitle={item.canEditTitle}
        renameDisabledReason={item.renameDisabledReason}
        showUnavailableRename={mobileForm === null && !inDrawer}
        taskPinnedState={input.taskPinnedState}
        taskListPin={props.taskListPin}
        isTaskPinPending={input.isTaskPinPending}
        onClose={item.close}
        onCloseOtherTabs={input.onCloseOtherTabs}
        onDuplicateTab={input.onDuplicateTab}
        onOpenInNewWindow={input.onOpenInNewWindow}
        onSplitCommand={input.onSplitCommand}
        onEditTitle={item.titleBusy ? null : item.rename.startEditing}
        onSetTaskPinned={(pinned) => item.setTaskPinned(pinned, null)}
        onSetAddressedTaskPinned={item.setTaskPinned}
      />
    </ContextMenu>
  );
}

/**
 * The inline rename input. Render it only while `item.rename.isEditing`: the
 * caller owns that gate, so a visual that falls back to the label on a null
 * title control never receives an element that renders nothing.
 */
export function StripTabTitleInput(props: {
  readonly item: Pick<StripTabItem, "rename">;
  readonly tab: HeaderTab;
  readonly className: string;
}): ReactNode {
  return (
    <input
      {...props.item.rename.inputProps}
      aria-label="Edit task title"
      data-testid={`tab-title-input-${props.tab.kind}-${props.tab.id}`}
      className={props.className}
    />
  );
}

/** A handler that stops an event, default and all, while `active`. */
function swallowWhile(active: boolean): (event: SyntheticEvent) => void {
  return (event) => {
    if (!active) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
