import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  useEnvironmentHostLists,
  type EnvironmentHostLists,
} from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type {
  EnvironmentHostRecordV11,
  EnvironmentListResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useHostEnvironmentBindings } from "@/hooks/environment/use-host-environment-bindings-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  useTaskMoveSourceComputers,
  useTaskMoveTargetComputers,
} from "@/hooks/task-move/use-task-move-computers";
import { useHostClient } from "@/lib/host";
import { chatDisplayTitle } from "@/lib/display-title";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type {
  MoveChat,
  MoveDirection,
  MoveInputs,
  SourceComputer,
  TargetComputer,
} from "@/lib/task-move/task-move-overview";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { TaskMoveDialogTarget } from "@/stores/task-move/task-move-dialog-store";

const EMPTY_HOSTS: never[] = [];
const NO_CHATS: never[] = [];
const NO_LABELS: ReadonlyMap<string, string> = new Map();
const NO_ENVIRONMENTS: never[] = [];

/**
 * Everything the overview reads before the preview: the task's chats, what
 * the computers that run them say, the target's computers and the names of
 * who loses access. `loading` until the first answers are in. The move
 * dialog is app-wide, so these account-wide cloud reads go through the
 * app's own client.
 *
 * `toPerson`: `target` is the person's own environment, taking a team's
 * task. Who owns the task now is read from its collaborators: a team's task
 * moves the chats of every computer that runs one, and a computer this app
 * cannot reach (a member's own) is not asked.
 */
export function useTaskMoveReads(
  target: TaskMoveDialogTarget,
  toPerson: boolean,
): {
  readonly inputs: MoveInputs;
  readonly loading: boolean;
  /** Who owns the task could not be read: nothing can be planned. */
  readonly failed: boolean;
  /** The team that owns the task is not one of the viewer's: they cannot move it from here. */
  readonly outsideOwner: boolean;
} {
  const client = useHostClient();
  const chatList = useCloudChatList({
    client,
    taskId: target.taskId,
    enabled: true,
  });
  const viewerUserId = useCloudChatViewerId();
  const owner = useTaskMoveOwner(target, toPerson);
  const { direction, names, teamHosts, sourceTeamHosts } = owner;
  const teamHostIds = useMemo(
    () => new Set((teamHosts ?? EMPTY_HOSTS).map((host) => host.hostId)),
    [teamHosts],
  );
  const directory = useHostDirectoryList().data ?? [];
  const listedChats = chatList.data?.chats ?? NO_CHATS;
  const chats = useMemo(
    () => moveChatsOf(listedChats, target.taskId),
    [listedChats, target.taskId],
  );
  // `null` until the target's computers and the owner are known; a lent
  // task's chats on the target's computers stay.
  const sourceLabels =
    teamHosts === null || !owner.known
      ? null
      : sourceLabelsOf({
          chats: listedChats,
          direction,
          targetHostIds: teamHostIds,
          sourceTeamHosts,
          names,
        });
  const askedHostIds = askedHostIdsOf(
    sourceLabels ?? NO_LABELS,
    direction,
    new Set([
      ...directory.map((entry) => entry.hostId),
      ...sourceTeamHosts
        .filter((host) => host.reachable)
        .map((host) => host.hostId),
    ]),
  );
  const asked = useTaskMoveSourceComputers(target.taskId, askedHostIds);
  const sources = withUnreached(
    asked.computers,
    sourceLabels ?? NO_LABELS,
    askedHostIds,
  );
  const targets = useTaskMoveTargetComputers(
    teamHosts ?? EMPTY_HOSTS,
    reposOf(sources),
  );
  const local = useComputersNotInPersonal(
    direction === "team-to-person" && targets.length === 0,
    directory,
  );
  const inputs: MoveInputs = {
    direction,
    teamName: target.teamName,
    environmentId: target.environmentId,
    chats,
    sources,
    targets,
    viewerUserId,
    preview: null,
    names,
    notInPersonal: local.labels,
  };
  const waiting =
    chatList.data === undefined || sourceLabels === null || !local.answered;
  return {
    inputs,
    failed: owner.failed || asked.failed,
    outsideOwner: owner.outsideOwner,
    loading: (!owner.failed && waiting) || stillAsking(sources, targets),
  };
}

