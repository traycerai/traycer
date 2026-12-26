import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { providerPackSendOffReason } from "@/components/providers/provider-pack-readiness";
import {
  packAgentName,
  useProviderPackGateForClient,
} from "@/hooks/providers/use-provider-pack-gate";
import type { HostRpcRegistry } from "@/lib/host";

interface AgentInstall {
  readonly installing: boolean;
  readonly reason: string | null;
}

/** An agent's install as the chat's tile last drew it. */
export interface DrawnAgentInstall extends AgentInstall {
  readonly harnessId: GuiHarnessId;
}

export interface ChatAgentInstall extends AgentInstall {
  readonly refusal: () => string | null;
  readonly drawn: DrawnAgentInstall;
}

function useAgentInstall(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  active: boolean,
): AgentInstall {
  const { blocked, preparing } = useProviderPackGateForClient(
    client,
    harnessId,
    active,
  );
  return {
    installing: blocked,
    reason:
      blocked && preparing !== null
        ? providerPackSendOffReason(preparing, packAgentName(harnessId))
        : null,
  };
}

/**
 * Whether the chat's agent is still being installed on the tab's host. The
 * composer holds its Send for that; the sends that never touch it (next steps,
 * Implement, reactions, an edit's Save, a queued message's Send now) read it
 * here. `reason` is what their buttons say meanwhile; `refusal` answers it as of
 * the call, for a send confirmed in a dialog.
 *
 * It is what the host had said by this draw. `useAgentInstallMoved` asks for
 * the next one, and only on screen: behind it a download draws nothing, and an
 * edit's Save that waits for one goes out when the chat is back.
 */
export function useChatAgentInstall(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
): ChatAgentInstall {
  const { installing, reason } = useAgentInstall(client, harnessId, false);
  const liveReason = useRef(reason);
  useLayoutEffect(() => {
    liveReason.current = reason;
  }, [reason]);
  const refusal = useCallback(() => liveReason.current, []);
  const drawn = useMemo(
    () => ({ harnessId, installing, reason }),
    [harnessId, installing, reason],
  );
  return { installing, reason, refusal, drawn };
}

/**
 * Follows an install while `active`, and calls `onMoved` before the paint of a
 * draw that finds it moved on from what the tile shows.
 */
export function useAgentInstallMoved(
  client: HostClient<HostRpcRegistry> | null,
  drawn: DrawnAgentInstall,
  active: boolean,
  onMoved: () => void,
): void {
  const { installing, reason } = useAgentInstall(
    client,
    drawn.harnessId,
    active,
  );
  const moved = installing !== drawn.installing || reason !== drawn.reason;
  useLayoutEffect(() => {
    if (moved) onMoved();
  }, [installing, moved, onMoved, reason]);
}
