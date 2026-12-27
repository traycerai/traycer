import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEnvironmentHostReadQuery } from "@/hooks/environment/use-environment-host-read-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";

interface ApprovalSettingsReach {
  readonly canOpenJudge: boolean;
  readonly canDraftRule: boolean;
}

/** {@link useApprovalSettingsReachOn} for this tab's host. */
export function useApprovalSettingsReach(): ApprovalSettingsReach {
  return useApprovalSettingsReachOn(useTabHostId());
}

/**
 * What an approval's links may open in the Settings of `hostId`: the Judge
 * tab, and an "Allow from now on…" rule draft. A selected environment shows
 * Judge only on the window's own computer, and takes a drafted rule only when
 * a person owns it.
 */
export function useApprovalSettingsReachOn(
  hostId: string,
): ApprovalSettingsReach {
  const client = useHostClientForHostId(hostId);
  const windowHostId = useReactiveLocalHostId();
  const readiness = useReactiveHostReadiness(client);
  const placement = useEnvironmentHostReadQuery(client, hostId, true);
  const binding =
    hostId === windowHostId &&
    placement.kind === "binding" &&
    !placement.query.isError
      ? placement.query.data
      : undefined;
  return {
    canOpenJudge:
      readiness.canExecute &&
      (placement.kind === "own_settings" || binding !== undefined),
    canDraftRule:
      readiness.canExecute &&
      (placement.kind === "own_settings" ||
        binding?.environment.ownerKind === "user"),
  };
}