/**
 * A move to Personal that no Personal computer can take: the person's
 * computers that are on but not in Personal yet (they run their own
 * settings), by name. Only computers that are on are asked, since an off one
 * cannot be the answer; one that fails to answer is not named. `answered`
 * once each answered, so the overview never calls such a computer off while
 * its answer is still coming.
 */
function useComputersNotInPersonal(
  asked: boolean,
  directory: ReadonlyArray<HostDirectoryEntry>,
): { readonly labels: ReadonlyArray<string>; readonly answered: boolean } {
  const leases = useHostLeases();
  const on = new Set(
    leases
      .filter(
        (lease) => lease.status === "ready" || lease.status === "degraded",
      )
      .map((lease) => lease.hostId),
  );
  const computers = asked
    ? directory.filter((entry) => entry.kind !== "pool" && on.has(entry.hostId))
    : [];
  const bindings = useHostEnvironmentBindings(
    computers.map((entry) => entry.hostId),
    asked,
  );
  const local = new Set(bindings.ownSettingsHostIds);
  const failed = new Set(bindings.failedHostIds);
  return {
    labels: computers
      .filter((entry) => local.has(entry.hostId))
      .map((entry) => entry.label),
    answered: computers.every(
      (entry) =>
        local.has(entry.hostId) ||
        failed.has(entry.hostId) ||
        bindings.byHostId.has(entry.hostId),
    ),
  };
}

/**
 * Who owns the task and which computers take part: the target's, and for a
 * team's task the team's own. `known` once both answered (nothing is planned
 * before: a team computer not yet known as one would read as out of reach
 * and move from a stale copy); `failed` when either cannot be read.
 */
function useTaskMoveOwner(
  target: TaskMoveDialogTarget,
  toPerson: boolean,
): {
  readonly direction: MoveDirection;
  readonly names: ReadonlyMap<string, string>;
  readonly teamHosts: ReadonlyArray<EnvironmentHostRecordV11> | null;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostRecordV11>;
  readonly known: boolean;
  readonly failed: boolean;
  readonly outsideOwner: boolean;
} {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const collaborators = useEpicCollaboratorsQuery(target.taskId, {
    client: useHostClient(),
    enabled: cloudAuthorized,
    poll: false,
    staleTime: undefined,
  });
  const environmentList = useEnvironmentListQuery(true).data;
  const environments = environmentList?.environments ?? NO_ENVIRONMENTS;
  const { direction, sourceEnvironmentId, outsideOwner } = ownerOf(
    collaborators.data,
    environmentList?.environments,
    toPerson,
  );
  const listedEnvironmentIds =
    sourceEnvironmentId === null
      ? [target.environmentId]
      : [target.environmentId, sourceEnvironmentId];
  const hostLists = useEnvironmentHostLists(listedEnvironmentIds, true);
  const readSinceOpen = useHostListsReadSinceOpen(listedEnvironmentIds);
  const targetRead = readSinceOpen.has(target.environmentId);
  const current =
    targetRead &&
    (sourceEnvironmentId === null || readSinceOpen.has(sourceEnvironmentId)) &&
    hostLists.hostsByEnvironmentId.has(target.environmentId);
  const source = sourceHostsOf(hostLists, sourceEnvironmentId, direction);
  const names = useMemo(
    () => namesOf(collaborators.data, environments),
    [collaborators.data, environments],
  );
  const known = collaborators.data !== undefined && source.known && current;
  return {
    direction,
    names,
    teamHosts: current
      ? (hostLists.hostsByEnvironmentId.get(target.environmentId) ?? null)
      : null,
    sourceTeamHosts: source.hosts,
    known,
    outsideOwner,
    failed:
      !known &&
      (outsideOwner ||
        collaborators.isError ||
        source.failed ||
        targetListFailed(hostLists, target.environmentId, targetRead)),
  };
}

/** The target's computer list failed, on the read made since the dialog opened. */
function targetListFailed(
  hostLists: EnvironmentHostLists,
  environmentId: string,
  readSinceOpen: boolean,
): boolean {
  return readSinceOpen && hostLists.failedEnvironmentIds.has(environmentId);
}

/**
 * The environments whose machine list was read again since the dialog
 * opened. A list the app read in the last minute is not re-read on mount and
 * may say a computer is off that is on, so the overview waits for this read.
 */
