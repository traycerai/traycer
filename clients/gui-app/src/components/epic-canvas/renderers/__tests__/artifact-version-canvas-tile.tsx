import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * The tile as the canvas mounts it, its node the one the tab holds. It is not
 * keyed, so naming another instance reuses the mounted tile.
 */
export function CanvasTile({
  epicId,
  tabId,
  instanceId,
}: {
  readonly epicId: string;
  readonly tabId: string;
  readonly instanceId: string;
}) {
  const node = useEpicCanvasStore(
    (state) => state.canvasByTabId[tabId]?.tilesByInstanceId[instanceId],
  );
  if (node?.type !== "file" && node?.type !== "html" && node?.type !== "canvas")
    return null;
  return <ObjectArtifactTile node={node} epicId={epicId} />;
}
