import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/** Track a user-initiated delete without writing to the replica before the host replies. */
export function prepareAgentDelete(nodeId: string): () => void {
  useEpicCanvasStore.getState().markArtifactSelfDeleted(nodeId);
  return () => {
    useEpicCanvasStore.getState().unmarkArtifactSelfDeleted(nodeId);
  };
}
