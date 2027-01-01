import { useCallback, useMemo } from "react";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostOptionTeamOwner,
  isHostOptionSelectable,
  isSleepingSandboxPick,
  pickableHostOptions,
} from "@/components/settings/host-scope/host-option-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import type { CloneSourceOwner } from "@/hooks/chats/use-clone-source-owner";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  readsHostBindingsFromPool,
  useHostEnvironmentBindings,
} from "@/hooks/environment/use-host-environment-bindings-query";
import { useDirectoryFlag } from "@/hooks/host/use-host-discovery-concluded";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostBinding } from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { useTaskSandboxScope } from "@/hooks/sandboxes/use-task-sandbox-scope";
import {
  scopeTakesHost,
  type TaskSandboxScope,
} from "@/lib/sandboxes/task-sandbox-scope";

const CONTINUE_METHOD = "chat.continueHere";
const GIVE_METHOD = "chat.give";

type ListedEnvironment = Pick<
  EnvironmentDescriptor,
  "environmentId" | "ownerKind" | "ownerId"
>;

export interface ChatMoveDestinations {
  /**
   * Every host in the chat's environment that can receive it, whether or not
   * it can be picked now. Include the current host only for threads catching up with their bot.
   */
  readonly hosts: readonly HostScopeOption[];
  /** Those of `hosts` that are running, or asleep and can be woken. */
  readonly offered: readonly HostScopeOption[];
  /** One of the person's own hosts is known to be in another environment, or none. */
  readonly ownComputerLeftOut: boolean;
  /** Computers known to use Local settings, outside Personal. */
  readonly ownSettingsHostIds: readonly string[];
  /** Computers whose environment binding has yet to answer. */
  readonly pendingHostIds: readonly string[];
  /** The chat's current host, `null` when it is not in this account's list. */
  readonly source: HostScopeOption | null;
  /** The chat's host runs and is known to be too old to hand a chat over. */
  readonly sourceCannotGive: boolean;
  /** The chat belongs to a team's environment, not to a person. */
  readonly teamOwned: boolean;
  /** A person's chat in a team's task, whose agents run on the team's hosts. */
  readonly heldByTeamTask: boolean;
  /** Something that could still add a host has not answered. */
  readonly isLoading: boolean;
  /** Something that could add a host failed to answer. */
  readonly failed: boolean;
  readonly retry: () => void;
}

/**
 * Whether a host is not in this account's list any more. The list has no age
 * limit, so a computer that is only off stays in it. Until the account's list
 * has been read, no host is gone.
 */
export function useHostGone(hostId: string): boolean {
  const gone = useCallback(
    (directory: HostDirectoryService) =>
      directory.knownHostIds()?.includes(hostId) === false,
    [hostId],
  );
  return useDirectoryFlag(useHostBinding()?.directory ?? null, gone);
}

/** Whether a request can go to `host` now, without waking it first. */
export function hostAnswersNow(host: HostScopeOption): boolean {
  return host.connectable && !isSleepingSandboxPick(host);
}

/** {@link hostAnswersNow} for a host by its id; an unlisted one does not. */
export function useHostAnswersNow(hostId: string): boolean {
  const host = useHostOptions().hosts.find((row) => row.hostId === hostId);
  return host !== undefined && hostAnswersNow(host);
}

/**
 * Whether the rows this app holds place `host` in the chat's environment, or
 * `null` when they do not say and the host's binding has to be read.
 */
function listedInChatEnvironment(
  host: HostScopeOption,
  environment: ListedEnvironment | null,
): boolean | null {
  const team = hostOptionTeamOwner(host);
  if (team !== null || environment?.ownerKind === "organization") {
    return (
      environment?.ownerKind === "organization" &&
      environment.ownerId === team?.teamId
    );
  }
  const environmentId = host.sandbox?.summary?.environmentId ?? null;
  return environmentId === null || environment === null
    ? null
    : environmentId === environment.environmentId;
}

/**
 * The chat's owner, `null` while it is not known. A chat nobody names an owner
 * for is the team's whose host it is on, else the viewer's own.
 */
function chatOwner(
  named: CloneSourceOwner,
  source: HostScopeOption | null,
  environments: readonly ListedEnvironment[],
  viewerUserId: string,
): string | null {
  if (named.isLoading) return null;
  if (named.ownerUserId) return named.ownerUserId;
  const team = source === null ? null : hostOptionTeamOwner(source);
  if (team === null) return viewerUserId;
  return (
    environments.find(
      (candidate) =>
        candidate.ownerKind === "organization" &&
        candidate.ownerId === team.teamId,
    )?.environmentId ?? null
  );
}

