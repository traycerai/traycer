import type { ReactNode } from "react";
import {
  ChatFilterMenu,
  type ViewMenuTriggerLook,
} from "@/components/epic-canvas/sidebar/epic-sidebar-filter-menu";
import { useHeaderMenuPlacement } from "@/components/layout/column-edge-context";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { useChatArchiveSupported } from "@/hooks/epic/use-chat-archive-support";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useBotsWorkersView,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";

const TRIGGER_TEST_ID = "task-panel-bots-filter";

/** Keeps the menu open, so the person can set more than one option. */
function keepMenuOpen(event: Event): void {
  event.preventDefault();
}

/**
 * The Bots panel's filter: each bot's workers listed under it and only the
 * ones at work among them, then the workers' ordering, archive view and
 * ownership.
 */
function BotsFilterMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly trigger: ViewMenuTriggerLook;
  readonly side: "top" | "right" | "bottom" | "left";
  readonly align: "start" | "end";
  readonly avoidCollisions: boolean;
}): ReactNode {
  const { epicId } = props;
  const view = useBotsWorkersView(epicId);
  const canArchive = useChatArchiveSupported();
  const setView = (showWorkers: boolean, workingOnly: boolean): void => {
    useLeftPanelStore
      .getState()
      .setBotsWorkersView(epicId, { showWorkers, workingOnly });
  };
  const workingOnly = view.showWorkers && view.workingOnly;
  return (
    <ChatFilterMenu
      epicId={epicId}
      tabId={props.tabId}
      canArchive={canArchive}
      panelId="bots"
      workersCount={Number(view.showWorkers) + Number(workingOnly)}
      trigger={props.trigger}
      side={props.side}
      align={props.align}
      avoidCollisions={props.avoidCollisions}
      workersItems={
        <>
          <DropdownMenuCheckboxItem
            checked={view.showWorkers}
            onSelect={keepMenuOpen}
            onCheckedChange={(checked) => {
              setView(checked, view.workingOnly);
            }}
          >
            Show workers
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={workingOnly}
            disabled={!view.showWorkers}
            onSelect={keepMenuOpen}
            onCheckedChange={(checked) => {
              setView(view.showWorkers, checked);
            }}
          >
            Working only
          </DropdownMenuCheckboxItem>
        </>
      }
    />
  );
}

/** The filter in the Bots panel's header on the desktop rail. */
export function BotsRailFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const placement = useHeaderMenuPlacement();
  return (
    <BotsFilterMenu
      epicId={props.epicId}
      tabId={props.tabId}
      trigger={{ variant: "muted", size: "icon-sm", testId: TRIGGER_TEST_ID }}
      side={placement.side}
      align={placement.align}
      avoidCollisions={placement.avoidCollisions}
    />
  );
}

/** The filter beside the Bots list's own heading, in the phone's drawer. */
export function BotsListFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const phone = useIsMobileViewport();
  return (
    <BotsFilterMenu
      epicId={props.epicId}
      tabId={props.tabId}
      trigger={{
        variant: "ghost",
        size: phone ? "icon-sm-touch" : "icon-xs",
        testId: TRIGGER_TEST_ID,
      }}
      side="bottom"
      align="start"
      avoidCollisions
    />
  );
}
