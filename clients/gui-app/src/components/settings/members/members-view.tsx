import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConfigurationRemovalPreview } from "@traycer-clients/shared/environment/configuration-members";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  RoleChangeDialog,
  type AskedRole,
} from "@/components/settings/members/role-change-dialog";
import { InviteDialog } from "@/components/settings/members/invite-dialog";
import { InviteSeatLine } from "@/components/settings/members/invite-seat-line";
import { LegacyRoleNotice } from "@/components/settings/members/legacy-notice";
import { MembersList } from "@/components/settings/members/members-list";
import { RemovePreviewDialog } from "@/components/settings/members/remove-preview";
import { RevokeInviteDialog } from "@/components/settings/members/revoke-invite-dialog";
import {
  INVITE_LABEL,
  LAST_ADMIN_REFUSAL,
  MEMBER_REMOVED_TOAST,
  REMOVE_FAILED,
  REMOVE_FORBIDDEN_REFUSAL,
  SET_ROLE_FAILED,
  SET_ROLE_FORBIDDEN_REFUSAL,
  LEGACY_NOTICE_READ_FAILED,
  MANAGE_SEATS_LABEL,
  RETRY_LABEL,
  acceptedPeopleCount,
  addPlanOnDashboardLabel,
  roleChangeAsksFirst,
  memberDisplayName,
  memberFirstName,
  memberRemovedToastBody,
  membersHeaderLine,
  membersReadFailed,
  planRequiredRefusal,
} from "@/components/settings/members/copy";
import {
  seatsManagementUrl,
  teamBillingUrl,
} from "@/components/settings/members/dashboard-urls";
import type {
  MembersDetailsSubject,
  MembersInviteOutcome,
  MembersListMember,
  MembersReadState,
  MembersRemoveOutcome,
  MembersSetRoleOutcome,
  MemberWorkNow,
  PreviewState,
  RemovePreviewModel,
  TeamRole,
} from "@/components/settings/members/types";
import { DashboardLinkButton } from "@/components/settings/host-scope/dashboard-link-button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useEnvironmentMembersRemovalPreviewQuery } from "@/hooks/environment/use-environment-members-removal-preview-query";
import {
  useTeamComputerWorkNow,
  type TeamComputerCounts,
  type TeamComputerWorkNow,
} from "@/hooks/environment/use-team-computer-work-now";

type PendingRemove =
  | { readonly kind: "accepted"; readonly member: MembersListMember }
  | { readonly kind: "pending-invite"; readonly member: MembersListMember };

type PendingRoleChange = {
  readonly member: MembersListMember;
  readonly nextRole: TeamRole;
  /** Its write is on its way, which nothing here can call back. */
  readonly sending: boolean;
  readonly refusal: string | null;
};

/**
 * The change as its dialog shows it. A closed dialog asks about nothing, and
 * the member it last named is already gone from the state, so it reads the
 * lowest role rather than claiming one it cannot see.
 */
function askedRoleChange(roleChange: PendingRoleChange | null): {
  readonly asked: AskedRole;
  readonly sending: boolean;
  readonly blockedReason: string | null;
} {
  return {
    asked: {
      kind: "change",
      memberName: targetName(roleChange === null ? null : roleChange.member),
      currentRole: roleChange?.member.effectiveRole ?? "viewer",
      nextRole: roleChange?.nextRole ?? "viewer",
    },
    sending: roleChange?.sending ?? false,
    blockedReason: roleChange?.refusal ?? null,
  };
}

/**
 * A removal that committed says so, by the one name the rest of the page uses.
 * A revoked invitation removes nobody, so it says nothing.
 */
function announceRemoval(removed: PendingRemove, teamName: string): void {
  if (removed.kind !== "accepted") return;
  toast.success(MEMBER_REMOVED_TOAST, {
    description: memberRemovedToastBody(
      memberDisplayName(removed.member),
      teamName,
    ),
  });
}

/**
 * The removal confirm's preview from authn's read joined with the team
 * computer's count: the answer once both are in (while no re-read after a
 * failure is in flight), the failure once authn's read is refused, and
 * loading otherwise, so the work row never says no count while one is still
 * being made. Never an answer read for another member.
 */
