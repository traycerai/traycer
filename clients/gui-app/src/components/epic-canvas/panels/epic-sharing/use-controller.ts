import { useEffect, useMemo, useReducer, useRef } from "react";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import {
  useEpicBatchUpdateRoles,
  useEpicGrantAccess,
  useEpicRevokeCollaborator,
} from "@/hooks/epic/use-epic-collaborator-mutations";
import {
  useEpicShareableTeams,
  type EpicShareableTeam,
} from "@/hooks/epic/use-epic-shareable-teams";
import {
  EPIC_COLLABORATORS_OPEN_REFRESH_MS,
  useEpicCollaboratorsQuery,
  type EpicCollaboratorView,
  type EpicCollaboratorsView,
  type EpicTeamCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { useEpicSendQueuedInvites } from "@/hooks/epic/use-epic-send-queued-invites-mutation";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { taskSharesOnlyWithTeam } from "@/lib/chats/chat-sharing-ux";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type { InviteCardProps } from "./invite-card";
import { useInviteQueue } from "./use-invite-queue";
import type { TeamsAccessProps, PeopleWithAccessProps } from "./access-lists";
import type {
  OwnerTeamRow,
  TeamPendingState,
  TeamRow,
  RevokeDialogProps,
  RevokeTarget,
  SharingAccessLoadState,
  SharingPendingAction,
} from "./types";
import {
  DEFAULT_COLLABORATOR_ROLE,
  type AssignableCollaboratorRole,
} from "@/lib/epic-collaborator-roles";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { useTaskMoveAvailable } from "@/hooks/task-move/use-task-move-calls";
import { useTaskMoveTeams } from "@/hooks/task-move/use-task-move-teams";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  buildExistingInviteIndex,
  formatInviteLabel,
  type QueuedInvite,
} from "@/lib/epic-invites";
import { toast } from "sonner";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { inviteProblemsMessage } from "./invite-problems";
import {
  authorizesCloudCapability,
  signedInUserId,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useMainPanelCollapsed } from "@/stores/epics/left-panel-store";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";

const EMPTY_DIRECT_USERS: ReadonlyArray<EpicCollaboratorView> = [];
const EMPTY_TEAMS: ReadonlyArray<EpicTeamCollaboratorView> = [];
/** Inviting a collaborator again sets their role, so nobody is turned away. */
const NO_INVITED_EMAILS: ReadonlyArray<string> = [];
const NO_INVITE_KEYS: ReadonlySet<string> = new Set();

/** The missed-invite notices raised by a panel that is on screen. */
interface InviteNotices {
  readonly epicId: string;
  readonly shown: Array<string | number>;
}

/**
 * The cloud verdict AS OF NOW, read imperatively at gesture time.
 *
 * The rendered affordances are already gated on the subscribed value, and for a
 * button that is enough - a render moves it out of reach. This is for the gap
 * that a render cannot close: the revoke dialog and the queued-invite send are
 * both unbounded pauses with a human in them, and `unverified` arrives
 * asynchronously (a wake, an authn outage, a refused refresh). The session that
 * opened the confirmation is not necessarily the one that confirms it, and by
 * then the handler is running off a closure the re-render never touched.
 *
 * `useAuthStore.getState()` rather than a subscription on purpose: subscribing
 * would re-run these handlers' identity on every auth transition for a value
 * only the gesture needs, and the point is precisely to read LATER than render.
 */
function readCloudAuthorizedNow(): boolean {
  return authorizesCloudCapability(useAuthStore.getState().status);
}

interface SharingPanelState {
  readonly revokeTarget: RevokeTarget | null;
  readonly pendingAction: SharingPendingAction | null;
}

type SharingPanelAction =
  | {
      readonly type: "set-revoke-target";
      readonly target: RevokeTarget | null;
    }
  | {
      readonly type: "set-pending-action";
      readonly pendingAction: SharingPendingAction | null;
    };

const INITIAL_SHARING_PANEL_STATE: SharingPanelState = {
  revokeTarget: null,
  pendingAction: null,
};

export interface SharingRefreshProps {
  /** Epoch ms of the last successful collaborator fetch, or null before the
   * first load completes. */
  readonly lastFetchedAt: number | null;
  readonly isRefreshing: boolean;
  readonly onRefresh: () => Promise<unknown>;
}

