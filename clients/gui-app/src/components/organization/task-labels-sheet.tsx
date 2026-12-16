import { useId, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useTabTaskRights } from "@/components/layout/tabs/tab-task-rights";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import {
  TaskLabelsPanel,
  type TaskLabelsPanelHandle,
} from "./task-labels-panel";

export interface TaskLabelsSheetRequest {
  readonly taskId: string;
  readonly title: string | undefined;
  /**
   * Where the person's rights to change the task come from. A tab's are read
   * again while the sheet is open, as its permission read can land after the
   * sheet opened; a History row's came with the row.
   */
  readonly rights:
    | { readonly kind: "tab" }
    | { readonly kind: "row"; readonly canEdit: boolean };
}

/**
 * A task's Labels on a phone: the same panel a desktop menu opens beside
 * itself, as a sheet from the bottom of the screen.
 */
export function TaskLabelsSheet(props: {
  readonly request: TaskLabelsSheetRequest;
  readonly onClose: () => void;
  readonly returnFocusTo: HTMLElement | null;
}): ReactNode {
  // The sheet portals to <body>; re-assert the theme there, as every sheet does.
  const { resolvedTheme, themePreset } = useResolvedTheme();
  const panelRef = useRef<HTMLDivElement>(null);
  const panelHandle = useRef<TaskLabelsPanelHandle>(null);
  const descriptionId = useId();
  const { taskId, title, rights } = props.request;
  return (
    <Drawer
      direction="bottom"
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DrawerContent
        data-mobile-shell-touch-scope=""
        data-theme={themePreset}
        className={cn(resolvedTheme === "dark" && "dark", "max-h-[85dvh]")}
        aria-describedby={title === undefined ? undefined : descriptionId}
        onOpenAutoFocus={(event) => {
          // The sheet itself, not the search field: a phone would raise its
          // keyboard over the list.
          if (event.currentTarget instanceof HTMLElement)
            event.currentTarget.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          // The panel steps back one level at a time, from the header too,
          // and closes the sheet itself once nothing is open inside it.
          event.preventDefault();
          const inside =
            event.target instanceof Node &&
            panelRef.current?.contains(event.target) === true;
          if (!inside) panelHandle.current?.escape();
        }}
        onCloseAutoFocus={(event) => {
          const opener = props.returnFocusTo;
          if (!opener?.isConnected) return;
          // Opened from a menu item that has gone, so there is no trigger for
          // the sheet to give focus back to.
          event.preventDefault();
          opener.focus({ preventScroll: true });
        }}
      >
        <div className="flex items-center gap-3 border-b border-canvas-border/70 px-4 pt-2 pb-3">
          <div className="min-w-0 flex-1 break-words">
            <DrawerTitle>Labels</DrawerTitle>
            {title === undefined ? null : (
              <DrawerDescription id={descriptionId}>{title}</DrawerDescription>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={props.onClose}>
            Done
          </Button>
        </div>
        <div
          ref={panelRef}
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-safe-bottom-gutter"
        >
          {rights.kind === "tab" ? (
            <TabTaskLabelsPanel
              taskId={taskId}
              onClose={props.onClose}
              handleRef={panelHandle}
            />
          ) : (
            <TaskLabelsPanel
              target={{
                taskId,
                canEdit: rights.canEdit,
                poolLabelFallback: false,
                rightsUnknown: false,
              }}
              surface={{ kind: "sheet", onClose: props.onClose }}
              autoFocusSearch={false}
              onExit={props.onClose}
              handleRef={panelHandle}
            />
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** A tab's task, with the person's rights to it read as the tab's menu reads them. */
function TabTaskLabelsPanel(props: {
  readonly taskId: string;
  readonly onClose: () => void;
  readonly handleRef: RefObject<TaskLabelsPanelHandle | null>;
}): ReactNode {
  const rights = useTabTaskRights(props.taskId);
  return (
    <TaskLabelsPanel
      target={{
        taskId: props.taskId,
        canEdit: rights.canEdit,
        poolLabelFallback: true,
        rightsUnknown: rights.rightsUnknown,
      }}
      surface={{ kind: "sheet", onClose: props.onClose }}
      autoFocusSearch={false}
      onExit={props.onClose}
      handleRef={props.handleRef}
    />
  );
}
