import { useRef, useState, type ReactNode } from "react";
import { ChevronRight, Tag } from "lucide-react";
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useOrganization } from "@/hooks/organization/organization-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import {
  TaskLabelsPanel,
  type TaskLabelsPanelHandle,
  type TaskLabelsTarget,
} from "./task-labels-panel";
import { useWideSubmenu } from "./use-wide-submenu";

type TaskLabelsSubmenuProps = TaskLabelsTarget & {
  /** The task's title, which the phone's sheet names. */
  readonly title: string | undefined;
  /** Drawn in a dropdown menu rather than a context menu. */
  readonly dropdown: boolean;
};

/**
 * A task menu's Labels. On a desktop it opens the Labels panel beside the
 * menu; on a phone, the same panel as a sheet from the bottom of the screen.
 */
export function TaskLabelsSubmenu(props: TaskLabelsSubmenuProps): ReactNode {
  const mobile = useIsMobileViewport();
  return mobile ? (
    <TaskLabelsSheetItem {...props} />
  ) : (
    <TaskLabelsPanelSubmenu {...props} />
  );
}

function TaskLabelsPanelSubmenu(props: TaskLabelsSubmenuProps): ReactNode {
  const Sub = props.dropdown ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = props.dropdown
    ? DropdownMenuSubTrigger
    : ContextMenuSubTrigger;
  const SubContent = props.dropdown
    ? DropdownMenuSubContent
    : ContextMenuSubContent;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const panelHandle = useRef<TaskLabelsPanelHandle>(null);
  const {
    ref: contentRef,
    className: wideClassName,
    onFocusOutside,
  } = useWideSubmenu();
  // Escape steps back one level: from the panel to its row in the menu.
  const exit = (): void => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  return (
    <Sub open={open} onOpenChange={setOpen}>
      <SubTrigger ref={triggerRef}>
        <Tag />
        Labels
      </SubTrigger>
      <SubContent
        ref={contentRef}
        className={cn(wideClassName, "min-w-56 max-w-xs")}
        onFocusOutside={(event) => {
          onFocusOutside(event);
          // While a label is being edited, the menu beside the panel never
          // takes the keyboard: Radix focuses each of its rows the pointer
          // rests on, so typing would land in the menu and Enter would run
          // that row. The panel stays open and focus goes straight back to
          // where it was in the panel, or to the name field.
          const panel = contentRef.current;
          const editor =
            panel?.querySelector("[data-labels-panel-editor]") ?? null;
          if (panel === null || editor === null) return;
          event.preventDefault();
          const left = event.detail.originalEvent.relatedTarget;
          const back =
            left instanceof HTMLElement && panel.contains(left)
              ? left
              : editor.querySelector<HTMLElement>("[data-labels-panel-home]");
          back?.focus({ preventScroll: true });
        }}
        onPointerEnter={(event) => {
          // Radix gives focus to each menu row the pointer crosses, the
          // "Labels" row included: back in the panel, its field takes it.
          if (!event.currentTarget.contains(document.activeElement))
            event.currentTarget
              .querySelector<HTMLElement>("[data-labels-panel-home]")
              ?.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          // Never the whole menu at once. Inside the panel, the panel steps
          // back itself; from the menu beside it, it is asked to.
          event.preventDefault();
          const inside =
            event.target instanceof Node &&
            contentRef.current?.contains(event.target) === true;
          if (!inside) panelHandle.current?.escape();
        }}
        onFocus={(event) => {
          // The submenu itself takes focus as the keyboard opens it, and as a
          // pointer leaves the Factory row; a key there would reach the
          // menu's own typeahead. Default-prevented, Radix does not go on to
          // hand that focus to the panel's first menu item (Factory).
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          event.currentTarget
            .querySelector<HTMLElement>("[data-labels-panel-home]")
            ?.focus({ preventScroll: true });
        }}
      >
        <TaskLabelsPanel
          target={props}
          surface={{ kind: "menu", dropdown: props.dropdown }}
          autoFocusSearch
          onExit={exit}
          handleRef={panelHandle}
        />
      </SubContent>
    </Sub>
  );
}

/** A phone has no room beside its menu: Labels opens a sheet instead. */
function TaskLabelsSheetItem(props: TaskLabelsSubmenuProps): ReactNode {
  const Item = props.dropdown ? DropdownMenuItem : ContextMenuItem;
  const organization = useOrganization();
  return (
    <Item
      onSelect={() =>
        organization?.openDialog({
          kind: "task-labels-sheet",
          taskId: props.taskId,
          title: props.title,
          // Only a tab's menu has the pool fallback, and a tab's rights can
          // still be on their way: the sheet reads them itself.
          rights: props.poolLabelFallback
            ? { kind: "tab" }
            : { kind: "row", canEdit: props.canEdit },
        })
      }
    >
      <Tag />
      Labels
      <ChevronRight className="ml-auto" />
    </Item>
  );
}
