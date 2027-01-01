import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { Trash2, UserPlus, Users } from "lucide-react";
import type { ReactNode } from "react";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import { Skeleton } from "@/components/ui/skeleton";
import { ROLE_PILL_CLASS, RoleBadge, RoleDropdown } from "./role-control";
import type {
  OwnerTeamRow,
  TeamPendingState,
  TeamRow,
  SharingAccessLoadState,
  SharingAccessPermission,
} from "./types";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import {
  roleChangeHasTarget,
  type AssignableCollaboratorRole,
} from "@/lib/epic-collaborator-roles";
import { formatGithubHandle } from "@/lib/epic-invites";
import { cn } from "@/lib/utils";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
export interface PeopleWithAccessProps {
  readonly loadState: SharingAccessLoadState;
  /** The team that owns the task through its environment, or `null` when a
   * person owns it (their row is among `collaborators`). */
  readonly ownerTeam: OwnerTeamRow | null;
  readonly collaborators: ReadonlyArray<EpicCollaboratorView>;
  readonly accessPermission: SharingAccessPermission;
  readonly directOwnerCount: number;
  readonly batchUpdateRolesPending: boolean;
  readonly pendingRoleUserId: string | null;
  readonly pendingRevokeUserId: string | null;
  readonly onRoleChange: (
    collaborator: EpicCollaboratorView,
    newRole: AssignableCollaboratorRole,
  ) => void;
  readonly onRevokeRequest: (collaborator: EpicCollaboratorView) => void;
  /** Opens the move to the team a lent task runs on; `null` hides the line. */
  readonly onMoveToOwnerTeam: (() => void) | null;
}

export interface TeamsAccessProps {
  readonly loadState: SharingAccessLoadState;
  readonly rows: ReadonlyArray<TeamRow>;
  readonly accessPermission: SharingAccessPermission;
  /** The task may be shared with a team: a task a team owns may not. */
  readonly canShare: boolean;
  readonly pending: TeamPendingState;
  readonly onShareTeam: (team: TeamRow) => void;
  readonly onRevokeRequest: (team: TeamRow) => void;
  /** The teams "Move here" is offered for, by team id. */
  readonly movableTeamIds: ReadonlySet<string>;
  readonly onMoveTeam: (team: TeamRow) => void;
}

const COLLABORATORS_LOAD_ERROR_CONTEXT = createReportIssueContext({
  title: "Couldn't load collaborators",
  message: "Task collaborators could not be loaded.",
  code: null,
  source: "Task sharing",
});

const TEAMS_LOAD_ERROR_CONTEXT = createReportIssueContext({
  title: "Couldn't load teams",
  message: "Task teams could not be loaded.",
  code: null,
  source: "Task sharing",
});

export function PeopleWithAccess(props: PeopleWithAccessProps) {
  if (props.loadState === "loading") return <SharingLoadingRows />;
  if (props.loadState === "error") {
    return (
      <SharingError
        label="Couldn't load collaborators."
        reportContext={COLLABORATORS_LOAD_ERROR_CONTEXT}
      />
    );
  }
  // Ahead of the empty arm, which it would otherwise be mistaken for: an
  // unauthorized session has a zero-length list because it never asked, and
  // "No direct collaborators yet." is a claim it has no evidence for.
  if (props.loadState === "unauthorized") {
    return (
      <SharingEmpty
        icon={<UserPlus className="size-3.5" />}
        label="Collaborators can't be checked until your sign-in is confirmed."
      />
    );
  }
  if (props.ownerTeam === null && props.collaborators.length === 0) {
    return (
      <SharingEmpty
        icon={<UserPlus className="size-3.5" />}
        label="No direct collaborators yet."
      />
    );
  }
  return (
    <ul
      className="flex flex-col divide-y divide-border/50"
      data-testid="epic-sharing-people-list"
    >
      {props.ownerTeam === null ? null : (
        <OwnerTeamAccessRow
          row={props.ownerTeam}
          onMove={props.onMoveToOwnerTeam}
        />
      )}
      {props.collaborators.map((collaborator) => (
        <CollaboratorRow
          key={collaborator.key}
          collaborator={collaborator}
          isOwner={props.accessPermission === "owner"}
          isLastOwner={
            collaborator.role === "owner" && props.directOwnerCount === 1
          }
          batchUpdateRolesPending={props.batchUpdateRolesPending}
          isRoleUpdatePending={props.pendingRoleUserId === collaborator.userId}
          isRevokePending={props.pendingRevokeUserId === collaborator.userId}
          onRoleChange={(newRole) => {
            props.onRoleChange(collaborator, newRole);
          }}
          onRevokeRequest={() => {
            props.onRevokeRequest(collaborator);
          }}
        />
      ))}
    </ul>
  );
}

