/**
 * Opens the task's communication graph (the office), from the task's "…" menu
 * or the button beside its title.
 *
 * DEDUPING BY CONSTRUCTION: `makeCommGraphTileRef` derives the tile's content id
 * from the epic, and `openTile` focuses an existing tab with that id rather than
 * minting a second one. That matters beyond tidiness - per-tile state keyed on
 * the content id (the graph's persisted viewport) would otherwise be written by
 * two tabs at once, so panning one would move the other.
 */
import {
  TaskActionControl,
  type TaskActionSurface,
} from "@/components/epic-canvas/panels/task-action-control";
import { useOpenCommunicationGraph } from "./use-open-communication-graph";

export function CommGraphOpenAction(props: {
  readonly surface: TaskActionSurface;
  readonly epicId: string;
}) {
  const openGraph = useOpenCommunicationGraph(props.epicId);

  return (
    <TaskActionControl
      id="workerOffice"
      surface={props.surface}
      menuTestId="epic-sidebar-more-open-comm-graph"
      disabled={false}
      count={0}
      onSelect={openGraph}
    />
  );
}