export interface SharingPanelController {
  readonly canInvitePeople: boolean;
  readonly showAgentSharing: boolean;
  readonly showTeams: boolean;
  readonly inviteCardProps: InviteCardProps;
  readonly peopleHint: string;
  readonly peopleProps: PeopleWithAccessProps;
  readonly teamHint: string;
  readonly teamsProps: TeamsAccessProps;
  readonly revokeDialogProps: RevokeDialogProps;
  readonly refreshProps: SharingRefreshProps;
}

export function useEpicSharingPanelController(
  epicId: string,
  sidebarTabId: string | null,
): SharingPanelController {
  const currentRole = useEpicPermissionRole();
  // Every affordance below is a CLOUD grant operation - `epic.grantAccess`,
  // `epic.batchUpdateRoles`, `epic.revokeCollaborator`, `epic.sendInvites` all
  // act on the account, not on this device. The role says what this user is
  // entitled to do; the verdict says whether this session may act on that
  // entitlement at all, and the panel needs BOTH. Role alone kept the whole
  // panel live under `unverified`, which is the widened admission reaching a
  // surface that was only ever gated on the first question.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const { isOwner, canInvitePeople: roleAllowsInvites } =
    buildSharingCapabilities({
      currentRole,
      cloudAuthorized,
    });
  // A moving task's sharing is read-only until the move ends.
  const moving = useTaskMoveFreeze(epicId) !== null;
  const shareableTeams = useEpicShareableTeams();

  // The Epic SESSION's client, and the mutations below moved with it: the
  // list must agree with the host the grant/revoke/role writes land on, and
  // both now name the host projecting this panel's Epic. This used to be the
  // app-wide client, with a note that rebinding "would have to move the
  // mutation hooks" - it did, and they are moved
  // (`use-epic-collaborator-mutations.ts`, `use-epic-send-queued-invites`).
  const collaboratorsHostClient = useEpicSessionHostClient();
  const collaboratorsQuery = useEpicCollaboratorsQuery(epicId, {
    client: collaboratorsHostClient,
    enabled: cloudAuthorized,
    poll: true,
    staleTime: EPIC_COLLABORATORS_OPEN_REFRESH_MS,
  });
  const lastFetchedAt =
    collaboratorsQuery.query.dataUpdatedAt > 0
      ? collaboratorsQuery.query.dataUpdatedAt
      : null;
  // Re-read at gesture time, not from the render that mounted the panel. This
  // panel is long-lived - it is a canvas tile, not a dialog - so the verdict
  // can be withdrawn while it sits open, and `refetch()` on a disabled query
  // still dispatches: TanStack treats an explicit refetch as a caller override
  // of `enabled`, so the declarative gate above does NOT cover this button.
  const handleRefresh = (): Promise<unknown> => {
    if (!readCloudAuthorizedNow()) return Promise.resolve(undefined);
    return collaboratorsQuery.query.refetch();
  };

  const batchUpdateRoles = useEpicBatchUpdateRoles();
  const revokeCollaborator = useEpicRevokeCollaborator();
  const grantAccess = useEpicGrantAccess();
  const sendInvites = useEpicSendQueuedInvites();

  const [state, dispatch] = useReducer(
    sharingPanelReducer,
    INITIAL_SHARING_PANEL_STATE,
  );

  const collaborators = collaboratorsQuery.data;
  const teamOnly = taskSharesOnlyWithTeam(collaborators);
  const { ownerWrites, canInvitePeople, canShareWithTeam } = sharingWrites({
    isOwner,
    roleAllowsInvites,
    teamOnly,
    moving,
  });
  const directUsers = collaborators?.directUsers ?? EMPTY_DIRECT_USERS;
  const move = useTaskMoveEntry(epicId, isOwner, collaborators);
  const { ownerTeam, teamRows, sharedTeamCount } = useTeamAccessRows(
    collaborators,
    shareableTeams,
    canShareWithTeam,
    move.teamIds,
  );
  const isLoading = computeIsLoading(collaboratorsQuery);
  const loadState = buildSharingAccessLoadState(
    isLoading,
    collaboratorsQuery.isError,
    cloudAuthorized,
  );
  const directOwnerCount = directUsers.reduce(
    (count, collaborator) =>
      collaborator.role === "owner" ? count + 1 : count,
    0,
  );
  const isInvitePending = sendInvites.isPending;
  const teamPending = buildTeamPendingState({
    pendingAction: state.pendingAction,
    anyMutation:
      grantAccess.isPending ||
      batchUpdateRoles.isPending ||
      revokeCollaborator.isPending,
  });
  // A missed-invite notice names the people one account tried to invite to one
  // task, so it is shown only to that account while this task's panel is on
  // screen. A collapsed sidebar and a hidden task pane both stay mounted.
  const viewerUserId = useAuthStore(signedInUserId);
  const paneVisible = usePaneVisible();
  const sidebarCollapsed = useMainPanelCollapsed(sidebarTabId ?? "");
  const onScreen = paneVisible && (sidebarTabId === null || !sidebarCollapsed);
  const inviteNotices = useRef<InviteNotices | null>(null);
  useEffect(() => {
    if (!onScreen || viewerUserId === null) return;
    const notices: InviteNotices = { epicId, shown: [] };
    inviteNotices.current = notices;
    return () => {
      inviteNotices.current = null;
      notices.shown.forEach((id) => toast.dismiss(id));
    };
  }, [epicId, onScreen, viewerUserId]);

  const handleSendInvites = async (
    queuedInvites: ReadonlyArray<QueuedInvite>,
  ): Promise<ReadonlySet<string>> => {
    if (!readCloudAuthorizedNow()) return NO_INVITE_KEYS;

    const senderUserId = signedInUserId(useAuthStore.getState());
    let result;
    try {
      result = await sendInvites.mutateAsync({
        epicId,
        queuedInvites,
        existingByInviteKey: buildExistingInviteIndex(directUsers),
      });
    } catch {
      return NO_INVITE_KEYS;
    }
    // The answer belongs to the account that sent the invites.
    if (signedInUserId(useAuthStore.getState()) !== senderUserId) {
      return NO_INVITE_KEYS;
    }

    if (result.succeededNewInvites.length > 0) {
      const invitedNoun =
        result.succeededNewInvites.length === 1 ? "person" : "people";
      toast.success(
        `Invited ${result.succeededNewInvites.length} ${invitedNoun}`,
      );
    }

    result.succeededReInvites.forEach((invite) => {
      toast.success(`Role updated for ${formatInviteLabel(invite)}`);
    });

    const problems = inviteProblemsMessage(result);
    const notices = inviteNotices.current;
    if (problems !== null && notices?.epicId === epicId) {
      notices.shown.push(
        reportableErrorToast(
          problems,
          // An address has no space to break at, and a phone's notice is narrow.
          { classNames: { title: "wrap-anywhere" } },
          {
            title: "Could not invite collaborators",
            message: null,
            code: null,
            source: "Task sharing",
          },
        ),
      );
    }
    return result.succeededInviteKeys;
  };

  const inviteCardProps = useInviteQueue({
    identifiers: "email-or-handle",
    invitedEmails: NO_INVITED_EMAILS,
    canInvite: canInvitePeople,
    isPending: isInvitePending,
    onSend: handleSendInvites,
  });

  const handleUserRoleChange = (
    collaborator: EpicCollaboratorView,
    newRole: AssignableCollaboratorRole,
  ) => {
    if (!ownerWrites) return;
    if (!readCloudAuthorizedNow()) return;
    if (collaborator.userId === null) return;
    dispatch({
      type: "set-pending-action",
      pendingAction: { kind: "role-user", userId: collaborator.userId },
    });
    batchUpdateRoles.mutate(
      {
        epicId,
        input: { changes: [{ userId: collaborator.userId, newRole }] },
      },
      {
        onSuccess: () => {
          toast.success("Role updated");
        },
        onSettled: () => {
          dispatch({ type: "set-pending-action", pendingAction: null });
        },
      },
    );
  };

  const handleShareTeam = (team: TeamRow) => {
    if (!canShareWithTeam) return;
    if (!readCloudAuthorizedNow()) return;
    if (team.kind !== "unshared") return;
    dispatch({
      type: "set-pending-action",
      pendingAction: {
        kind: "share-team",
        teamId: team.teamId,
      },
    });
    grantAccess.mutate(
      {
        epicId,
        input: {
          kind: "team",
          teamId: team.teamId,
          role: DEFAULT_COLLABORATOR_ROLE,
        },
      },
      {
        onSuccess: () => {
          toast.success(`Shared with ${team.name}`);
          Analytics.getInstance().track(AnalyticsEvent.TaskShared, null);
        },
        onSettled: () => {
          dispatch({ type: "set-pending-action", pendingAction: null });
        },
      },
    );
  };

  const handleRevokeConfirm = () => {
    if (!ownerWrites) return;
    // The dialog outlives the render that opened it; see `readCloudAuthorizedNow`.
    if (!readCloudAuthorizedNow()) return;
    const target = state.revokeTarget;
    if (target === null) return;
    if (target.kind === "user") {
      const { collaborator } = target;
      if (collaborator.userId === null) return;
      dispatch({
        type: "set-pending-action",
        pendingAction: { kind: "revoke-user", userId: collaborator.userId },
      });
      revokeCollaborator.mutate(
        { epicId, input: { kind: "users", userId: collaborator.userId } },
        {
          onSuccess: () => {
            dispatch({ type: "set-revoke-target", target: null });
            toast.success("Collaborator removed");
          },
          onSettled: () => {
            dispatch({ type: "set-pending-action", pendingAction: null });
          },
        },
      );
      return;
    }

    dispatch({
      type: "set-pending-action",
      pendingAction: {
        kind: "revoke-team",
        teamId: target.team.teamId,
      },
    });
    revokeCollaborator.mutate(
      {
        epicId,
        input: {
          kind: "team",
          teamId: target.team.teamId,
        },
      },
      {
        onSuccess: () => {
          dispatch({ type: "set-revoke-target", target: null });
          toast.success("Team access removed");
        },
        onSettled: () => {
          dispatch({ type: "set-pending-action", pendingAction: null });
        },
      },
    );
  };

  return {
    canInvitePeople,
    showAgentSharing: !teamOnly,
    // `loadState === "unauthorized"` belongs here beside the other two
    // non-`ready` states, or the section that carries the "can't be checked"
    // message is hidden by the very condition that produces it: `teamRows` is
    // empty precisely because the grant list was never fetched, so a
    // rows-only gate would silently drop the explanation.
    showTeams:
      isLoading ||
      collaboratorsQuery.isError ||
      loadState === "unauthorized" ||
      teamRows.length > 0,
    inviteCardProps,
    peopleHint: buildPeopleHint(
      isLoading,
      collaboratorsQuery.isError,
      directUsers.length,
      cloudAuthorized,
    ),
    peopleProps: {
      loadState,
      ownerTeam,
      collaborators: directUsers,
      accessPermission: ownerWrites ? "owner" : "read_only",
      directOwnerCount,
      batchUpdateRolesPending: batchUpdateRoles.isPending,
      pendingRoleUserId: getPendingRoleUserId(state.pendingAction),
      pendingRevokeUserId: getPendingRevokeUserId(state.pendingAction),
      onRoleChange: handleUserRoleChange,
      onRevokeRequest: (collaborator) => {
        dispatch({
          type: "set-revoke-target",
          target: { kind: "user", collaborator },
        });
      },
      onMoveToOwnerTeam:
        ownerTeam?.lent === true ? move.openFor(ownerTeam.teamId) : null,
    },
    teamHint: buildTeamHint({
      isLoading,
      isError: collaboratorsQuery.isError,
      sharedCount: sharedTeamCount,
      // The rows the Teams section offers: the unshared teams for an owner
      // (never the owning team), none for anyone else.
      availableCount: teamRows.length,
      movable: move.teamIds.size > 0,
      canShare: canShareWithTeam,
      cloudAuthorized,
    }),
    teamsProps: {
      loadState,
      rows: teamRows,
      accessPermission: ownerWrites ? "owner" : "read_only",
      canShare: canShareWithTeam,
      pending: teamPending,
      onShareTeam: handleShareTeam,
      movableTeamIds: move.teamIds,
      onMoveTeam: (team) => move.openFor(team.teamId)?.(),
      onRevokeRequest: (team) => {
        if (team.kind !== "shared") return;
        dispatch({
          type: "set-revoke-target",
          target: {
            kind: "team",
            team: {
              key: team.key,
              teamId: team.teamId,
              teamName: team.name ?? "Team",
              role: team.role,
              members: team.members,
            },
          },
        });
      },
    },
    revokeDialogProps: {
      open: state.revokeTarget !== null,
      onOpenChange: (open) => {
        if (!open) dispatch({ type: "set-revoke-target", target: null });
      },
      title: buildRevokeTitle(state.revokeTarget),
      description: buildRevokeDescription(state.revokeTarget),
      isPending: revokeCollaborator.isPending,
      onConfirm: handleRevokeConfirm,
    },
    refreshProps: {
      lastFetchedAt,
      isRefreshing: collaboratorsQuery.isFetching,
      onRefresh: handleRefresh,
    },
  };
}