function previewState(
  query: UseQueryResult<ConfigurationRemovalPreview, HostRpcError>,
  workNow: TeamComputerWorkNow,
  hostLabel: (hostId: string) => string | null,
): PreviewState<RemovePreviewModel> {
  if (query.isError) {
    return query.isFetching ? { status: "loading" } : { status: "failed" };
  }
  if (query.data === undefined || workNow.status === "pending") {
    return { status: "loading" };
  }
  return {
    status: "ready",
    preview: {
      sandboxesToRekey: query.data.sandboxesToRekey,
      workNow: memberWorkNow(workNow.answer, workNow.hostId, hostLabel),
    },
  };
}

/**
 * The member's running work where the window's own host, a team computer,
 * counted it, named by that host. No answer, or that host's "cannot count",
 * is no count.
 */
function memberWorkNow(
  counts: TeamComputerCounts | null,
  hostId: string | null,
  hostLabel: (hostId: string) => string | null,
): MemberWorkNow | null {
  if (
    counts === null ||
    counts.activeTurns === null ||
    counts.terminals === null
  ) {
    return null;
  }
  return {
    activeTurns: counts.activeTurns,
    terminals: counts.terminals,
    hostName: hostId === null ? null : hostLabel(hostId),
  };
}

function pendingInviteCount(members: readonly MembersListMember[]): number {
  return members.filter((member) => member.inviteState === "pending").length;
}

function refusalFromRemove(
  teamName: string,
  outcome: MembersRemoveOutcome,
): string | null {
  if (outcome.outcome === "last_admin") return LAST_ADMIN_REFUSAL;
  if (outcome.outcome === "plan_required") return planRequiredRefusal(teamName);
  if (outcome.outcome === "forbidden") return REMOVE_FORBIDDEN_REFUSAL;
  if (outcome.outcome === "failed") return REMOVE_FAILED;
  return null;
}

function refusalFromSetRole(
  teamName: string,
  outcome: MembersSetRoleOutcome,
): string | null {
  if (outcome.outcome === "last_admin") return LAST_ADMIN_REFUSAL;
  if (outcome.outcome === "plan_required") return planRequiredRefusal(teamName);
  if (outcome.outcome === "forbidden") return SET_ROLE_FORBIDDEN_REFUSAL;
  if (outcome.outcome === "failed") return SET_ROLE_FAILED;
  return null;
}

/**
 * The members read while it is not ready: loading, the failure on one line
 * with Retry, or a host that does not serve it, which only an update fixes.
 * An admin's failure names the one-time notice the same read carries.
 */
function MembersReadFallback(props: {
  readonly membersRead: MembersReadState;
  readonly teamName: string;
  readonly viewerIsAdmin: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.membersRead === "loading") {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="members-loading"
        variant={undefined}
        tone="muted"
      />
    );
  }
  if (props.membersRead === "failed") {
    return (
      <p
        className="flex max-w-[72ch] flex-wrap items-baseline gap-x-1 text-ui-sm text-destructive"
        role="status"
        data-testid="members-read-failed"
      >
        {props.viewerIsAdmin
          ? LEGACY_NOTICE_READ_FAILED
          : membersReadFailed(props.teamName)}
        <Button
          type="button"
          variant="link"
          size="inline"
          onClick={props.onRetry}
        >
          {RETRY_LABEL}
        </Button>
      </p>
    );
  }
  return null;
}

function targetName(member: MembersListMember | null): string {
  return member === null ? "" : memberDisplayName(member);
}

function targetUserId(member: MembersListMember | null): string | null {
  return member === null ? null : member.userId;
}

/** The member a Remove or a Revoke names, when the open dialog is that one. */
function removeTargetOfKind(
  target: PendingRemove | null,
  kind: PendingRemove["kind"],
): MembersListMember | null {
  return target !== null && target.kind === kind ? target.member : null;
}

/** A refusal from the last write, with the dashboard link when it names one. */
function MembersBanner(props: {
  readonly banner: string | null;
  readonly teamName: string;
  readonly teamHandle: string;
}): ReactNode {
  if (props.banner === null) return null;
  const billingPage = (signInUrl: string): string => {
    return teamBillingUrl(signInUrl, props.teamHandle) ?? signInUrl;
  };
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="status"
      data-testid="members-banner"
    >
      <p className="max-w-[72ch] text-ui-sm text-destructive">{props.banner}</p>
      {props.banner === planRequiredRefusal(props.teamName) &&
      props.teamHandle.length > 0 ? (
        <DashboardLinkButton
          page={billingPage}
          label={addPlanOnDashboardLabel()}
          testId="members-plan-required-link"
        />
      ) : null}
    </div>
  );
}

