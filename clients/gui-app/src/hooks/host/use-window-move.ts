import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useState } from "react";
import { useMovingHost } from "@/stores/settings/move-activity";

/** Selection can lose both IDs when the directory drops its last computer. */
export function useWindowMoveHostId(hostId: string | null): string | null {
  const [lastHostId, setLastHostId] = useState(hostId);
  if (hostId !== null && hostId !== lastHostId) setLastHostId(hostId);
  // On reload the phone may restore the press before it has any directory.
  const restored = useSettingsEnvironmentPickStore(
    (state) =>
      state.pendingMoves.find((entry) => entry.act === state.acts)?.move.hostId,
  );
  return hostId ?? lastHostId ?? restored ?? null;
}

export function useWindowMove(hostId: string | null): boolean {
  return useMovingHost(useWindowMoveHostId(hostId)) !== null;
}
