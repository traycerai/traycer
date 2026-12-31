import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { EnvironmentStatusResponse } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useEnvironmentHostLists,
  type EnvironmentHostLists,
} from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";
import {
  buildUsageOwnerOptions,
  USAGE_MY_OWNER,
  USAGE_NO_ENVIRONMENT_OWNER,
  type UsageOwnerOption,
} from "@/lib/usage-analytics/usage-owner-scope";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * How the account dashboard scopes its reads by owner.
 *
 * - `fixed`: the host predates the owner scope, so there is nothing to pick;
 *   the reads send `owner` and the downgrade drops it.
 * - `picker`: the "Usage for" entries, and the default the dashboard opens
 *   on. `defaultOwner` is `null` only while a read it depends on is still in
 *   flight.
 */
export type UsageOwnerControl =
  | { readonly kind: "fixed"; readonly owner: UsageOwnerScope }
  | {
      readonly kind: "picker";
      readonly options: readonly UsageOwnerOption[];
      readonly defaultOwner: UsageOwnerScope | null;
    };

const FIXED_NO_ENVIRONMENT: UsageOwnerControl = {
  kind: "fixed",
  owner: USAGE_NO_ENVIRONMENT_OWNER,
};

const STATUS_PARAMS = {};

/** The default's answer: an environment's id, "none", or still in flight. */
type UsageOwnerDefault =
  | { readonly kind: "environment"; readonly environmentId: string }
  | { readonly kind: "none" }
  | { readonly kind: "pending" };

const NONE: UsageOwnerDefault = { kind: "none" };
const PENDING: UsageOwnerDefault = { kind: "pending" };

/**
 * The dashboard's owner control for the host its reads go through.
 *
 * The entries are the person's environments from the app's own
 * `environment.list` read. The default is the environment that host is in
 * now, found from the same reads `useHostOwnEnvironment` makes (the host's
 * `environment.status`, the list, and each team's `environment.host.list`),
 * but resolved for a dashboard rather than for a secrets read: it waits only
 * while one of those reads is in flight. A read that failed, was refused or
 * cannot run settles it on "No environment", so the dashboard never holds
 * its reads on an answer that is not coming. `useHostOwnEnvironment` keeps
 * waiting on a failed team list instead, because naming the wrong
 * environment there would read another environment's secrets.
 *
 * `takesOwnerScope` is `negotiatedUsageTakesOwnerScope` on that host: below
 * `@3.0` an environment owner is refused, so the control is `fixed` on
 * `{ kind: "none" }` and nothing is read here.
 *
 * Traycer cloud is no team's host and answers no `environment.status`, which
 * is a computer's own read: for it nothing computer-only is sent, and the
 * default is the person's own environment, as for any personal host.
 */
export function useUsageOwnerControl(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  takesOwnerScope: boolean,
  combinedPersonal: boolean,
): UsageOwnerControl {
  const servedByCloud = hostId === POOL_HOST_ID;
  const asking =
    takesOwnerScope &&
    !combinedPersonal &&
    client !== null &&
    hostId !== null &&
    !servedByCloud;
  const statusSupported = useHostMethodSupport(hostId, "environment.status");
  const status = useHostQuery<HostRpcRegistry, "environment.status">({
    cacheKeyIdentity: undefined,
    client,
    method: "environment.status",
    params: STATUS_PARAMS,
    options: { enabled: asking && statusSupported === true, poll: false },
  });
  const list = useEnvironmentListQuery(takesOwnerScope);
  const environments = environmentReadData(list)?.environments;
  const onTeam = asking && status.data?.principal?.kind === "team";
  const teamIds = useMemo(
    () =>
      onTeam && environments !== undefined
        ? environments
            .filter((environment) => environment.ownerKind === "organization")
            .map((environment) => environment.environmentId)
        : [],
    [onTeam, environments],
  );
  const hostLists = useEnvironmentHostLists(teamIds, onTeam, "listed");
  // The host lists' own gate: when it is shut, an unanswered list never answers.
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const viewerId = useCloudChatViewerId();
  const cloud = useEnvironmentCloud();
  const hostListsCanAnswer =
    authorized && viewerId.length > 0 && cloud !== null;
  const options = useMemo(
    () => buildUsageOwnerOptions(environments ?? [], combinedPersonal),
    [environments, combinedPersonal],
  );
  const answer = usageOwnerDefault({
    hostId,
    servedByCloud,
    statusSupported,
    status,
    list,
    environments,
    teamIds,
    hostLists,
    hostListsCanAnswer,
  });
  const answerEnvironmentId =
    answer.kind === "environment" ? answer.environmentId : null;
  // Held stable so the dashboard's request memos move only when the owner does.
  const defaultOwner = useMemo((): UsageOwnerScope | null => {
    if (combinedPersonal) return USAGE_MY_OWNER;
    if (answer.kind === "pending") return null;
    return answerEnvironmentId === null
      ? USAGE_NO_ENVIRONMENT_OWNER
      : { kind: "environment", environmentId: answerEnvironmentId };
  }, [combinedPersonal, answer.kind, answerEnvironmentId]);
  const picker = useMemo(
    (): UsageOwnerControl => ({ kind: "picker", options, defaultOwner }),
    [options, defaultOwner],
  );
  return takesOwnerScope ? picker : FIXED_NO_ENVIRONMENT;
}