function sharingPanelReducer(
  state: SharingPanelState,
  action: SharingPanelAction,
): SharingPanelState {
  switch (action.type) {
    case "set-revoke-target":
      return { ...state, revokeTarget: action.target };
    case "set-pending-action":
      return { ...state, pendingAction: action.pendingAction };
  }
}

function useTeamAccessRows(
  collaborators: EpicCollaboratorsView | undefined,
  shareableTeams: ReadonlyArray<EpicShareableTeam>,
  includeUnsharedTeams: boolean,
  movableTeamIds: ReadonlySet<string>,
): {
  readonly ownerTeam: OwnerTeamRow | null;
  readonly teamRows: ReadonlyArray<TeamRow>;
  readonly sharedTeamCount: number;
} {
  const teams = collaborators?.teams ?? EMPTY_TEAMS;
  const ownerTeamView = collaborators?.ownerTeam ?? null;
  const ownerTeam = useMemo(
    () => buildOwnerTeamRow(ownerTeamView, shareableTeams),
    [ownerTeamView, shareableTeams],
  );
  const teamRows = useMemo(
    () =>
      buildTeamRows(teams, shareableTeams, {
        includeUnsharedTeams,
        movableTeamIds,
        ownerTeamId: ownerTeamView?.teamId ?? null,
      }),
    [
      includeUnsharedTeams,
      movableTeamIds,
      ownerTeamView,
      teams,
      shareableTeams,
    ],
  );
  return { ownerTeam, teamRows, sharedTeamCount: teams.length };
}

