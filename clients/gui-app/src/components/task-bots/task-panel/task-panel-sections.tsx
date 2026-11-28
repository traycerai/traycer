import type { ReactNode } from "react";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { EpicLeftPanelSlots } from "@/components/epic-canvas/sidebar/epic-sidebar";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import { useSimulatorPanelAvailability } from "@/components/epic-canvas/sidebar/use-simulator-panel-availability";
import { cn } from "@/lib/utils";
import {
  selectPrScopeHasItems,
  usePrPresenceStore,
} from "@/stores/epics/pr-presence-store";
import { PanelGroupHeading } from "./task-panel-parts";
import { TaskTerminalAgents } from "./task-terminal-agents";

/**
 * Today's sidebar panel, drawn as a section of the task panel: its title and
 * header actions over its body. `fill` sections share the height left over;
 * the others take what their content needs.
 */
export function TaskPanelSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: LeftPanelId;
  readonly fill: boolean;
}): ReactNode {
  const { epicId, tabId } = props;
  return (
    <EpicLeftPanelSlots panelId={props.panelId}>
      {(panel) => (
        <section
          className={cn(
            "flex min-h-0 flex-col border-b border-border/60 last:border-b-0",
            props.fill ? "flex-1" : "flex-none",
          )}
          data-testid={`task-panel-section-${props.panelId}`}
        >
          <PanelGroupHeading
            label={panel.title}
            count={null}
            action={
              panel.Actions === null ? null : (
                <panel.Actions epicId={epicId} tabId={tabId} mode="normal" />
              )
            }
          />
          {panel.Subtitle === null ? null : (
            <div className="px-2 pb-1">
              <panel.Subtitle epicId={epicId} tabId={tabId} />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col overflow-auto">
            <panel.Body epicId={epicId} tabId={tabId} />
          </div>
        </section>
      )}
    </EpicLeftPanelSlots>
  );
}

/**
 * The task's pull requests, when it has any, over its working-tree diff.
 *
 * The pull request section stays mounted while it is hidden: its body holds
 * the subscription that finds a task's first pull request and records it,
 * so it shows once the live list names one.
 */
export function TaskPanelChangesTab(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  // Pull request presence is recorded under the canvas host.
  const canvasHostId = useCanvasHostId();
  const hasPullRequests = usePrPresenceStore(
    selectPrScopeHasItems(canvasHostId, props.epicId),
  );
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="task-panel-changes"
    >
      <div
        className={cn(
          "min-h-0 flex-col",
          hasPullRequests ? "flex flex-1" : "hidden",
        )}
      >
        <TaskPanelSection
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="pull-requests"
          fill
        />
      </div>
      <TaskPanelSection
        epicId={props.epicId}
        tabId={props.tabId}
        panelId="git-diff"
        fill
      />
    </div>
  );
}

/** What runs in the task besides its bots and threads. */
export function TaskPanelOpenTab(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { localHostRunsSimulators, hasSimulatorRecords } =
    useSimulatorPanelAvailability();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="task-panel-open">
      <TaskTerminalAgents tabId={props.tabId} />
      <TaskPanelSection
        epicId={props.epicId}
        tabId={props.tabId}
        panelId="terminals"
        fill
      />
      <TaskPanelSection
        epicId={props.epicId}
        tabId={props.tabId}
        panelId="browsers"
        fill
      />
      {localHostRunsSimulators || hasSimulatorRecords ? (
        <TaskPanelSection
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="simulators"
          fill
        />
      ) : null}
    </div>
  );
}
