import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useMemo, useState } from "react";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
} from "@/components/settings/environment/configuration-source";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import { hostOptionTeamOwner } from "@/components/settings/host-scope/host-option-model";
import { chatDisplayTitle } from "@/lib/display-title";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import {
  buildMoveOverview,
  namesOf,
  taskMoveRefusalSentence,
  type MoveChat,
  type MoveDirection,
  type MoveInputs,
  type MoveOverview,
  type SourceComputer,
  type TargetComputer,
} from "@/lib/task-move/task-move-overview";
import {
  useCell,
  useCells,
  useHeld,
  type Cell,
  type CellReading,
  type Cells,
  type CellState,
} from "../../settings/machine/cell";
import { fleetOf } from "../../settings/machine/fleet";
import { useHostList, useTaskLive, type TaskLive } from "../live";
import {
  moveIn,
  peopleCell,
  planKey,
  useMove,
  type MoveRead,
  type PreviewRead,
} from "./calls";
import type { Review } from "./reads";

const NO_HOSTS: readonly EnvironmentHostSummary[] = [];
const NO_ENVIRONMENTS: readonly SettingsEnvironment[] = [];
/** A chat's managed shells are known only to the desktop's open chats. */
const NO_SHELLS: ReadonlySet<string> = new Set();

/** The cells of these keys, which must be in a settled order. */
function useKeyed<T>(
  cells: Cells<T>,
  keys: readonly string[],
): ReadonlyMap<string, CellState<T>> {
  const joined = keys.join("\n");
  const [ids, held] = useMemo((): [readonly string[], readonly Cell<T>[]] => {
    const wanted = joined === "" ? [] : joined.split("\n");
    return [wanted, wanted.map((key) => cells.of(key))];
  }, [cells, joined]);
  const states = useCells(held);
  return useMemo(
    () => new Map(ids.map((id, index) => [id, states[index]])),
    [ids, states],
  );
}

function gaveUp(read: { readonly failed: boolean; readonly data: unknown }) {
  return read.failed && read.data === null;
}

function moveChatsOf(live: TaskLive): readonly MoveChat[] {
  return live.cloudChats.map((chat): MoveChat => {
    const row = live.census.chats.byId[chat.identity.chatId];
    const harnessId = row?.listedHarnessId ?? null;
    const kind = row?.chatKind;
    return {
      chatId: chat.identity.chatId,
      title: chatDisplayTitle({
        title: row?.title ? row.title : (chat.title ?? ""),
        firstUserMessage: null,
      }),
      hostId: chat.ownerHostId,
      ownerUserId: chat.identity.ownerUserId,
      isPrivate: chat.visibility === "private" && chat.isOwnedByViewer,
      providerId:
        harnessId === null ? null : guiHarnessIdToProviderId(harnessId),
      parentChatId: chat.parentChatId,
      chatKind:
        kind === "bot" || kind === "thread" || kind === "agent" ? kind : null,
      appearance: row?.appearance ?? null,
      publishedAt: chat.publishedAt,
    };
  });
}

/** The computers whose chats would move, each with what to call it. */
function sourceLabels(input: {
  readonly chats: readonly CloudChatSummary[];
  readonly direction: MoveDirection;
  readonly destinationOwnerId: string;
  readonly sourceHosts: readonly EnvironmentHostSummary[];
  readonly names: ReadonlyMap<string, string>;
}): ReadonlyMap<string, string> {
  const listed = new Map(
    input.sourceHosts.map((host) => [host.hostId, host.hostLabel ?? ""]),
  );
  const labels = new Map<string, string>();
  for (const chat of input.chats) {
    const { ownerUserId } = chat.identity;
    if (ownerUserId === input.destinationOwnerId) continue;
    if (input.direction === "personal-to-team" && !chat.isOwnedByViewer)
      continue;
    const member = chat.isOwnedByViewer
      ? undefined
      : input.names.get(ownerUserId);
    labels.set(chat.ownerHostId, listed.get(chat.ownerHostId) ?? member ?? "");
  }
  return labels;
}

function mayAskAccounts(host: EnvironmentHostSummary): boolean {
  if (!host.reachable) return false;
  if (host.kind !== "sandbox") return true;
  return host.sandboxState === null || host.sandboxState === "awake";
}

type Unread = { readonly status: "loading" | "unavailable" | "unauthorized" };

/** A read of the destination's setup, or why there is none. */
export function setupRead<T>(
  read: CellReading<T>,
  environments: CellReading<readonly SettingsEnvironment[]>,
  listed: boolean,
): T | Unread {
  if (environments.data === null)
    return { status: environments.failed ? "unavailable" : "loading" };
  if (!listed) return { status: "unauthorized" };
  if (read.data !== null) return read.data;
  return { status: read.failed ? "unavailable" : "loading" };
}