// A legacy empty list can mean a skipped or failed lookup, even when the
// separate name lookup succeeded. Only an explicit answer confirms zero.
function teamDisplay(team: EpicTeamCollaboratorView) {
  const name = team.teamName.trim();
  return {
    name: name && name !== team.teamId ? name : null,
    memberCount:
      (team.teamMembersAvailable ?? team.members.length > 0)
        ? team.members.length
        : null,
  };
}

function buildOwnerTeamRow(
  team: EpicTeamCollaboratorView | null,
  shareableTeams: ReadonlyArray<EpicShareableTeam>,
): OwnerTeamRow | null {
  if (team === null) return null;
  const shareable = shareableTeams.find(
    (candidate) => candidate.teamId === team.teamId,
  );
  return {
    teamId: team.teamId,
    ...teamDisplay(team),
    avatarUrl: shareable?.avatarUrl ?? null,
    lent: team.role !== "owner",
  };
}

/**
 * "Move here" and the lent task's line: offered while the server offers
 * moves and none is under way, to the task's owner for their own task and to
 * an Admin for a team's task, for each team they hold an Admin or Editor
 * seat in other than the one that owns it.
 */
function useTaskMoveEntry(
  epicId: string,
  isOwner: boolean,
  collaborators: EpicCollaboratorsView | undefined,
): {
  readonly teamIds: ReadonlySet<string>;
  readonly openFor: (teamId: string) => (() => void) | null;
} {
  const openOverview = useTaskMoveDialogStore((state) => state.openOverview);
  const teams = useTaskMoveTeams(isOwner);
  const ownerTeam = collaborators?.ownerTeam ?? null;
  const owningTeamId =
    ownerTeam !== null && ownerTeam.role === "owner" ? ownerTeam.teamId : null;
  const mayMove =
    isOwner && (owningTeamId === null ? true : teams.adminOf.has(owningTeamId));
  const candidates = mayMove
    ? teams.targets.filter((team) => team.teamId !== owningTeamId)
    : [];
  // Nothing is asked of the server for a person with no team to move to.
  const available = useTaskMoveAvailable(candidates.length > 0 ? epicId : null);
  const targets = available === true ? candidates : [];
  return {
    teamIds: new Set(targets.map((team) => team.teamId)),
    openFor: (teamId) => {
      const team = targets.find((candidate) => candidate.teamId === teamId);
      if (team === undefined) return null;
      return () =>
        openOverview({
          taskId: epicId,
          taskTitle: null,
          environmentId: team.environmentId,
          teamName: team.name,
        });
    },
  };
}