export function TeamsAccess(props: TeamsAccessProps) {
  if (props.loadState === "loading") return <SharingLoadingRows />;
  if (props.loadState === "error") {
    return (
      <SharingError
        label="Couldn't load teams."
        reportContext={TEAMS_LOAD_ERROR_CONTEXT}
      />
    );
  }
  // Same reason as the people list: zero rows because the grant list was never
  // fetched is not "no teams available".
  if (props.loadState === "unauthorized") {
    return (
      <SharingEmpty
        icon={<Users className="size-3.5" />}
        label="Team access can't be checked until your sign-in is confirmed."
      />
    );
  }
  if (props.rows.length === 0) {
    return (
      <SharingEmpty
        icon={<Users className="size-3.5" />}
        label="No teams available."
      />
    );
  }
  return (
    <ul
      className="flex flex-col divide-y divide-border/50"
      data-testid="epic-sharing-teams-list"
    >
      {props.rows.map((row) => (
        <TeamAccessRow
          key={row.key}
          row={row}
          isOwner={props.accessPermission === "owner"}
          canShare={props.canShare}
          isPending={props.pending.anyMutation}
          isSharePending={props.pending.shareTeamId === row.teamId}
          isRevokePending={props.pending.revokeTeamId === row.teamId}
          canMove={props.movableTeamIds.has(row.teamId)}
          onShare={() => {
            props.onShareTeam(row);
          }}
          onMove={() => {
            props.onMoveTeam(row);
          }}
          onRevoke={props.onRevokeRequest}
        />
      ))}
    </ul>
  );
}

function SharingLoadingRows() {
  return (
    <ul
      className="flex flex-col gap-2"
      data-testid="epic-sharing-loading"
      aria-busy="true"
    >
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex items-center gap-3">
          <Skeleton className="size-7 rounded-full" />
          <div className="flex flex-1 flex-col gap-1">
            <Skeleton className="h-3 w-1/3 rounded" />
            <Skeleton className="h-3 w-1/2 rounded" />
          </div>
          <Skeleton className="h-5 w-16 rounded-md" />
        </li>
      ))}
    </ul>
  );
}

function SharingError(props: {
  readonly label: string;
  readonly reportContext: ReportIssueContext;
}) {
  return (
    <div
      className="flex items-center justify-between gap-2 rounded-md border border-dashed border-destructive/40 px-3 py-2 text-ui-xs text-destructive"
      data-testid="epic-sharing-error"
    >
      <span>{props.label}</span>
      <ReportIssueAction
        context={props.reportContext}
        presentation="icon"
        className={undefined}
      />
    </div>
  );
}

function SharingEmpty(props: { icon: ReactNode; label: string }) {
  return (
    <p
      className="flex items-center gap-1.5 rounded-md border border-dashed border-border/60 px-3 py-2 text-ui-xs text-muted-foreground"
      data-testid="epic-sharing-empty"
    >
      {props.icon}
      {props.label}
    </p>
  );
}

interface OwnerTeamAccessProps {
  readonly row: OwnerTeamRow;
  readonly onMove: (() => void) | null;
}

/**
 * The team that owns the task (Tracy Bots): the Owner row, named for the team.
 * Its members are owners through it, so the row carries no role control and
 * no remove - nobody is removed from or demoted on a task the team owns.
 */
function OwnerTeamAccessRow(props: OwnerTeamAccessProps) {
  if (props.row.memberCount === null || props.row.name === null)
    return (
      <TeamFromDirectory row={props.row}>
        {(display) => (
          <OwnerTeamDetails {...props} row={{ ...props.row, ...display }} />
        )}
      </TeamFromDirectory>
    );
  return <OwnerTeamDetails {...props} />;
}

/** A team computer has no access to people's profiles. Read the same
 * viewer-scoped pages as Members and only count a complete answer. */
function TeamFromDirectory(props: {
  readonly row: Pick<OwnerTeamRow, "teamId" | "name" | "memberCount">;
  readonly children: (
    display: Pick<OwnerTeamRow, "name" | "memberCount">,
  ) => ReactNode;
}) {
  const directory = useEnvironmentListQuery(true);
  const team = directory.isError
    ? undefined
    : directory.data?.environments.find(
        (entry) =>
          entry.ownerKind === "organization" &&
          entry.ownerId === props.row.teamId,
      );
  const needsMembers = team !== undefined && props.row.memberCount === null;
  const list = useEnvironmentMembersList(
    needsMembers ? team.environmentId : null,
    needsMembers,
  );
  // The settings summary counts outstanding invites too. This label is
  // for active members, so use the same accepted seats as the host.
  const memberCount =
    !needsMembers || list.isPending || list.isError
      ? props.row.memberCount
      : list.members.filter((member) => member.inviteState === "accepted")
          .length;
  const label = team?.label.trim();
  const name =
    props.row.name ?? (label && label !== props.row.teamId ? label : null);
  return props.children({ name, memberCount });
}

