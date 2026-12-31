import { planesHaveLocal } from "@/components/settings/move/cohort-rows";
import { planesFromStatus } from "@/components/settings/move/status-planes";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import { teamOwnsHost } from "@/components/settings/environment/environment-picker-model";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { moveIsPastTheAccept } from "@/lib/environment/move-in-progress";

// Team ownership from the account or host overrides local planes. Otherwise
// use planes because Stop preserves migration consent even after sharing ends.
// Unknown status cannot justify an invitation. A failed refresh keeps the last
// answer so an invitation stays available.
// Even a stopped accepted move counts as moving. Overview offers Retry instead
// of a second invitation. A consent wait overrides moved planes because a
// failed upload may leave them moved while this surface still needs to ask.
export type ThisComputersMove =
  | "pending"
  | "unknown"
  | "not_moved"
  | "moving"
  | "moved"
  | "team";

export function useThisComputersMove(
  computer: ThisComputer,
  enabled: boolean,
): ThisComputersMove {
  const status = useEnvironmentStatusRead(
    computer.client,
    computer.hostId,
    enabled,
  );
  const teamOwned = useTeamOwnedOnAccount(computer.hostId);
  if (!enabled || computer.hostId === null) return "unknown";
  if (teamOwned) return "team";
  if (status.supported === false) return "unknown";
  if (status.data === null) return status.isError ? "unknown" : "pending";
  if (status.data.principal?.kind === "team") return "team";
  const planes = planesFromStatus(status.data);
  if (planes === null) return "unknown";
  if (moveIsPastTheAccept(status.data)) return "moving";
  const setup = status.data.setup;
  if (
    setup !== null &&
    setup.stage === "moving_settings" &&
    setup.state === "awaiting_consent"
  )
    return "not_moved";
  return planesHaveLocal(planes) ? "not_moved" : "moved";
}

/** The account's host list names a team as `hostId`'s owner. */
function useTeamOwnedOnAccount(hostId: string | null): boolean {
  const item =
    useRegisteredHosts().data?.hosts.find((host) => host.hostId === hostId) ??
    null;
  return item !== null && teamOwnsHost({ kind: item.kind, item });
}