/**
 * Settings ▸ Members body: header, seats link, invite, legacy notice, the
 * list, and the invite / remove / role change dialogs.
 * Until the members read succeeds the list, Invite and the notice wait: a read
 * in flight shows loading, a failed one says so with Retry. The removal
 * confirm's preview is read for the member it names.
 */
export function MembersView(props: {
  readonly environmentId: string;
  readonly teamName: string;
  readonly teamHandle: string;
  readonly currentUserId: string;
  readonly viewerRole: TeamRole;
  readonly membersRead: MembersReadState;
  readonly members: readonly MembersListMember[];
  readonly legacyMembers: readonly string[];
  readonly legacyRoleNoticeSeenAt: number | null;
  readonly rowDetails: (subject: MembersDetailsSubject) => ReactNode;
  readonly onRetryMembers: () => void;
  readonly onInvite: (input: {
    readonly email: string;
    readonly role: TeamRole;
  }) => Promise<MembersInviteOutcome>;
  readonly onSetRole: (input: {
    readonly userId: string;
    readonly role: TeamRole;
  }) => Promise<MembersSetRoleOutcome>;
  readonly onRemove: (input: {
    readonly userId: string;
  }) => Promise<MembersRemoveOutcome>;
  /** Whether the invite, set-role and remove requests are in flight. */
  readonly invitePending: boolean;
  readonly setRolePending: boolean;
  readonly removePending: boolean;
  /** The name a host id shows as, null when this window does not know it. */
  readonly hostLabel: (hostId: string) => string | null;
  /** The admin dismissed the legacy-role notice; nothing else calls it. */
  readonly onNoticeSeen: () => void;
}): ReactNode {
  const {
    environmentId,
    teamName,
    teamHandle,
    currentUserId,
    membersRead,
    members,
    legacyMembers,
    legacyRoleNoticeSeenAt,
    rowDetails,
    onRetryMembers,
    onInvite,
    onSetRole,
    onRemove,
    invitePending,
    setRolePending,
    removePending,
    hostLabel,
    onNoticeSeen,
  } = props;
  const viewerIsAdmin = props.viewerRole === "admin";
  const peopleCount = acceptedPeopleCount(members);
  const pendingCount = pendingInviteCount(members);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<PendingRemove | null>(null);
  const [removeRefusal, setRemoveRefusal] = useState<string | null>(null);
  const [roleChange, setRoleChange] = useState<PendingRoleChange | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const removing = removeTargetOfKind(removeTarget, "accepted");
  const revoking = removeTargetOfKind(removeTarget, "pending-invite");
  const removeQuery = useEnvironmentMembersRemovalPreviewQuery(
    environmentId,
    targetUserId(removing),
  );
  const workNow = useTeamComputerWorkNow({
    environmentId,
    subject: targetUserId(removing),
    read: {
      method: "environment.members.removePreview",
      paramsFor: (userId) => ({ environmentId, userId }),
    },
  });
  const removePreview = previewState(removeQuery, workNow, hostLabel);

  const membersReady = membersRead === "ready";
  // Dismissed here: hidden at once, before the read that carries the seen
  // time comes back. Keyed by team so another team's notice still shows.
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const showNotice =
    membersReady &&
    viewerIsAdmin &&
    legacyRoleNoticeSeenAt === null &&
    dismissedFor !== environmentId;
  const dismissNotice = (): void => {
    setDismissedFor(environmentId);
    onNoticeSeen();
  };

  const listMembers = viewerIsAdmin
    ? members
    : members.filter((member) => member.inviteState !== "pending");

  const closeRemove = (): void => {
    setRemoveTarget(null);
    setRemoveRefusal(null);
  };

  const openRemove = (member: MembersListMember): void => {
    setRemoveRefusal(null);
    setRemoveTarget({
      kind: member.inviteState === "pending" ? "pending-invite" : "accepted",
      member,
    });
  };

  const openInvite = (): void => {
    setInviteOpen(true);
  };

  /**
   * One role write for both paths, the change written straight through and the
   * confirmed one: a refusal is said in the banner and handed back,
   * so a dialog that asked for the change stays open on it.
   */
  const writeRole = (
    input: { readonly userId: string; readonly role: TeamRole },
    onRefused: (line: string) => void,
    onWritten: () => void,
  ): void => {
    void onSetRole(input).then((outcome) => {
      const refusal = refusalFromSetRole(teamName, outcome);
      if (refusal === null) {
        onWritten();
        return;
      }
      onRefused(refusal);
      setBanner(refusal);
    });
  };

  const openRoleChange = (member: MembersListMember, role: TeamRole): void => {
    if (role === member.effectiveRole) return;
    if (roleChangeAsksFirst(member.effectiveRole, role)) {
      setRoleChange({
        member,
        nextRole: role,
        sending: false,
        refusal: null,
      });
      return;
    }
    writeRole(
      { userId: member.userId, role },
      () => undefined,
      () => undefined,
    );
  };

  const confirmRemove = (): void => {
    if (removeTarget === null) return;
    const removed = removeTarget;
    void onRemove({ userId: removed.member.userId }).then((outcome) => {
      const refusal = refusalFromRemove(teamName, outcome);
      if (refusal !== null) {
        setRemoveRefusal(refusal);
        setBanner(refusal);
        return;
      }
      announceRemoval(removed, teamName);
      closeRemove();
    });
  };

  const confirmRoleChange = (): void => {
    if (roleChange === null || roleChange.sending) return;
    const sent = { ...roleChange, sending: true };
    setRoleChange(sent);
    writeRole(
      { userId: sent.member.userId, role: sent.nextRole },
      (refusal) => setRoleChange({ ...sent, sending: false, refusal }),
      () => setRoleChange(null),
    );
  };

  const seatsPage = (signInUrl: string): string => {
    return seatsManagementUrl(signInUrl, teamHandle) ?? signInUrl;
  };

  // The notice is about the update, not about one member, so it names no role.
  const noticeSubject: MembersDetailsSubject = {
    environmentId,
    kind: "member",
    key: "",
    roleLabel: null,
  };

  return (
    <section className="flex flex-col gap-4" data-testid="members-view">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <p className="max-w-[72ch] text-ui-sm text-muted-foreground">
            {membersHeaderLine(teamName)}
          </p>
          {teamHandle.length === 0 ? null : (
            <DashboardLinkButton
              page={seatsPage}
              label={MANAGE_SEATS_LABEL}
              testId="members-seats-link"
            />
          )}
        </div>
        {viewerIsAdmin && membersReady ? (
          <Button
            type="button"
            onClick={openInvite}
            data-testid="members-invite"
          >
            {INVITE_LABEL}
          </Button>
        ) : null}
      </header>
      <MembersBanner
        banner={banner}
        teamName={teamName}
        teamHandle={teamHandle}
      />
      {showNotice ? (
        <LegacyRoleNotice
          teamName={teamName}
          names={legacyMembers}
          details={rowDetails(noticeSubject)}
          onDismiss={dismissNotice}
        />
      ) : null}
      <MembersReadFallback
        membersRead={membersRead}
        teamName={teamName}
        viewerIsAdmin={viewerIsAdmin}
        onRetry={onRetryMembers}
      />
      {membersReady ? (
        <MembersList
          environmentId={environmentId}
          teamName={teamName}
          currentUserId={currentUserId}
          viewerIsAdmin={viewerIsAdmin}
          members={members}
          visibleMembers={listMembers}
          pendingCount={pendingCount}
          peopleCount={peopleCount}
          legacyMembers={legacyMembers}
          rowDetails={rowDetails}
          onRoleChange={openRoleChange}
          onRemove={openRemove}
          onRetry={onRetryMembers}
        />
      ) : null}
      <InviteDialog
        open={inviteOpen}
        teamName={teamName}
        busy={invitePending}
        seatLine={<InviteSeatLine environmentId={environmentId} />}
        onOpenChange={setInviteOpen}
        onInvite={onInvite}
      />
      <RemovePreviewDialog
        open={removing !== null}
        memberName={targetName(removing)}
        memberEmail={removing?.email ?? null}
        confirmName={removing === null ? "" : memberFirstName(removing)}
        teamName={teamName}
        preview={removePreview}
        busy={removePending}
        blockedReason={removeRefusal}
        onOpenChange={(open) => {
          if (!open) closeRemove();
        }}
        onRetry={() => {
          void removeQuery.refetch();
        }}
        onConfirm={confirmRemove}
      />
      <RoleChangeDialog
        {...askedRoleChange(roleChange)}
        open={roleChange !== null}
        teamName={teamName}
        busy={setRolePending}
        onOpenChange={(open) => {
          if (!open) setRoleChange(null);
        }}
        onConfirm={confirmRoleChange}
      />
      <RevokeInviteDialog
        open={revoking !== null}
        teamName={teamName}
        member={revoking}
        busy={removePending}
        blockedReason={removeRefusal}
        onOpenChange={(open) => {
          if (!open) closeRemove();
        }}
        onConfirm={confirmRemove}
      />
    </section>
  );
}
