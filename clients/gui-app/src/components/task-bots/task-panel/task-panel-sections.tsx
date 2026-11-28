import { useMemo, type ReactNode } from "react";
import { Bot } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { EpicLeftPanelSlots } from "@/components/epic-canvas/sidebar/epic-sidebar";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import { useSimulatorPanelAvailability } from "@/components/epic-canvas/sidebar/use-simulator-panel-availability";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useEpicStore } from "@/hooks/use-epic-store";
import { TUI_AGENT_HARNESS_LABELS } from "@/lib/artifacts/node-display";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  selectPrScopeHasItems,
  usePrPresenceStore,
} from "@/stores/epics/pr-presence-store";
import type { TuiAgentProjection } from "@/stores/epics/open-epic/types";
import { PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { panelTimeLabel } from "./task-thread-state";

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

/** The task's pull requests, when it has any, over its working-tree diff. */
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
      {hasPullRequests ? (
        <TaskPanelSection
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="pull-requests"
          fill
        />
      ) : null}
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

function TaskTerminalAgents(props: { readonly tabId: string }): ReactNode {
  const terminalAgents = useEpicStore((state) => state.tuiAgents);
  const { openTile } = useEpicTileNavigation();
  const now = useSampledNow();
  const agents = useMemo(() => {
    const rows: TuiAgentProjection[] = [];
    for (const id of terminalAgents.allIds) {
      if (!Object.hasOwn(terminalAgents.byId, id)) continue;
      const agent = terminalAgents.byId[id];
      if (agent.archivedAt === null) rows.push(agent);
    }
    return rows.sort((left, right) => right.updatedAt - left.updatedAt);
  }, [terminalAgents]);
  if (agents.length === 0) return null;
  return (
    <section
      className="flex max-h-1/3 min-h-0 flex-none flex-col border-b border-border/60"
      data-testid="task-panel-section-terminal-agents"
    >
      <PanelGroupHeading
        label="Terminal agents"
        count={agents.length}
        action={null}
      />
      <div className="flex min-h-0 flex-col overflow-auto pb-1">
        {agents.map((agent) => {
          const name = displayTitle(agent.title, "agent");
          return (
            <PanelRow
              key={agent.id}
              testId="task-panel-terminal-agent-row"
              lead={<Bot className="size-3.5" />}
              title={name}
              bold={false}
              subtitle={
                agent.harnessId === null ? null : (
                  <span className="truncate">
                    {TUI_AGENT_HARNESS_LABELS[agent.harnessId]}
                  </span>
                )
              }
              right={<span>{panelTimeLabel(agent.updatedAt, now)}</span>}
              active={false}
              onClick={() => {
                openTile(
                  tileIntent(
                    {
                      id: agent.id,
                      instanceId: uuidv4(),
                      type: "terminal-agent",
                      name,
                      hostId: agent.hostId,
                    },
                    { tabId: props.tabId },
                    "explicit",
                    "direct_ui",
                  ),
                  "user",
                );
              }}
            />
          );
        })}
      </div>
    </section>
  );
}
