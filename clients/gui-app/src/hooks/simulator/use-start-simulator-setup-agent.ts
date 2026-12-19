import { useCallback } from "react";
import type { SimulatorStatusResponse } from "@traycer/protocol/host/simulator/schemas";
import {
  canStartHostDraft,
  useStartHostLandingDraft,
} from "@/hooks/host/use-start-host-landing-draft";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { simulatorSetupPromptContent } from "@/lib/simulator-view/simulator-setup-agent";

/** Open a fresh unsent setup draft pinned to the computer Settings is showing. */
export function useStartSimulatorSetupAgent(hostId: string | null): {
  readonly hostReachable: boolean;
  readonly start: (input: {
    readonly hostName: string;
    readonly status: SimulatorStatusResponse;
  }) => void;
} {
  const leases = useHostLeases();
  const attached = useSelectionAuthorityAttached();
  const hostReachable =
    hostId !== null && canStartHostDraft(hostId, attached, leases, false);
  const startDraft = useStartHostLandingDraft(hostId, false, undefined);
  const start = useCallback(
    (input: {
      readonly hostName: string;
      readonly status: SimulatorStatusResponse;
    }): void => {
      if (hostId === null) return;
      startDraft(simulatorSetupPromptContent({ hostId, ...input }));
    },
    [startDraft, hostId],
  );
  return { hostReachable, start };
}
