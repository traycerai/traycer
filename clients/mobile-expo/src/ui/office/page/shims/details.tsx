import { useEffect } from "react";
import type { CommGraphAggregatedEdge } from "@/lib/comm-graph/comm-graph-model";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";
import { onCommand, options, post } from "../facts";
import type { DetailsOf } from "../protocol";

/** The app draws the details in a sheet over this page. */
function useDetails(of: DetailsOf | null, onClose: () => void) {
  const until = useCommGraphCursor(options.taskId);
  const key = of === null ? null : JSON.stringify(of);
  useEffect(() => {
    if (key !== null)
      post({ type: "details", of: JSON.parse(key) as DetailsOf, until });
  }, [key, until]);
  useEffect(
    () =>
      key === null
        ? undefined
        : onCommand((command) => {
            if (command.type === "detailsClosed") onClose();
          }),
    [key, onClose],
  );
}

export function CommGraphAgentDetailSurface({
  agentId,
  onClose,
}: {
  readonly agentId: string | null;
  readonly onClose: () => void;
}) {
  useDetails(agentId === null ? null : { kind: "agent", agentId }, onClose);
  return null;
}

export function CommGraphThreadPanel({
  edge,
  onClose,
}: {
  readonly edge: CommGraphAggregatedEdge;
  readonly onClose: () => void;
}) {
  useDetails(
    { kind: "pair", agentIds: [edge.agentAId, edge.agentBId] },
    onClose,
  );
  return null;
}
