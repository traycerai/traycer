import { useMemo, type ReactNode } from "react";
import { Bot } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useEpicStore } from "@/hooks/use-epic-store";
import { TUI_AGENT_HARNESS_LABELS } from "@/lib/artifacts/node-display";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import type { TuiAgentProjection } from "@/stores/epics/open-epic/types";
import { PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { panelTimeLabel } from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";

/**
 * The task's terminal agents, newest first, drawn above its terminals. Draws
 * nothing while the task has none.
 */
export function TaskTerminalAgents(props: {
  readonly tabId: string;
}): ReactNode {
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
  const region = usePanelNodeReveal<HTMLDivElement>(agents);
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
      <div ref={region} className="flex min-h-0 flex-col overflow-auto pb-1">
        {agents.map((agent) => {
          const name = displayTitle(agent.title, "agent");
          return (
            <PanelRow
              key={agent.id}
              testId="task-panel-terminal-agent-row"
              nodeId={agent.id}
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
