import { isPreservedOrphanEpic } from "./preserved-orphan-epic";
import { useState, type ReactElement, type ReactNode } from "react";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { TabContextMenuContent } from "@/components/layout/tabs/tab-strip-context-menu";
import type { HeaderTab } from "@/stores/tabs/types";
import type { StripTabItem, StripTabItemInput } from "./use-strip-tab-item";

/** The tab's right-click (and long-press) menu around its trigger element. */
export function StripTabContextMenu(props: {
  readonly item: Pick<
    StripTabItem,
    | "displayTab"
    | "canEditTitle"
    | "titleBusy"
    | "canClose"
    | "close"
    | "rename"
    | "setTaskPinned"
  >;
  readonly input: StripTabItemInput;
  /** Items the surface adds for its own rows, above the tab's; `null` for none. */
  readonly leadingItems: ReactNode;
  readonly children: ReactElement;
}): ReactNode {
  const { item, input } = props;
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
        // A touch held until the menu opens ends in a click on the row as it
        // lifts. That click is the hold's, not a press that opens the task. A
        // pointer's own press closes the menu before its click arrives.
        onClickCapture={(event) => {
          if (!open) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {props.children}
      </ContextMenuTrigger>
      <TabContextMenuContent
        tab={item.displayTab}
        canClose={item.canClose}
        canCloseOtherTabs={input.canCloseOtherTabs}
        canOpenInNewWindow={input.canOpenInNewWindow}
        canEditTitle={item.canEditTitle}
        taskPinnedState={input.taskPinnedState}
        isTaskPinPending={input.isTaskPinPending}
        onClose={item.close}
        onCloseOtherTabs={input.onCloseOtherTabs}
        onDuplicateTab={input.onDuplicateTab}
        onOpenInNewWindow={input.onOpenInNewWindow}
        onSplitCommand={input.onSplitCommand}
        onEditTitle={item.titleBusy ? null : item.rename.startEditing}
        onSetTaskPinned={(pinned) => item.setTaskPinned(pinned, null)}
        onSetAddressedTaskPinned={item.setTaskPinned}
        leadingItems={props.leadingItems}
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