function useHostListsReadSinceOpen(
  environmentIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  const queryClient = useQueryClient();
  const viewerUserId = useCloudChatViewerId();
  const asked = useRef(new Set<string>());
  const [read, setRead] = useState<ReadonlySet<string>>(() => new Set());
  const idsKey = environmentIds.join("\n");
  useEffect(() => {
    for (const environmentId of idsKey.split("\n")) {
      const askKey = `${viewerUserId}\n${environmentId}`;
      if (asked.current.has(askKey)) continue;
      asked.current.add(askKey);
      // Resolves once the read settles, answered or failed.
      void queryClient
        .invalidateQueries({
          queryKey: environmentCloudQuery(
            "environment.host.list",
            { environmentId },
            viewerUserId,
            [],
          ).queryKey,
          exact: true,
        })
        .then(() => {
          setRead((held) => new Set([...held, askKey]));
        });
    }
  }, [idsKey, queryClient, viewerUserId]);
  return new Set(
    environmentIds.filter((id) => read.has(`${viewerUserId}\n${id}`)),
  );
}

type Environments = EnvironmentListResponseV11["environments"];

/** Who owns the task now, and so which way it moves. */
function ownerOf(
  collaborators: EpicCollaboratorsView | undefined,
  environmentList: Environments | undefined,
  toPerson: boolean,
): {
  readonly direction: MoveDirection;
  readonly sourceEnvironmentId: string | null;
  /** Both are read, and the owning team is not among the viewer's teams. */
  readonly outsideOwner: boolean;
} {
  const environments = environmentList ?? NO_ENVIRONMENTS;
  const ownerTeam = collaborators?.ownerTeam ?? null;
  const sourceTeamId = ownerTeam?.role === "owner" ? ownerTeam.teamId : null;
  const sourceEnvironmentId =
    environments.find(
      (environment) =>
        environment.kind === "team" && environment.ownerId === sourceTeamId,
    )?.environmentId ?? null;
  const outsideOwner =
    environmentList !== undefined &&
    sourceTeamId !== null &&
    sourceEnvironmentId === null;
  if (toPerson) {
    return { direction: "team-to-person", sourceEnvironmentId, outsideOwner };
  }
  return {
    direction: sourceTeamId === null ? "personal-to-team" : "team-to-team",
    sourceEnvironmentId,
    outsideOwner,
  };
}

/** People (and the owning team's members) by user id, teams by environment id. */
function namesOf(
  collaborators: EpicCollaboratorsView | undefined,
  environments: Environments,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const people = [
    ...(collaborators?.directUsers ?? []),
    ...(collaborators?.ownerTeam?.members ?? []),
  ];
  for (const person of people) {
    if (person.userId === null) continue;
    map.set(
      person.userId,
      person.displayName.length > 0 ? person.displayName : person.email,
    );
  }
  for (const environment of environments) {
    map.set(environment.environmentId, environment.label);
  }
  return map;
}

/**
 * The computers that run chats which change owner, each with its name: the
 * team's computer by the team's name for it, a member's by the member
 * ("" keeps the directory's name). A person's own task moves only theirs.
 */
function sourceLabelsOf(input: {
  readonly chats: ReadonlyArray<CloudChatSummary>;
  readonly direction: MoveDirection;
  readonly targetHostIds: ReadonlySet<string>;
  readonly sourceTeamHosts: ReadonlyArray<EnvironmentHostRecordV11>;
  readonly names: ReadonlyMap<string, string>;
}): ReadonlyMap<string, string> {
  const { chats, direction, targetHostIds, sourceTeamHosts, names } = input;
  const labels = new Map<string, string>();
  const teamLabels = new Map(
    sourceTeamHosts.map((host) => [host.hostId, host.hostLabel ?? ""]),
  );
  for (const chat of chats) {
    if (targetHostIds.has(chat.ownerHostId)) continue;
    if (direction === "personal-to-team" && !chat.isOwnedByViewer) continue;
    const member = chat.isOwnedByViewer
      ? undefined
      : names.get(chat.identity.ownerUserId);
    // A member's computer is named by its owner: "Dana Whitfield’s agent".
    labels.set(
      chat.ownerHostId,
      teamLabels.get(chat.ownerHostId) ?? member ?? "",
    );
  }
  return labels;
}

