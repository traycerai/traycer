import { useEffect } from "react";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { useEpicSurfaceAddress } from "@/components/epic-tabs/epic-surface-route-context";

/**
 * Keeps the route and the canvas in step, as the task's route body does, and
 * reports each tile the route moves to once the move's keyboard focus restore
 * has run.
 */
export function RouteSync(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onSettled: (tileInstanceId: string | null) => void;
}): null {
  const { epicId, tabId, onSettled } = props;
  const address = useEpicSurfaceAddress();
  useEpicRouteSynchronization({
    epicId,
    tabId,
    focusedAt: address?.focusedAt,
    focusArtifactId: address?.focusArtifactId,
    focusAgentPublicId: address?.focusAgentPublicId,
    focusThreadId: address?.focusThreadId,
    focusPaneId: address?.focusPaneId,
    focusTileInstanceId: address?.focusTileInstanceId,
    poolChats: null,
  });
  // Declared after the hook, so that these frames are asked for after the one
  // its restore waits for.
  const tile = address?.focusTileInstanceId;
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => onSettled(tile ?? null));
    });
    return () => cancelAnimationFrame(frame);
  }, [tile, onSettled]);
  return null;
}