/**
 * The "Teams" section's rows. The team that OWNS the task (`ownerTeamId`) is
 * not among them: it is the Owner row of "People with access", and offering
 * to share the task with its owner would be a control that cannot apply.
 */
function buildTeamRows(
  teams: ReadonlyArray<EpicTeamCollaboratorView>,
  shareableTeams: ReadonlyArray<EpicShareableTeam>,
  options: {
    readonly includeUnsharedTeams: boolean;
    readonly movableTeamIds: ReadonlySet<string>;
    readonly ownerTeamId: string | null;
  },
): ReadonlyArray<TeamRow> {
  const { includeUnsharedTeams, movableTeamIds, ownerTeamId } = options;
  const teamsById = new Map(shareableTeams.map((team) => [team.teamId, team]));
  const sharedIds = new Set(teams.map((team) => team.teamId));
  if (ownerTeamId !== null) sharedIds.add(ownerTeamId);
  return [
    ...teams.map((team): TeamRow => {
      const shareable = teamsById.get(team.teamId);
      return {
        kind: "shared",
        key: team.key,
        teamId: team.teamId,
        ...teamDisplay(team),
        avatarUrl: shareable?.avatarUrl ?? null,
        role: team.role,
        members: team.members,
      };
    }),
    // A team the task cannot be shared with still shows when it can be moved
    // there, for "Move here" alone.
    ...shareableTeams
      .filter(
        (team) =>
          !sharedIds.has(team.teamId) &&
          (includeUnsharedTeams || movableTeamIds.has(team.teamId)),
      )
      .map((team): TeamRow => ({
        kind: "unshared",
        key: `unshared-${team.teamId}`,
        teamId: team.teamId,
        name: team.slug,
        avatarUrl: team.avatarUrl,
      })),
  ];
}

