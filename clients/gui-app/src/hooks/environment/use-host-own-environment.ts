import { useCallback } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponse } from "@traycer/protocol/host/environment-schemas";
import {
  useEnvironmentHostLists,
  type EnvironmentHostLists,
} from "@/hooks/bots/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import {
  usePersonalEnvironment,
  type AddressedEnvironment,
} from "@/hooks/environment/use-addressed-environment";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";

const STATUS_PARAMS = {};

export interface HostOwnEnvironment extends AddressedEnvironment {
  /** A read that answered is not asked again. */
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
}

const PENDING: AddressedEnvironment = { environmentId: null, resolved: false };
const NONE: AddressedEnvironment = { environmentId: null, resolved: true };

/**
 * authn lists a host under one environment only. `resolved` is false while that
 * is unknown; a secrets read naming no environment fails.
 */
export function useHostOwnEnvironment(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  enabled: boolean,
): HostPlacement {
  const asking = enabled && client !== null && hostId !== null;
  const statusSupported = useHostMethodSupport(hostId, "environment.status");
  const status = useHostQuery<HostRpcRegistry, "environment.status">({
    cacheKeyIdentity: undefined,
    client,
    method: "environment.status",
    params: STATUS_PARAMS,
    // Adds no cadence of its own: a principal changes only with a move.
    options: { enabled: asking && statusSupported === true, poll: false },
  });
  const principal = status.data?.principal;
  const onPersonal = asking && principal?.kind === "personal";
  const personal = usePersonalEnvironment(onPersonal);
  const onTeam = asking && principal?.kind === "team";
  // Personal's id is read from the same list, so its failure is seen here too.
  const listAsked = onTeam || onPersonal;
  const environments = useEnvironmentListQuery(listAsked);
  const listed = environmentReadData(environments);
  const teamIds = teamEnvironmentIds(listed);
  const hostLists = useEnvironmentHostLists(teamIds, onTeam);
  const { isError: statusFailed, refetch: refetchStatus } = status;
  const { isError: listFailed, refetch: refetchList } = environments;
  const { retryFailed: retryHostLists } = hostLists;
  const retry = useCallback(() => {
    if (statusFailed) void refetchStatus();
    if (listFailed) void refetchList();
    retryHostLists();
  }, [statusFailed, refetchStatus, listFailed, refetchList, retryHostLists]);
  if (!asking) return { ...PENDING, failed: false, local: false, retry };
  const own = ownEnvironmentFrom({
    statusSupported,
    statusFailed: status.isError,
    principal,
    personal,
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
  return { ...own, failed, local, retry };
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
  readonly personal: AddressedEnvironment;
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
      environmentId: facts.personal.environmentId,
      resolved:
        facts.personal.resolved && facts.personal.environmentId !== null,
    };
  }
  if (!facts.listed) return facts.listFailed ? NONE : PENDING;
  return facts.team;
}

function teamEnvironmentIds(
  listed: EnvironmentListResponseV11 | undefined,
): readonly string[] {
  if (listed === undefined) return [];
  return listed.environments
    .filter((environment) => environment.ownerKind === "organization")
    .map((environment) => environment.environmentId);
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
