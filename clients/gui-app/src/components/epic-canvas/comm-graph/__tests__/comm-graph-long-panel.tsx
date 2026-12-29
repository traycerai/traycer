import {
  CommGraphThreadPanel,
  type CommGraphThreadPanelProps,
} from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { commGraphEventsAsOfCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useMemo } from "react";
import {
  AGENT_NAMES,
  FOREIGN_END_OF,
  openerTo,
  pairOfAB,
  heldAt,
} from "./comm-graph-thread-panel-test-support";

interface LongPanelProps {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly initialHistoryCaughtUp: boolean;
  /** Where the position asked for stands. */
  readonly held: CommGraphThreadPanelProps["held"];
}

export function LongPanel(props: LongPanelProps) {
  const { events, initialHistoryCaughtUp, held } = props;
  // As on the canvas, the pair's rows are a new list only when the feed's are.
  const pair = useMemo(() => pairOfAB(events), [events]);
  return (
    <TooltipProvider>
      <CommGraphThreadPanel
        pair={pair}
        endNames={AGENT_NAMES}
        epicId="epic-1"
        agentNames={AGENT_NAMES}
        foreignEndOf={FOREIGN_END_OF}
        held={held}
        initialHistoryCaughtUp={initialHistoryCaughtUp}
        canJump={() => false}
        onJump={() => undefined}
        canJumpToSender={() => false}
        onJumpToSender={() => undefined}
        canJumpToCreated={() => false}
        onJumpToCreated={() => undefined}
        openerOf={openerTo(() => undefined)}
        onClose={() => undefined}
      />
    </TooltipProvider>
  );
}

/** The panel on the rows up to the epic's play position, as the tile cuts them. */
export function ReplayedPanel(props: {
  readonly events: ReadonlyArray<CommGraphEvent>;
}) {
  const cursor = useCommGraphCursor("epic-1");
  return (
    <LongPanel
      events={commGraphEventsAsOfCursor(props.events, cursor)}
      initialHistoryCaughtUp
      held={heldAt(cursor)}
    />
  );
}