function buildPeopleHint(
  isLoading: boolean,
  isError: boolean,
  count: number,
  cloudAuthorized: boolean,
): string {
  if (isLoading) return "Loading collaborators...";
  if (isError) return "Couldn't load collaborators.";
  // Ahead of the count, because the count is the lie. An unauthorized session
  // never dispatched the list, so `count` is 0 for every epic - including one
  // shared with a dozen people - and "0 people have direct access." states that
  // as fact.
  if (!cloudAuthorized)
    return "Sign-in couldn't be confirmed, so access can't be checked.";
  const subject = count === 1 ? "person has" : "people have";
  return `${count} ${subject} direct access.`;
}

interface SharingCapabilities {
  /** Owner-only affordances: team sharing, role changes, revoke. */
  readonly isOwner: boolean;
  /** Owner AND editor may invite. */
  readonly canInvitePeople: boolean;
}

/**
 * Both capability answers, derived from BOTH questions at once.
 *
 * Kept together and out of the hook body because they are one decision made
 * twice, not two: each is `role && verdict`, and a later affordance that
 * consulted only the role is exactly the widened-admission defect this panel
 * was gated for. Reading them from one helper makes the pairing the obvious
 * thing to copy.
 */
function buildSharingCapabilities(input: {
  readonly currentRole: PermissionRole | null;
  readonly cloudAuthorized: boolean;
}): SharingCapabilities {
  const { currentRole, cloudAuthorized } = input;
  return {
    isOwner: currentRole === "owner" && cloudAuthorized,
    canInvitePeople:
      (currentRole === "owner" || currentRole === "editor") && cloudAuthorized,
  };
}

