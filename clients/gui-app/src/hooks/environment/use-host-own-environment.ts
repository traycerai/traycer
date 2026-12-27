import { moveIsPastTheAccept } from "@/lib/environment/move-in-progress";
import { useEnvironmentStatusQuery } from "@/hooks/environment/use-environment-status-lifecycle";
import { useCallback } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponse } from "@traycer/protocol/host/environment-schemas";
import {
  useEnvironmentHostLists,
  type EnvironmentHostLists,
} from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import type { AddressedEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";

export interface HostOwnEnvironment extends AddressedEnvironment {
  /** Retry a failed read or recheck a confirmed missing Personal row. */
  readonly retry: () => void;
}

/** {@link useHostOwnEnvironment}'s answer. */
export interface HostPlacement extends HostOwnEnvironment {
  /**
   * A read that says where this host is placed failed: whether it is in an
   * environment is not known until `retry` answers.
   */
  readonly failed: boolean;
  /**
   * This host said it is in no environment, or predates environments: a save
   * of its own stays here. False for a host placed in an environment its
   * reads do not name.
   */
  readonly local: boolean;
  /** The new principal can be visible before the settings finish moving. */
  readonly moving: boolean;
}

const PENDING: AddressedEnvironment = { environmentId: null, resolved: false };
const NONE: AddressedEnvironment = { environmentId: null, resolved: true };

/**
 * authn lists a host under one environment only. `resolved` is false while that
 * is unknown; a secrets read naming no environment fails. `"at-once"` asks for
 * the list again on every mount, also soon after it failed.
 */
export function useHostOwnEnvironment(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  enabled: boolean | "at-once" | "on-mount",
): HostPlacement {
  const asking = enabled !== false && client !== null && hostId !== null;
  const statusSupported = useHostMethodSupport(hostId, "environment.status");
  const status = useEnvironmentStatusQuery(hostId, {
    client,
    // Adds no cadence of its own: a principal changes only with a move.
    options: { enabled: asking && statusSupported === true, poll: false },
  });
  const principal = status.data?.principal;
  const onPersonal = asking && principal?.kind === "personal";
  const onTeam = asking && principal?.kind === "team";
  const listAsked = onTeam || onPersonal;
  const environments = useEnvironmentListQuery(
    listReadOf(onPersonal, onTeam, enabled),
  );
  const listed = environmentReadData(environments);
  const { personalId, teamIds } = placementIds(listed?.environments);
  const personalMissing =
    onPersonal && listed !== undefined && personalId === null;
  const hostLists = useEnvironmentHostLists(teamIds, onTeam, "listed");
  const { isError: statusFailed, refetch: refetchStatus } = status;
  const { isError: listFailed, refetch: refetchList } = environments;
  const { retryFailed: retryHostLists } = hostLists;
  const retry = useCallback(() => {
    if (statusFailed) void refetchStatus();
    if (listFailed || personalMissing) void refetchList();
    retryHostLists();
  }, [
    statusFailed,
    refetchStatus,
    listFailed,
    personalMissing,
    refetchList,
    retryHostLists,
  ]);
  if (!asking)
    return { ...PENDING, failed: false, local: false, moving: false, retry };
  const own = ownEnvironmentFrom({
    statusSupported,
    statusFailed: status.isError,
    principal,
    personalId,
    listed: listed !== undefined,
    listFailed: environments.isError,
    team: teamEnvironmentHolding(
      teamIds,
      hostLists.hostsByEnvironmentId,
      hostId,
    ),
  });
  const failed = placementReadFailed({
    statusSupported,
    statusFailed: status.isError,
    listAsked,
    listed: listed !== undefined,
    listFailed: environments.isError,
    hostListsAsked: onTeam,
    resolved: own.resolved,
    hostListFailures: hostLists.failedEnvironmentIds.size,
  });
  const local = knownLocal(statusSupported, status.isError, principal);
  const moving = status.data !== undefined && moveIsPastTheAccept(status.data);
  return { ...own, failed, local, moving, retry };
}

function listReadOf(
  onPersonal: boolean,
  onTeam: boolean,
  mode: boolean | "at-once" | "on-mount",
) {
  if (onPersonal) {
    if (mode === "on-mount") return "personal-on-mount";
    return mode === "at-once" ? "personal-at-once" : "personal";
  }
  return onTeam && mode;
}

function knownLocal(
  statusSupported: boolean | null,
  statusFailed: boolean,
  principal: EnvironmentStatusResponse["principal"] | undefined,
): boolean {
  return (
    statusSupported === false ||
    (statusSupported === true && !statusFailed && principal === null)
  );
}

/** Any read this host's placement waits on failed, each while it was asked. */
function placementReadFailed(facts: {
  readonly statusSupported: boolean | null;
  readonly statusFailed: boolean;
  readonly listAsked: boolean;
  readonly listed: boolean;
  readonly listFailed: boolean;
  readonly hostListsAsked: boolean;
  readonly resolved: boolean;
  readonly hostListFailures: number;
}): boolean {
  return (
    (facts.statusSupported === true && facts.statusFailed) ||
    (facts.listAsked && !facts.listed && facts.listFailed) ||
    (facts.hostListsAsked && !facts.resolved && facts.hostListFailures > 0)
  );
}

function ownEnvironmentFrom(facts: {
  readonly statusSupported: boolean | null;
  readonly statusFailed: boolean;
  readonly principal: EnvironmentStatusResponse["principal"] | undefined;
  readonly personalId: string | null;
  readonly listed: boolean;
  readonly listFailed: boolean;
  readonly team: AddressedEnvironment;
}): AddressedEnvironment {
  if (facts.statusSupported === null) return PENDING;
  if (!facts.statusSupported || facts.statusFailed) return NONE;
  if (facts.principal === undefined) return PENDING;
  if (facts.principal === null) return NONE;
  if (facts.principal.kind === "personal") {
    return {
      environmentId: facts.personalId,
      resolved: facts.listed,
    };
  }
  if (!facts.listed) return facts.listFailed ? NONE : PENDING;
  return facts.team;
}

function placementIds(listed: readonly EnvironmentDescriptor[] | undefined) {
  const teamIds: string[] = [];
  let personalId: string | null = null;
  for (const row of listed ?? []) {
    if (row.ownerKind === "user") personalId = row.environmentId;
    else teamIds.push(row.environmentId);
  }
  return { personalId, teamIds };
}

function teamEnvironmentHolding(
  teamIds: readonly string[],
  hostsByEnvironmentId: EnvironmentHostLists["hostsByEnvironmentId"],
  hostId: string,
): AddressedEnvironment {
  const holding = teamIds.find((environmentId) =>
    hostsByEnvironmentId
      .get(environmentId)
      ?.some((host) => host.hostId === hostId),
  );
  if (holding !== undefined) return { environmentId: holding, resolved: true };
  // A list that failed or has not answered may hold it: not known yet.
  const unanswered = teamIds.some(
    (environmentId) => !hostsByEnvironmentId.has(environmentId),
  );
  return unanswered ? PENDING : NONE;
}