function OwnerTeamDetails(props: OwnerTeamAccessProps) {
  const { row } = props;
  const name = row.name ?? "Team";
  const memberLabel = buildMemberLabel(row.memberCount);
  const ownerLabel = memberLabel === null ? "Owner" : `Owner · ${memberLabel}`;
  const subtitle = row.lent ? memberLabel : ownerLabel;
  return (
    <li
      className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0 last:pb-0"
      data-testid="epic-sharing-owner-team-row"
      data-team-id={row.teamId}
    >
      <Avatar size="sm">
        {row.avatarUrl !== null ? (
          <AvatarImage src={row.avatarUrl} alt="" />
        ) : null}
        <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui-sm font-medium text-foreground">
          {name}
        </p>
        {subtitle === null ? null : (
          <p className="truncate text-ui-xs text-muted-foreground">
            {subtitle}
          </p>
        )}
      </div>
      <span
        className={ROLE_PILL_CLASS}
        data-testid="epic-sharing-owner-team-role"
      >
        Team
      </span>
      {row.lent && props.onMove !== null ? (
        <p
          className="w-full text-ui-xs text-muted-foreground"
          data-testid="epic-sharing-lent-line"
        >
          You still own this task.{" "}
          <Button
            type="button"
            variant="plain-link"
            size="inline"
            className="min-w-0 max-w-full shrink text-left whitespace-normal wrap-anywhere"
            onClick={props.onMove}
          >
            Make it {name}’s task
          </Button>
        </p>
      ) : null}
    </li>
  );
}

function CollaboratorRow(props: {
  collaborator: EpicCollaboratorView;
  isOwner: boolean;
  isLastOwner: boolean;
  batchUpdateRolesPending: boolean;
  isRoleUpdatePending: boolean;
  isRevokePending: boolean;
  onRoleChange: (newRole: AssignableCollaboratorRole) => void;
  onRevokeRequest: () => void;
}) {
  const {
    collaborator,
    isOwner,
    isLastOwner,
    batchUpdateRolesPending,
    isRoleUpdatePending,
    isRevokePending,
  } = props;
  const secondaryText =
    collaborator.email || formatGithubHandle(collaborator.handle);
  const canChangeRole = isOwner && !isLastOwner && collaborator.userId !== null;
  const canRevoke = isOwner && !isLastOwner && collaborator.userId !== null;
  const lastOwnerTitle = isLastOwner ? "Transfer ownership first." : undefined;

  return (
    <li
      className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0"
      data-testid="epic-sharing-row"
    >
      <PersonAvatar
        userId={collaborator.userId}
        name={collaborator.displayName}
        avatarUrl={collaborator.avatarUrl}
        size="sm"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui-sm text-foreground">
          {collaborator.displayName}
        </p>
        {secondaryText.length > 0 ? (
          <p className="truncate text-ui-xs text-muted-foreground">
            {secondaryText}
          </p>
        ) : null}
      </div>
      <CollaboratorRoleControl
        collaborator={collaborator}
        canChangeRole={canChangeRole}
        isLastOwner={isLastOwner}
        batchUpdateRolesPending={batchUpdateRolesPending}
        isPending={isRoleUpdatePending}
        lastOwnerTitle={lastOwnerTitle}
        onRoleChange={props.onRoleChange}
      />
      {isOwner && collaborator.userId !== null ? (
        <TooltipWrapper
          label={lastOwnerTitle}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span className="inline-flex">
            <Button
              type="button"
              variant="muted-destructive"
              size="icon-xs"
              onClick={canRevoke ? props.onRevokeRequest : undefined}
              disabled={!canRevoke || isRevokePending}
              aria-label={`Remove ${collaborator.displayName}`}
              className="disabled:opacity-30"
              data-testid="collaborator-revoke-button"
            >
              {isRevokePending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId="collaborator-revoke-spinner"
                  variant={undefined}
                  tone="muted"
                />
              ) : (
                <Trash2 className="size-3.5" />
              )}
            </Button>
          </span>
        </TooltipWrapper>
      ) : null}
    </li>
  );
}

interface TeamAccessProps {
  row: TeamRow;
  isOwner: boolean;
  canShare: boolean;
  isPending: boolean;
  isSharePending: boolean;
  isRevokePending: boolean;
  canMove: boolean;
  onShare: () => void;
  onRevoke: (row: TeamRow) => void;
  onMove: () => void;
}