/**
 * Object-shaped rather than positional, like {@link buildTeamPendingState}:
 * five same-typed arguments in a row (two booleans, two numbers, a boolean)
 * are silently swappable at the call site, and swapping the two counts still
 * type-checks while inverting which hint the user reads.
 */
function buildTeamHint(input: {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly sharedCount: number;
  readonly availableCount: number;
  /** Some team row offers "Move here". */
  readonly movable: boolean;
  readonly canShare: boolean;
  readonly cloudAuthorized: boolean;
}): string {
  const { sharedCount, availableCount, cloudAuthorized } = input;
  if (input.isLoading) return "Loading teams...";
  if (input.isError) return "Couldn't load teams.";
  // Same as the people hint: both counts below are zero for want of a request,
  // and "No teams available." is the false statement that falls out of that.
  if (!cloudAuthorized)
    return "Sign-in couldn't be confirmed, so team access can't be checked.";
  if (sharedCount > 0) {
    const subject = sharedCount === 1 ? "team has" : "teams have";
    return `${sharedCount} ${subject} access.`;
  }
  if (availableCount > 0) {
    if (!input.canShare) return "Move the task to one of your teams.";
    return input.movable
      ? "Share with one of your teams, or move the task to it."
      : "Share with one of your teams.";
  }
  return "No teams available.";
}

function buildRevokeTitle(target: RevokeTarget | null): string {
  if (target === null) return "Remove access?";
  if (target.kind === "user") {
    return `Remove ${target.collaborator.displayName}?`;
  }
  return `Remove ${target.team.teamName}?`;
}

function buildRevokeDescription(target: RevokeTarget | null): string {
  if (target?.kind === "team") {
    return "Everyone relying on this team grant will immediately lose access to this task.";
  }
  return "They will immediately lose access to this task, and any open sessions they have will be closed.";
}

function computeIsLoading(query: {
  readonly isLoading: boolean;
  readonly isFetching: boolean;
  readonly data: unknown;
}): boolean {
  if (query.isLoading) return true;
  return query.isFetching && query.data === undefined;
}

function buildSharingAccessLoadState(
  isLoading: boolean,
  isError: boolean,
  cloudAuthorized: boolean,
): SharingAccessLoadState {
  if (isLoading) return "loading";
  if (isError) return "error";
  // Last, not first: `loading` and `error` are both states this query can only
  // reach by having RUN, so if either is set the verdict was held when it did
  // and their copy is the more specific truth. Only a query that never
  // dispatched falls through to here, and `ready` would announce its empty
  // result as an answer.
  if (!cloudAuthorized) return "unauthorized";
  return "ready";
}

function buildTeamPendingState(input: {
  readonly pendingAction: SharingPendingAction | null;
  readonly anyMutation: boolean;
}): TeamPendingState {
  const { pendingAction } = input;
  return {
    anyMutation: input.anyMutation,
    shareTeamId:
      pendingAction?.kind === "share-team" ? pendingAction.teamId : null,
    revokeTeamId:
      pendingAction?.kind === "revoke-team" ? pendingAction.teamId : null,
  };
}

function getPendingRoleUserId(
  pendingAction: SharingPendingAction | null,
): string | null {
  if (pendingAction?.kind !== "role-user") return null;
  return pendingAction.userId;
}

function getPendingRevokeUserId(
  pendingAction: SharingPendingAction | null,
): string | null {
  if (pendingAction?.kind !== "revoke-user") return null;
  return pendingAction.userId;
}

/**
 * Which sharing writes are open now: an owner's role and access changes,
 * invites, and sharing with a team. A task that shares only with its team
 * takes neither invites nor more teams; a moving task takes no write at all.
 */
function sharingWrites(input: {
  readonly isOwner: boolean;
  readonly roleAllowsInvites: boolean;
  readonly teamOnly: boolean;
  readonly moving: boolean;
}): {
  readonly ownerWrites: boolean;
  readonly canInvitePeople: boolean;
  readonly canShareWithTeam: boolean;
} {
  const ownerWrites = input.isOwner && !input.moving;
  return {
    ownerWrites,
    canInvitePeople:
      input.roleAllowsInvites && !input.teamOnly && !input.moving,
    canShareWithTeam: ownerWrites && !input.teamOnly,
  };
}