/**
 * The owning team's computers, and whether their list answered: a team's
 * task plans nothing until it has.
 */
function sourceHostsOf(
  hostLists: EnvironmentHostLists,
  sourceEnvironmentId: string | null,
  direction: MoveDirection,
): {
  readonly hosts: ReadonlyArray<EnvironmentHostRecordV11>;
  readonly known: boolean;
  readonly failed: boolean;
} {
  if (direction === "personal-to-team") {
    return { hosts: EMPTY_HOSTS, known: true, failed: false };
  }
  if (sourceEnvironmentId === null) {
    return { hosts: EMPTY_HOSTS, known: false, failed: false };
  }
  const hosts = hostLists.hostsByEnvironmentId.get(sourceEnvironmentId);
  return {
    hosts: hosts ?? EMPTY_HOSTS,
    known: hosts !== undefined,
    failed: hostLists.failedEnvironmentIds.has(sourceEnvironmentId),
  };
}

/**
 * Only computers this app can reach are asked: the person's own, and the
 * team's that are on. The rest move from their last synced copy.
 */
function askedHostIdsOf(
  sourceLabels: ReadonlyMap<string, string>,
  direction: MoveDirection,
  reachable: ReadonlySet<string>,
): ReadonlyArray<string> {
  return [...sourceLabels.keys()].filter(
    (hostId) => direction === "personal-to-team" || reachable.has(hostId),
  );
}

/** The asked computers' answers, named, and every one not asked as `off`. */
function withUnreached(
  asked: ReadonlyArray<SourceComputer>,
  sourceLabels: ReadonlyMap<string, string>,
  askedHostIds: ReadonlyArray<string>,
): ReadonlyArray<SourceComputer> {
  const named = asked.map((source) => {
    const label = sourceLabels.get(source.hostId) ?? "";
    return label.length > 0 ? { ...source, label } : source;
  });
  const unreached = [...sourceLabels].flatMap(
    ([hostId, label]): SourceComputer[] =>
      askedHostIds.includes(hostId)
        ? []
        : [
            {
              hostId,
              label: label.length > 0 ? label : "A member",
              state: "off",
            },
          ],
  );
  return [...named, ...unreached];
}

/** The task's chats as the overview reads them. */
function moveChatsOf(
  chats: ReadonlyArray<CloudChatSummary>,
  taskId: string,
): ReadonlyArray<MoveChat> {
  // The agent's provider and name, from the open task's records; a task that
  // is not open here names no provider, and its overview says nothing about
  // accounts.
  const projected =
    getOpenEpicRegistry().peek(taskId)?.store.getState().chats.byId ?? null;
  return chats.map((chat) => {
    const row = projected?.[chat.identity.chatId];
    const harnessId = row?.listedHarnessId ?? null;
    return {
      chatId: chat.identity.chatId,
      // The name the open task shows for it (its sidebar and tabs), else the
      // one Traycer cloud holds; "Untitled agent" only when neither has one.
      title: chatDisplayTitle({
        title:
          row !== undefined && row.title.length > 0
            ? row.title
            : (chat.title ?? ""),
        firstUserMessage: null,
      }),
      hostId: chat.ownerHostId,
      ownerUserId: chat.identity.ownerUserId,
      isPrivate: chat.visibility === "private" && chat.isOwnedByViewer,
      providerId:
        harnessId === null ? null : guiHarnessIdToProviderId(harnessId),
      parentChatId: chat.parentChatId,
    };
  });
}

/** Every repo, by `owner/repo`, of the folders the computers named. */
function reposOf(
  sources: ReadonlyArray<SourceComputer>,
): ReadonlyArray<string> {
  return [
    ...new Set(
      sources.flatMap((source) =>
        source.state === "ok"
          ? source.facts.folders.flatMap((folder) =>
              folder.repo === null
                ? []
                : [`${folder.repo.owner}/${folder.repo.repo}`],
            )
          : [],
      ),
    ),
  ];
}

/** A computer has not answered yet. */
function stillAsking(
  sources: ReadonlyArray<SourceComputer>,
  targets: ReadonlyArray<TargetComputer>,
): boolean {
  return (
    sources.some((source) => source.state === "checking") ||
    targets.some((candidate) => candidate.clonePaths === null)
  );
}
