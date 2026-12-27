import type { ReactNode } from "react";
import { MoveProgressLine } from "@/components/settings/move/move-progress-line";
import { hostSettingsCardState } from "@/components/settings/panels/host-overview-settings-card-model";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/**
 * While the computer's move runs, or once it stopped, the line the Overview's
 * settings card shows (`MoveProgressLine`), read from that computer's own
 * `environment.status`; `null` otherwise, where the page offers the move.
 * With `live` off (the computer is away) the status is not read again, and
 * the last answer it gave stays on screen.
 */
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