/**
 * The environment `hostId` is in, "none", or "pending" while a read that
 * could still name it is in flight. A query with no data that is not
 * fetching is disabled, so it will not answer either.
 */
function usageOwnerDefault(facts: {
  readonly hostId: string | null;
  readonly servedByCloud: boolean;
  readonly statusSupported: boolean | null;
  readonly status: {
    readonly data:
      | { readonly principal: EnvironmentStatusResponse["principal"] }
      | undefined;
    readonly isError: boolean;
    readonly isFetching: boolean;
  };
  readonly list: { readonly isError: boolean; readonly isFetching: boolean };
  readonly environments: readonly EnvironmentDescriptor[] | undefined;
  readonly teamIds: readonly string[];
  readonly hostLists: EnvironmentHostLists;
  readonly hostListsCanAnswer: boolean;
}): UsageOwnerDefault {
  if (facts.servedByCloud) return personalOwnerDefault(facts);
  if (facts.hostId === null || facts.statusSupported === null) return PENDING;
  if (!facts.statusSupported || facts.status.isError) return NONE;
  const principal = facts.status.data?.principal;
  if (principal === undefined) return facts.status.isFetching ? PENDING : NONE;
  if (principal === null) return NONE;
  if (principal.kind === "personal") return personalOwnerDefault(facts);
  if (facts.environments === undefined) {
    return facts.list.isFetching && !facts.list.isError ? PENDING : NONE;
  }
  return teamOwnerDefault(
    facts.hostId,
    facts.teamIds,
    facts.hostLists,
    facts.hostListsCanAnswer,
  );
}

/** The person's own environment, once the list names it. */
function personalOwnerDefault(facts: {
  readonly list: { readonly isError: boolean; readonly isFetching: boolean };
  readonly environments: readonly EnvironmentDescriptor[] | undefined;
}): UsageOwnerDefault {
  if (facts.environments === undefined) {
    return facts.list.isFetching && !facts.list.isError ? PENDING : NONE;
  }
  const personal = facts.environments.find(
    (environment) => environment.ownerKind === "user",
  );
  return personal === undefined
    ? NONE
    : { kind: "environment", environmentId: personal.environmentId };
}

/**
 * A team host is in the team whose machine list names it. Until one does,
 * it waits only on lists still being read: a failed list, or one whose read
 * cannot run, will not name it.
 */
function teamOwnerDefault(
  hostId: string,
  teamIds: readonly string[],
  hostLists: EnvironmentHostLists,
  hostListsCanAnswer: boolean,
): UsageOwnerDefault {
  const holding = teamIds.find((environmentId) =>
    hostLists.hostsByEnvironmentId
      .get(environmentId)
      ?.some((host) => host.hostId === hostId),
  );
  if (holding !== undefined) {
    return { kind: "environment", environmentId: holding };
  }
  const stillReading =
    hostListsCanAnswer &&
    teamIds.some(
      (environmentId) =>
        !hostLists.hostsByEnvironmentId.has(environmentId) &&
        !hostLists.failedEnvironmentIds.has(environmentId),
    );
  return stillReading ? PENDING : NONE;
}
