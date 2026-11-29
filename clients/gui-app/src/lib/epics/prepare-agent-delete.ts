import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/** Track a user-initiated delete without writing to the replica before the host replies. */
export function prepareAgentDelete(
  nodeId: string,
  kind: "chat" | "terminal-agent",
): () => void {
  if (kind === "chat") {
    useEpicCanvasStore.getState().markArtifactSelfDeleted(nodeId);
  }
  return () => {
    if (kind === "chat") {
      useEpicCanvasStore.getState().unmarkArtifactSelfDeleted(nodeId);
    }
  };
}
