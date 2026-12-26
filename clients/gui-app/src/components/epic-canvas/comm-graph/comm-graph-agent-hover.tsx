import { use } from "react";
import {
  AgentHoverTooltip,
  type AgentHoverTooltipProps,
} from "@/components/epic-canvas/sidebar/agent-hover-tooltip";
import {
  TooltipsSuppressedContext,
  TooltipsSuppressedProvider,
} from "@/components/ui/tooltip-wrapper";
import { CommGraphCoveredContext } from "@/components/epic-canvas/comm-graph/comm-graph-covered-context";

/** The agent hover on a canvas. A detail panel that covers its agent closes it. */
export function CommGraphAgentHover(props: AgentHoverTooltipProps) {
  const isCovered = use(CommGraphCoveredContext);
  const isSuppressed = use(TooltipsSuppressedContext);
  return (
    <TooltipsSuppressedProvider value={isCovered || isSuppressed}>
      <AgentHoverTooltip {...props} />
    </TooltipsSuppressedProvider>
  );
}