/** Why the server would not start the move that is on screen, or null. */
function serverBlocker(
  current: MoveRead | null,
  preview: PreviewRead | null,
  unread: { readonly failed: boolean; readonly outsideOwner: boolean },
  teamName: string,
): string | null {
  const state = moveIn(current)?.state ?? null;
  if (
    state === "preparing" ||
    state === "committed" ||
    state === "rolling_back"
  )
    return taskMoveRefusalSentence("TASK_MOVING", teamName);
  if (preview?.kind === "refused")
    return taskMoveRefusalSentence(preview.code, teamName);
  if (unread.outsideOwner)
    return taskMoveRefusalSentence("ADMIN_REQUIRED", teamName);
  if (unread.failed)
    return "This move couldn't be checked. Check again in a moment.";
  return null;
}

export interface ReviewView {
  readonly direction: MoveDirection;
  /** Null while the first checks are still running. */
  readonly overview: MoveOverview | null;
  /** The computers are being asked once more. */
  readonly rechecking: boolean;
  readonly checkAgain: () => void;
  readonly current: MoveRead | null;
}

/**
 * The reference's move review over the phone's own reads. The review's model
 * is built once to know which plan to have checked, and again with the
 * server's answer to that plan.
 */
export function useReview(review: Review): ReviewView {
  const { computer, task, destination } = review;
  const { environmentId, toPerson } = destination;
  const viewerUserId = computer.remote?.userId ?? "";
  const choices = useHeld(review.choices);
  const { live } = useTaskLive(computer, task.id);
  const directory = useHostList(computer);
  const fleet = fleetOf(computer);
  const environments = useCell(fleet.environments);
  const people = useCell(peopleCell(computer, task.id));
  const current = useMove(computer, task.id, true).data;

  const listed = environments.data ?? NO_ENVIRONMENTS;
  const names = useMemo(
    () => namesOf(people.data ?? undefined, listed),
    [people.data, listed],
  );
  const owner = people.data?.ownerTeam ?? null;
  const sourceTeamId = owner?.role === "owner" ? owner.teamId : null;
  const sourceId =
    listed.find((row) => row.kind === "team" && row.ownerId === sourceTeamId)
      ?.environmentId ?? null;
  const outsideOwner =
    environments.data !== null && sourceTeamId !== null && sourceId === null;
  const direction: MoveDirection = toPerson
    ? "team-to-person"
    : sourceTeamId === null
      ? "personal-to-team"
      : "team-to-team";
  const fromTeam = direction !== "personal-to-team";

  const hostLists = useKeyed(
    review.hosts,
    sourceId === null || sourceId === environmentId
      ? [environmentId]
      : [environmentId, sourceId],
  );
  const targetHosts = hostLists.get(environmentId);
  const sourceList = sourceId === null ? undefined : hostLists.get(sourceId);
  const sourceHosts = (fromTeam ? sourceList?.data : null) ?? NO_HOSTS;
  const known =
    people.data !== null &&
    (!fromTeam || (sourceList !== undefined && sourceList.data !== null)) &&
    targetHosts !== undefined &&
    targetHosts.data !== null;
  const ownerFailed =
    !known &&
    (outsideOwner ||
      gaveUp(people) ||
      gaveUp(environments) ||
      (fromTeam && sourceList !== undefined && gaveUp(sourceList)) ||
      (targetHosts !== undefined && gaveUp(targetHosts)));

  const labels = known
    ? sourceLabels({
        chats: live.cloudChats,
        direction,
        destinationOwnerId: toPerson ? viewerUserId : environmentId,
        sourceHosts,
        names,
      })
    : null;
  const reachable = new Set([
    ...directory.hosts.map((host) => host.hostId),
    ...sourceHosts.filter((host) => host.reachable).map((host) => host.hostId),
  ]);
  const asked = [...(labels?.keys() ?? [])].filter(
    (hostId) => !fromTeam || reachable.has(hostId),
  );
  const facts = useKeyed(review.sources, asked);
  const hostNames = new Map(
    directory.hosts.map((host) => [host.hostId, host.name]),
  );
  const sources = [...(labels ?? [])].map(([hostId, label]): SourceComputer => {
    const state = facts.get(hostId);
    if (state === undefined)
      return { hostId, label: label || "A member", state: "off" };
    const named = label || (hostNames.get(hostId) ?? "your other computer");
    if (state.data === null)
      return {
        hostId,
        label: named,
        state: state.failed ? "off" : "checking",
      };
    return { hostId, label: named, ...state.data };
  });

  const destinationHosts = targetHosts?.data ?? NO_HOSTS;
  const accounts = useKeyed(
    review.accounts,
    destinationHosts.filter(mayAskAccounts).map((host) => host.hostId),
  );
  const targets = destinationHosts.map((host): TargetComputer => {
    const sandbox = host.kind === "sandbox";
    return {
      hostId: host.hostId,
      label: host.hostLabel ?? (sandbox ? "Sandbox" : "Computer"),
      sandbox,
      off: !host.reachable,
      sandboxState: sandbox
        ? (host.sandboxState ?? (host.reachable ? "awake" : "suspended"))
        : null,
      providerIds: accounts.get(host.hostId)?.data ?? null,
    };
  });

  const asksLocal = known && toPerson && targets.length === 0;
  const placements = useCell(asksLocal ? fleet.placements : null);
  const notInPersonal = directory.hosts
    .filter((host) => {
      const status = placements.data?.get(host.hostId)?.status ?? null;
      return (
        host.connectable &&
        status !== null &&
        localRowCohort(status).kind === "local"
      );
    })
    .map((host) => host.name);

  const descriptor = listed.find(
    (row) =>
      row.environmentId === environmentId &&
      row.ownerKind === (toPerson ? "user" : "organization"),
  );
  const readable = descriptor !== undefined;
  const secrets = useCell(readable ? review.secrets : null);
  const reach = useCell(readable ? review.secretsReachComputers : null);
  const services = useCell(readable ? review.services : null);
  const servers = useCell(readable ? review.servers : null);
  const serving = directory.hosts.find(
    (host) => host.hostId === computer.remote?.hostId,
  );
  const transportReadOnly = personalReadOnlyOnTeamComputer(
    toPerson ? "personal" : "team",
    serving === undefined || hostOptionTeamOwner(serving) !== null,
  );

  const chats = useMemo(() => moveChatsOf(live), [live]);
  const inputs: MoveInputs = {
    direction,
    teamName: destination.name,
    environmentId,
    chats,
    sources,
    targets,
    viewerUserId,
    preview: null,
    names,
    notInPersonal,
    activeTurnChatIds: live.activity.turn,
    runningShellChatIds: NO_SHELLS,
    destinationAccess: {
      canEdit:
        descriptor !== undefined &&
        mayChangeConfiguration(configurationRoleOf(descriptor)) &&
        !transportReadOnly,
      transportReadOnly,
    },
    destinationSecrets: setupRead(secrets, environments, readable),
    secretsReachComputers: reach.data === true,
    destinationConnectors: {
      services: setupRead(services, environments, readable),
      servers: setupRead(servers, environments, readable),
    },
  };

  const draftPlan = buildMoveOverview(inputs, choices).draftPlan;
  const checked = useCell(
    draftPlan === null ? null : review.previews.of(planKey(draftPlan)),
  );
  // A changed plan keeps the last answer on screen until its own arrives.
  const [lastPreview, setLastPreview] = useState<PreviewRead | null>(null);
  if (checked.data !== null && checked.data !== lastPreview)
    setLastPreview(checked.data);
  const preview =
    checked.data ?? (draftPlan === null || checked.failed ? null : lastPreview);
  const built = buildMoveOverview(
    {
      ...inputs,
      preview: preview?.kind === "preview" ? preview.preview : null,
    },
    choices,
  );

  const readsFailed = ownerFailed || live.cloudStatus === "failed";
  const blocker = serverBlocker(
    current,
    preview,
    { failed: gaveUp(checked) || readsFailed, outsideOwner },
    destination.name,
  );
  const answered =
    checked.data !== null &&
    !checked.loading &&
    draftPlan?.targetHostId === built.plan?.targetHostId;
  const waiting =
    live.cloudStatus === "loading" ||
    directory.status === "loading" ||
    labels === null ||
    (asksLocal && placements.data === null && !placements.failed);
  const loading =
    (!readsFailed && waiting) ||
    sources.some((source) => source.state === "checking") ||
    (draftPlan !== null && preview === null && !checked.failed);

  return {
    direction,
    current,
    overview: loading
      ? null
      : {
          ...built,
          blockers:
            blocker === null ? built.blockers : [blocker, ...built.blockers],
          plan: blocker === null && answered ? built.plan : null,
        },
    rechecking: [...facts.values()].some(
      (state) => state.loading && state.data !== null,
    ),
    checkAgain: () => {
      for (const hostId of asked) void review.sources.of(hostId).refresh();
      void checked.refresh();
      if (gaveUp(people)) void people.refresh();
      if (gaveUp(environments)) void environments.refresh();
      for (const [id, state] of hostLists)
        if (gaveUp(state)) void review.hosts.of(id).refresh();
      for (const read of [secrets, reach, services, servers])
        void read.refresh();
    },
  };
}