function TeamAccessRow(props: TeamAccessProps) {
  const { row } = props;
  if (
    row.kind === "shared" &&
    (row.name === null || row.memberCount === null)
  ) {
    return (
      <TeamFromDirectory row={row}>
        {(display) => (
          <TeamAccessDetails {...props} row={{ ...row, ...display }} />
        )}
      </TeamFromDirectory>
    );
  }
  return <TeamAccessDetails {...props} />;
}

function TeamAccessDetails(props: TeamAccessProps) {
  const { row } = props;
  const name = row.name ?? "Team";
  const initials = name.slice(0, 1).toUpperCase();
  const memberLabel =
    row.kind === "unshared" ? "Not shared" : buildMemberLabel(row.memberCount);

  const identity = (
    <>
      <Avatar size="sm">
        {row.avatarUrl !== null ? (
          <AvatarImage src={row.avatarUrl} alt="" />
        ) : null}
        <AvatarFallback>{initials}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui-sm font-medium text-foreground">
          {name}
        </p>
        {memberLabel !== null ? (
          <p className="truncate text-ui-xs text-muted-foreground">
            {memberLabel}
          </p>
        ) : null}
      </div>
      {row.kind === "shared" ? (
        <RoleBadge
          value={row.role}
          testId="team-role-badge"
          ariaLabel={undefined}
          tooltip={undefined}
        />
      ) : null}
    </>
  );
  const wrapActions = row.kind === "shared" && props.canMove;
  const actions = <TeamAccessActions {...props} name={name} />;

  return (
    <li
      className={cn(
        "flex items-center gap-3 py-3 first:pt-0 last:pb-0",
        wrapActions && "flex-wrap",
      )}
      data-testid="team-access-row"
    >
      {wrapActions ? (
        <>
          <div className="flex min-w-0 grow basis-40 items-center gap-2">
            {identity}
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-3">
            {actions}
          </div>
        </>
      ) : (
        <>
          {identity}
          {actions}
        </>
      )}
    </li>
  );
}

function TeamAccessActions(props: TeamAccessProps & { readonly name: string }) {
  const { row, isOwner, isPending, isSharePending, isRevokePending } = props;
  return (
    <>
      {row.kind === "unshared" && isOwner && props.canShare ? (
        <Button
          type="button"
          size="sm"
          onClick={props.onShare}
          disabled={isPending}
          data-testid="team-share-button"
        >
          {isSharePending ? (
            <AgentSpinningDots
              className={undefined}
              testId="team-share-spinner"
              variant={undefined}
            />
          ) : null}
          Share
        </Button>
      ) : null}
      {props.canMove ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onMove}
          disabled={isPending}
          aria-label={`Move here: ${props.name}`}
          data-testid="team-move-button"
        >
          Move here
        </Button>
      ) : null}
      {row.kind === "shared" && isOwner ? (
        <Button
          type="button"
          variant="muted-destructive"
          size="icon-xs"
          onClick={() => props.onRevoke(row)}
          disabled={isPending}
          aria-label={`Remove ${props.name}`}
          className="disabled:opacity-30"
          data-testid="team-revoke-button"
        >
          {isRevokePending ? (
            <AgentSpinningDots
              className={undefined}
              testId="team-revoke-spinner"
              variant={undefined}
              tone="muted"
            />
          ) : (
            <Trash2 className="size-3.5" />
          )}
        </Button>
      ) : null}
    </>
  );
}

function CollaboratorRoleControl(props: {
  readonly collaborator: EpicCollaboratorView;
  readonly canChangeRole: boolean;
  readonly isLastOwner: boolean;
  readonly batchUpdateRolesPending: boolean;
  readonly isPending: boolean;
  readonly lastOwnerTitle: string | undefined;
  readonly onRoleChange: (newRole: AssignableCollaboratorRole) => void;
}): ReactNode {
  const {
    collaborator,
    canChangeRole,
    isLastOwner,
    batchUpdateRolesPending,
    isPending,
    lastOwnerTitle,
    onRoleChange,
  } = props;

  if (canChangeRole && roleChangeHasTarget(collaborator.role)) {
    return (
      <RoleDropdown
        value={collaborator.role}
        onChange={onRoleChange}
        disabled={batchUpdateRolesPending}
        isPending={isPending}
        className={ROLE_PILL_CLASS}
        aria-label={`Change role for ${collaborator.displayName}`}
        data-testid="collaborator-role-select"
      />
    );
  }
  return (
    <RoleBadge
      tooltip={lastOwnerTitle}
      value={collaborator.role}
      testId={
        isLastOwner ? "collaborator-role-last-owner" : "collaborator-role-badge"
      }
      ariaLabel={
        isLastOwner ? `Change role for ${collaborator.displayName}` : undefined
      }
    />
  );
}

function buildMemberLabel(count: number | null): string | null {
  if (count === null) return null;
  if (count === 0) return "No active members listed";
  if (count === 1) return "1 active member";
  return `${count} active members`;
}
