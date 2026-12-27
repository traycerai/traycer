import {
  useCommGraphPictureRows,
  useCommGraphTimelineProjection,
  type CommGraphPictureRows,
  type CommGraphTimelineProjection,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";

export type CommGraphPicture = CommGraphPictureRows &
  CommGraphTimelineProjection;

/** The rows at the held position and the graph there, as the tile has them. */
export function useCommGraphPicture(
  epicId: string,
  held: CommGraphHeldFeed,
  agents: Parameters<typeof useCommGraphTimelineProjection>[3],
): CommGraphPicture {
  const rows = useCommGraphPictureRows(held);
  const projection = useCommGraphTimelineProjection(epicId, held, rows, agents);
  return { ...rows, ...projection };
}
