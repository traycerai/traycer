import type { ReactNode } from "react";
import { MoveProgressLine } from "@/components/settings/move/move-progress-line";
import { hostSettingsCardState } from "@/components/settings/panels/host-overview-settings-card-model";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

// The Local page turns off live reads while away. Keep showing cached
// progress when a client and status are still available.
export function useMoveProgress(
  hostId: string,
  hostName: string,
  live: boolean,
): ReactNode {
  const client = useHostClientForHostId(hostId);
  const status = useEnvironmentStatusRead(client, hostId, live);
  if (client === null || status.data === null) return null;
  const state = hostSettingsCardState(status.data);
  if (state.kind !== "moving" && state.kind !== "move_stopped") return null;
  return (
    <MoveProgressLine
      client={client}
      hostId={hostId}
      hostName={hostName}
      status={status.data}
      progress={state}
    />
  );
}