/** Whether a person's chat is in a task that a team is known to own. */
function heldByTeamTask(
  environment: ListedEnvironment | null,
  scope: TaskSandboxScope,
): boolean {
  return (
    environment?.ownerKind !== "organization" &&
    scope.kind === "known" &&
    scope.teamId !== null
  );
}

/**
 * Where a chat can move: the hosts in its environment, which is the owner's
 * Personal, or the team's for a team's chat. The server moves a chat nowhere
 * else, so a host whose environment is not known is left out.
 */
export function useChatMoveDestinations(input: {
  readonly epicId: string;
  readonly sourceHostId: string;
  /** The chat's owner: a person, or a team's environment. */
  readonly owner: CloneSourceOwner;
  readonly includeSource?: boolean;
}): ChatMoveDestinations {
  const { sourceHostId } = input;
  const viewerUserId = useCloudChatViewerId();
  const options = useHostOptions();
  const list = useEnvironmentListQuery(true);
  const scope = useTaskSandboxScope(input.epicId);
  const environments = list.data?.environments ?? [];
  const source =
    options.hosts.find((host) => host.hostId === sourceHostId) ?? null;
  const owner = chatOwner(input.owner, source, environments, viewerUserId);
  const environment: ListedEnvironment | null =
    environments.find((candidate) =>
      candidate.ownerKind === "organization"
        ? candidate.environmentId === owner
        : candidate.ownerId === owner,
    ) ?? null;
  const candidates = useMemo(
    () =>
      pickableHostOptions(options.hosts, null).filter(
        (host) =>
          (input.includeSource || host.hostId !== sourceHostId) &&
          scopeTakesHost(scope, host),
      ),
    [options.hosts, scope, sourceHostId, input.includeSource],
  );
  // Only a person's own chat has a host whose rows do not say where it stands.
  // With no pool the read goes to the host itself, which has to be there.
  const personal = owner !== null && owner === viewerUserId;
  const readFromHost = !readsHostBindingsFromPool();
  const unplacedIds = personal
    ? candidates
        .filter(
          (host) =>
            listedInChatEnvironment(host, environment) === null &&
            !isSleepingSandboxPick(host) &&
            (host.connectable || !readFromHost),
        )
        .map((host) => host.hostId)
    : [];
  const bindings = useHostEnvironmentBindings(unplacedIds, true);
  const methodHostIds = useMemo(
    () => candidates.map((host) => host.hostId),
    [candidates],
  );
  const receives = useHostNegotiatedMethodVersions(
    methodHostIds,
    CONTINUE_METHOD,
  );
  const sourceIds = useMemo(() => [sourceHostId], [sourceHostId]);
  const gives = useHostNegotiatedMethodVersions(sourceIds, GIVE_METHOD);

  /** `null` while nothing that answered says where the host stands. */
  const inChatEnvironment = (host: HostScopeOption): boolean | null => {
    const listed = listedInChatEnvironment(host, environment);
    if (listed !== null) return listed;
    const bound = bindings.byHostId.get(host.hostId)?.environment;
    if (bound !== undefined)
      return bound.ownerKind === "user" && bound.ownerId === owner;
    return bindings.ownSettingsHostIds.includes(host.hostId) ? false : null;
  };
  const hosts = candidates.filter(
    (host) =>
      inChatEnvironment(host) === true && receives.get(host.hostId) !== false,
  );
  const answeredIds = new Set([
    ...bindings.byHostId.keys(),
    ...bindings.ownSettingsHostIds,
    ...bindings.failedHostIds,
  ]);
  const pendingHostIds = unplacedIds.filter(
    (hostId) => !answeredIds.has(hostId),
  );
  return {
    hosts,
    pendingHostIds,
    offered: hosts.filter((host) =>
      isHostOptionSelectable(host, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE),
    ),
    ownSettingsHostIds: bindings.ownSettingsHostIds,
    ownComputerLeftOut: candidates.some(
      (host) =>
        hostOptionTeamOwner(host) === null && inChatEnvironment(host) === false,
    ),
    source,
    sourceCannotGive:
      source !== null &&
      hostAnswersNow(source) &&
      gives.get(sourceHostId) === false,
    teamOwned: environment?.ownerKind === "organization",
    heldByTeamTask: heldByTeamTask(environment, scope),
    isLoading:
      input.owner.isLoading ||
      options.isLoading ||
      list.isLoading ||
      scope.kind === "pending" ||
      pendingHostIds.length > 0,
    failed:
      options.listsFailed || list.isError || bindings.failedHostIds.length > 0,
    retry: () => {
      if (options.listsFailed) options.retryLists();
      if (list.isError) void list.refetch();
      bindings.retryFailed();
    },
  };
}
