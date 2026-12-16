import type { ReactNode } from "react";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import { useSandboxWakeForOpenedTile } from "@/hooks/sandboxes/use-sandbox-wake-on-tile-open";
import {
  tileWakeSatisfied,
  useTileOpenProvenance,
} from "@/lib/canvas/tile-open/tile-open-provenance";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { useHostBinding } from "@/lib/host";

/**
 * Mounted once per canvas tile, inside its `TabHostProvider`: wakes the
 * tile's sandbox host when the tile is OPENED. A restored tile reads `null`
 * here and mounts nothing else, so a layout restore never wakes a sandbox and
 * never reads the host directory for it. Renders nothing.
 */
export function SandboxWakeOnTileOpen(props: {
  readonly hostId: string;
  readonly instanceId: string;
  /** What the open is recorded as on the wake it starts. */
  readonly gesture: SandboxVerbGesture | null;
}): ReactNode {
  const provenance = useTileOpenProvenance(props.instanceId);
  // No host runtime above the tile (a shell mounted bare, a tile under test):
  // no directory, so no sandbox to wake.
  const hasRuntime = useHostBinding() !== null;
  if (provenance === null || !hasRuntime || tileWakeSatisfied(props.instanceId))
    return null;
  return (
    <SandboxWakeForOpenedTile
      hostId={props.hostId}
      gesture={props.gesture}
      provenance={provenance}
    />
  );
}

function SandboxWakeForOpenedTile(props: {
  readonly hostId: string;
  readonly gesture: SandboxVerbGesture | null;
  readonly provenance: NestedFocusProvenance;
}): ReactNode {
  useSandboxWakeForOpenedTile(props.hostId, props.gesture, props.provenance);
  return null;
}
