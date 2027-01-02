import {
  type HostNotificationCloudEntryV218,
  type HostNotificationOutcome,
} from "@traycer/protocol/host/notifications/host-notifications";
import { NOTIFICATION_EVENT_TYPES } from "@traycer/protocol/notifications/notification-entry";
import { formatNotification } from "@traycer/protocol/notifications/notification-formatter";
import {
  deriveHostNotificationStoppedReason,
  parseHostNotificationChatSender,
  parseHostOperationCommonPayload,
  parseKnownHostNotificationPayloadForKind,
  type HostNotificationBotServicePayload,
  type HostNotificationChatSender,
  type HostNotificationConnectorRequestEndedPayload,
  type HostOperationCommonPayload,
  type HostNotificationKnownPayload,
  type HostNotificationRotationProducer,
  type HostNotificationStoppedReason,
} from "@traycer/protocol/host/notifications/payloads";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { withIndefiniteArticle } from "@traycer/protocol/host/notifications/indefinite-article";
import {
  sandboxSettingsFailureLine,
  sandboxSettingsStepsLine,
} from "@traycer/protocol/host/sandbox-settings";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import type { AgentFailureReason } from "@traycer/protocol/persistence/epic/content-blocks";
import type { FallbackRungKind } from "@traycer/protocol/host/fallback-policy";
import { providerSignedOutMessage } from "@traycer/protocol/host/provider-display";
import {
  PROVIDER_DISPLAY_NAMES,
  providerIdSchema,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";

export interface HostNotificationPresentation {
  readonly title: string;
  readonly body: string;
}

/**
 * Canonical user-facing copy for one enriched host notification entry.
 *
 * The host and every renderer-facing surface consume this formatter so an
 * external delivery cannot drift from the in-app notification feed. Unknown,
 * future, cross-kind, or malformed semantic payloads degrade to the same safe
 * generic copy instead of throwing or exposing untrusted raw error text.
 */
export function formatHostNotificationPresentation(
  entry: HostNotificationCloudEntryV218,
): HostNotificationPresentation {
  const known = parseKnownHostNotificationPayloadForKind(
    entry.kind,
    entry.payload,
  );
  // A terminal agent's row is not a chat's: its host writes no sender.
  const sender =
    known === null || known.kind === "epic"
      ? null
      : parseHostNotificationChatSender(entry.payload);
  const common =
    entry.kind === "host.operation.finished"
      ? parseHostOperationCommonPayload(entry.payload)
      : null;
  return formatKnownHostNotificationPresentation(entry, known, sender, common);
}

/** For feed readers that already validated this entry's payload against its
 * kind. Use the same result for display and navigation, including null for
 * unknown or malformed payloads. */
export function formatKnownHostNotificationPresentation(
  entry: HostNotificationCloudEntryV218,
  known: HostNotificationKnownPayload | null,
  sender: HostNotificationChatSender | null,
  common: HostOperationCommonPayload | null,
): HostNotificationPresentation {
  const { agentName, title, agentContext } = knownPresentationContext(
    known,
    sender,
  );
  switch (entry.kind) {
    case "agent.stopped": {
      const context = chatContext(sender, agentName, title);
      if (
        entry.outcome !== "errored" &&
        known?.kind === "chat" &&
        known.personReply !== undefined
      ) {
        const { count, preview } = known.personReply;
        const unread =
          count > 1 && entry.readAt === null ? ` • ${count} unread` : "";
        return { title, body: `${context}${unread} • ${preview}` };
      }
      const reason = known === null ? null : knownStoppedReason(known);
      const providerId = known === null ? null : knownProviderId(known);
      const pending = known === null ? "none" : knownAgentStoppedPending(known);
      const unverified = known === null ? false : knownUnverified(known);
      const status = agentStoppedStatus(
        entry.outcome,
        reason,
        providerId,
        pending,
        unverified,
      );
      return {
        title,
        body: `${context} • ${status}`,
      };
    }
    case "agent.stalled":
      return {
        title,
        body: `${chatContext(sender, agentName, title)} • ${agentStalledStatus(known)}`,
      };
    case "workspace.operation.failed":
      return {
        title,
        body: `${agentContext} • ${workspaceOperationFailedStatus(known)}`,
      };
    case "approval.requested":
      return {
        title,
        body: `${agentContext} • ${resolvableRequestStatus(entry.resolvedAt, "Approval requested", "Approval resolved")}`,
      };
    case "interview.requested":
      return {
        title,
        body: `${agentContext} • ${resolvableRequestStatus(entry.resolvedAt, "Question waiting", "Question resolved")}`,
      };
    case "feedback.drafted":
      return {
        title,
        body: `${agentContext} • ${resolvableRequestStatus(entry.resolvedAt, "Feedback draft to review", "Feedback draft reviewed")}`,
      };
    case "request.opened":
      return {
        title,
        body: `${agentContext} • ${agentRequestStatus(entry.resolvedAt, known)}`,
      };
    case "bot.service": {
      const ended =
        known?.kind === "bot_service" ? botAccessEndedCopy(known) : null;
      if (ended !== null) {
        return entry.resolvedAt === null
          ? { title: `${ended.bot}${ended.needs}`, body: ended.body }
          : { title: ended.bot, body: ended.back };
      }
      return {
        title,
        body: `${agentContext} • ${botServiceStatus(entry.resolvedAt, known)}`,
      };
    }
    case "host.operation.finished":
      return hostOperationFinishedPresentation(entry.outcome, common, known);
    // Host-composed title, agent-authored reason as the context. The reason is
    // the only thing that says WHICH wall was hit, so it leads the body; a
    // payload this build cannot parse still gets the title and the status.
    case "browser.human.needed":
      return {
        title: "Browser needs you",
        body: `${browserHumanNeededReason(known) ?? "Browser"} • ${resolvableRequestStatus(entry.resolvedAt, "Waiting for you", "Resumed")}`,
      };
    // Host-composed titles. The subject is the secret's NAME (or, for a
    // request that names only a destination, the destination); the agent's
    // reason is never put into copy.
    case "secret.grant.requested":
      return {
        title: "Secret requested",
        body: `${secretGrantRequestSubject(known) ?? "A secret"} • Requested by a sandbox agent`,
      };
    case "secret.export.minted":
      return {
        title: "Secret exported",
        body: `${secretExportMintedSubject(known) ?? "A secret"} • Short-lived export created`,
      };
    case "secret.rotated":
      return secretRotatedPresentation(known);
    case "access.readonly.retired":
      if (known?.kind !== "readonly_access_retired") {
        return {
          title: "Read-only access removed",
          body: "Ask the task owner or team admin for access again.",
        };
      }
      if (known.scope === "task") {
        return {
          title: "Read-only task access removed",
          body: `Your read-only grant to ${known.taskTitle} was removed. Ask the task owner for access again. Other access you have is unchanged.`,
        };
      }
      return {
        title: known.invitation
          ? "Read-only team invitation removed"
          : "Read-only team membership removed",
        body: `Your read-only ${known.invitation ? "invitation to" : "membership in"} ${known.teamName} was removed. Ask the team admin for access again. Other access you have is unchanged.`,
      };
    case "team.member.removed":
    case "team.member.joined":
    case "team.policy.unapplied":
    case "team.policy.authority_expired":
    case "team.installing_admin.gone":
    case "team.plan.unlinked":
    case "team.pods.full":
      return teamNotificationPresentation(entry.kind, known);
    case "environment.move.stalled":
    case "environment.apply.failed":
    case "team.role.changed":
    case "team.host.returned":
    case "secret.removed":
      return environmentNotificationPresentation(entry.kind, known);
    case "sandbox.notice":
      return sandboxNoticePresentation(known, Date.now());
    case "notification.hooks.removed":
      return {
        title: "Notification hooks removed",
        body:
          known?.kind === "notification_hooks_removed"
            ? notificationHooksRemovedMessage(known.hostName, known.count)
            : "Review notification hooks on the affected computer.",
      };
    case "collab.invited":
      return {
        title: "Collaboration",
        body:
          known?.kind === "collab_invited"
            ? formatNotification(
                {
                  kind: NOTIFICATION_EVENT_TYPES.INVITED,
                  epicId: known.epicId,
                  actorName: known.actorName,
                },
                undefined,
              )
            : "You were invited to collaborate",
      };
    case "collab.role.changed":
      return {
        title: "Collaboration",
        body:
          known?.kind === "collab_role_changed"
            ? formatNotification(
                {
                  kind: NOTIFICATION_EVENT_TYPES.ROLE_CHANGED,
                  epicId: known.epicId,
                  actorName: known.actorName,
                  newRole: known.newRole,
                },
                undefined,
              )
            : "Your role in a task changed",
      };
    case "collab.revoked":
      return {
        title: "Collaboration",
        body:
          known?.kind === "collab_revoked"
            ? formatNotification(
                {
                  kind: NOTIFICATION_EVENT_TYPES.REVOKED,
                  epicId: known.epicId,
                  actorName: known.actorName,
                },
                undefined,
              )
            : "Your access to a task was removed",
      };
    case "collab.thread.created":
      return {
        title: "Collaboration",
        body:
          known?.kind === "collab_thread_created"
            ? formatNotification(
                {
                  kind: NOTIFICATION_EVENT_TYPES.THREAD_CREATED,
                  epicId: known.epicId,
                  artifactType: known.artifactType,
                  artifactId: known.artifactId,
                  threadId: known.threadId,
                  actorName: known.actorName,
                },
                undefined,
              )
            : "You were mentioned in a comment",
      };
    case "collab.comment.added":
      return {
        title: "Collaboration",
        body:
          known?.kind === "collab_comment_added"
            ? formatNotification(
                {
                  kind: NOTIFICATION_EVENT_TYPES.COMMENT_ADDED,
                  epicId: known.epicId,
                  artifactType: known.artifactType,
                  artifactId: known.artifactId,
                  threadId: known.threadId,
                  actorName: known.actorName,
                },
                undefined,
              )
            : "New reply in a comment thread",
      };
    case "collab.thread.resolved":
      return {
        title: "Collaboration",
        body:
          known?.kind === "collab_thread_resolved"
            ? formatNotification(
                {
                  kind: NOTIFICATION_EVENT_TYPES.THREAD_RESOLVED,
                  epicId: known.epicId,
                  artifactType: known.artifactType,
                  artifactId: known.artifactId,
                  threadId: known.threadId,
                  actorName: known.actorName,
                },
                undefined,
              )
            : "A comment thread was resolved",
      };
    case "collab.thread.deleted":
      return {
        title: "Collaboration",
        body:
          known?.kind === "collab_thread_deleted"
            ? formatNotification(
                {
                  kind: NOTIFICATION_EVENT_TYPES.THREAD_DELETED,
                  epicId: known.epicId,
                  artifactType: known.artifactType,
                  artifactId: known.artifactId,
                  threadId: known.threadId,
                  actorName: known.actorName,
                },
                undefined,
              )
            : "A comment thread was deleted",
      };
    case "a2a.review.decided":
      return {
        title: a2aReviewDecidedTitle(known),
        body: "Your agent's message to a team's bot",
      };
    case "a2a.review.pending":
      return {
        title: a2aReviewPendingTitle(
          known?.kind === "a2a_review_pending" ? known.pendingCount : null,
          "your team",
        ),
        body: "Open the review queue to approve or reject them",
      };
    case "task.move.requested":
      return {
        title: "A team wants to move a task to you",
        body: "Accept within 7 days, or it stays with the team",
      };
    case "task.move.ended":
      return taskMoveEndedPresentation(known);
    // A row that carries its task's title is shown under that instead.
    case "setup.image.failed": {
      const saved =
        known?.kind === "setup_image_failed" && known.versionNumber !== null
          ? `Setup v${String(known.versionNumber)}`
          : "Your setup";
      return {
        title: "Sandbox setup",
        body: `${saved} is saved, but its image did not build. Nothing has changed on any sandbox.`,
      };
    }
    case "setup.proposal.sent":
      return setupProposalSentPresentation(known);
    case "bot.told":
      return known?.kind === "bot_told"
        ? { title: known.title, body: known.message }
        : { title: "Your bot has an answer", body: "Open the chat to read it" };
    case "connector.approved":
      return known?.kind === "connector_approved"
        ? { title: known.title, body: known.message }
        : {
            title: "A connector was approved",
            body: "Connect it under Connectors in Settings",
          };
    case "connector.request.ended":
      return known?.kind === "connector_request_ended"
        ? connectorRequestEndedPresentation(known)
        : { title: "Connectors", body: "Settings" };
    case "environment.join.answered":
      return {
        title:
          known?.kind === "environment_join_answered"
            ? known.state === "approved"
              ? "Request to join approved"
              : "Request to join declined"
            : "Request to join answered",
        body: "",
      };
    case "environment.join.requested":
      return { title: "Request to join an environment", body: "" };
    case "team.computer.claimed":
      return known?.kind === "team_computer_claimed"
        ? {
            title: `${known.claimantName} claimed ${known.computerName ?? "a computer"}`,
            body: `It no longer belongs to ${known.teamName}.`,
          }
        : {
            title: "A computer was claimed",
            body: "It no longer belongs to the team.",
          };
  }
}

/** How many repositories a row names before it counts the rest. */
const NAMED_REPOSITORIES_MAX = 3;

const repositoryList = new Intl.ListFormat("en-GB", {
  style: "long",
  type: "conjunction",
});

function setupProposalSentPresentation(
  known: HostNotificationKnownPayload | null,
): HostNotificationPresentation {
  const sent = known?.kind === "setup_proposal_sent" ? known : null;
  const repositories = sent?.repositories ?? [];
  const named = repositories.slice(0, NAMED_REPOSITORIES_MAX);
  const more = repositories.length - named.length;
  const list = repositoryList.format(
    more > 0 ? [...named, `${String(more)} more`] : named,
  );
  return {
    title: `${sent?.actorName ?? "Someone"} sent you a setup to save`,
    body: list === "" ? "Open it to review and save" : `For ${list}`,
  };
}

export function connectorRequestEndedPresentation(
  ended: HostNotificationConnectorRequestEndedPayload,
): HostNotificationPresentation {
  return {
    title: connectorRequestEndedTitle(ended),
    body: GITHUB_ACCOUNT_COPY.notifyPlace(ended.teamName ?? "Personal"),
  };
}

function connectorRequestEndedTitle(
  ended: HostNotificationConnectorRequestEndedPayload,
): string {
  switch (ended.outcome) {
    case "connected":
      return GITHUB_ACCOUNT_COPY.notifyConnected(ended.accountName);
    case "approved":
      return GITHUB_ACCOUNT_COPY.notifyApproved(ended.accountName);
    case "declined":
      return GITHUB_ACCOUNT_COPY.notifyDeclined(ended.accountName);
  }
}

function taskMoveEndedPresentation(
  known: HostNotificationKnownPayload | null,
): HostNotificationPresentation {
  if (known?.kind !== "task_move_ended") {
    return {
      title: "Task move ended",
      body: "Open the task to see where it is",
    };
  }
  switch (known.endReason) {
    case "moved":
      if (known.readerLostAccess) {
        return {
          title: "Task moved",
          body:
            known.to === "team"
              ? "It moved to another team"
              : "It moved to another person",
        };
      }
      return {
        title: "Task moved",
        body:
          known.to === "team"
            ? "It now belongs to the team. People outside the team no longer have access"
            : "It's now a personal task. The team no longer has access",
      };
    case "cancelled":
      return {
        title: "Task move cancelled",
        body: "The task stayed where it was",
      };
    case "declined":
      return {
        title: "Task move declined",
        body: "The task stays with the team",
      };
    case "expired":
      return {
        title: "Task move request expired",
        body: "No one answered within 7 days. The task stays with the team",
      };
    case "auto-cancelled":
      return {
        title: "Task move cancelled",
        body: "It could not finish, so the task stayed where it was",
      };
  }
}

/**
 * The waiting count's title for `teamName` ("your team" when the reader
 * cannot name it). A count this build cannot read says only that some wait.
 */
export function a2aReviewPendingTitle(
  pendingCount: number | null,
  teamName: string,
): string {
  if (pendingCount === null) {
    return `Messages waiting for ${teamName}'s review`;
  }
  return pendingCount === 1
    ? `1 message waiting for ${teamName}'s review`
    : `${String(pendingCount)} messages waiting for ${teamName}'s review`;
}

/** Approval releases the message toward the bot; it never claims receipt. */
function a2aReviewDecidedTitle(
  known: HostNotificationKnownPayload | null,
): string {
  if (known?.kind !== "a2a_review_decided") return "Message reviewed";
  switch (known.decision) {
    case "approved":
      return "Approved and released for delivery";
    case "rejected":
      return "Rejected and not released to the bot";
    case "withheld":
      return "Approved, but not released: access changed";
  }
}

export function notificationHooksRemovedMessage(
  hostName: string,
  count: number,
): string {
  return count === 1
    ? `Removed 1 notification hook from ${hostName} because it could send its private data.`
    : `Removed ${count} notification hooks from ${hostName} because they could send its private data.`;
}

const SANDBOX_FILES_LINE =
  "Files on this sandbox cannot be recovered; published conversations stay readable.";

/** The confirmed event's clock time in the viewer's current time zone. */
function sandboxEventTime(at: number): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

/**
 * When a sandbox is destroyed, in the reader's own time zone: `at 10:36`
 * today, `tomorrow at 10:36`, `on Oct 27 at 10:36` after that. The formats
 * are built per call, so a zone changed while the app runs is read.
 */
export function sandboxDestroyWhen(destroyAt: number, now: number): string {
  const at = new Date(destroyAt);
  const time = sandboxEventTime(destroyAt);
  const today = new Date(now);
  const tomorrow = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() + 1,
  );
  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(at, today)) return `at ${time}`;
  if (sameDay(at, tomorrow)) return `tomorrow at ${time}`;
  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
  }).format(at);
  return `on ${date} at ${time}`;
}

/** `sandbox.notice`: The server no longer writes this kind; readers drop it. */
function sandboxNoticePresentation(
  known: HostNotificationKnownPayload | null,
  now: number,
): HostNotificationPresentation {
  if (known?.kind !== "sandbox_notice") {
    return { title: "Sandbox", body: "Open Details to see what happened" };
  }
  const name = known.sandboxName.length > 0 ? known.sandboxName : "A sandbox";
  const notice = known.notice;
  switch (notice.kind) {
    case "resting_warning":
      return {
        title: `${name} is destroyed ${sandboxDestroyWhen(notice.destroyAt, now)} unless you use it`,
        body: SANDBOX_FILES_LINE,
      };
    case "resting_destroyed":
      return {
        title: `${name} was destroyed after resting`,
        body: SANDBOX_FILES_LINE,
      };
    case "frozen":
      return {
        title: `${name} is frozen`,
        body:
          notice.cause === "credits"
            ? "Add credits to use it again."
            : "Its paying member left the team.",
      };
    case "frozen_warning":
      return {
        title:
          notice.daysLeft === 1
            ? `${name} is deleted tomorrow`
            : `${name} is deleted in ${notice.daysLeft} days`,
        body: "Add credits to keep it; otherwise it is deleted with its files.",
      };
    case "frozen_deleting":
      return {
        title: `${name} is being deleted`,
        body: "It was frozen for lack of credits for 30 days.",
      };
    case "frozen_destroyed":
      return {
        title: `${name} was deleted`,
        body: "It was frozen for lack of credits for 30 days.",
      };
    case "create_failed":
      return {
        title: `${name} couldn't start`,
        body: "Open Details to see why.",
      };
    case "lost":
      return {
        title: `${name} was lost`,
        body: "The provider no longer has it; its files could not be kept.",
      };
    case "destroyed_by_member": {
      const actor = notice.actorName ?? "A member";
      if (notice.destroyedAt !== undefined) {
        const time = sandboxEventTime(notice.destroyedAt);
        return {
          title: `${actor} destroyed ${name} at ${time}.`,
          body: [
            "Its files are gone.",
            ...(notice.stoppedAgentTaskTitles ?? []).map(
              (taskTitle) => `Your agent in ${taskTitle} was stopped.`,
            ),
          ].join(" "),
        };
      }
      return {
        title: `${actor} destroyed ${name}`,
        body: SANDBOX_FILES_LINE,
      };
    }
    case "manual_rest": {
      const done = notice.verb === "suspend" ? "suspended" : "stopped";
      const confirmed = notice.outcome === "confirmed";
      if (confirmed && !notice.byYou && notice.confirmedAt !== undefined) {
        return {
          title: `${notice.actorName ?? "A member"} ${done} ${name} at ${sandboxEventTime(notice.confirmedAt)}.`,
          body: "",
        };
      }
      let title: string;
      if (notice.byYou) {
        title = confirmed
          ? `${notice.verb === "suspend" ? "Suspended" : "Stopped"} ${name}`
          : `Couldn't ${notice.verb} ${name}`;
      } else {
        const actor = notice.actorName ?? "A member";
        title = confirmed
          ? `${actor} ${done} ${name}`
          : `${actor} couldn't ${notice.verb} ${name}`;
      }
      return {
        title,
        body: confirmed ? "Its files are kept." : "It is still running.",
      };
    }
  }
}

/**
 * The environments rows. The server no longer writes these kinds and readers
 * drop them, except `team.role.changed` — a named exception of the center's,
 * which is written and shown, so the copy composed for it below is read.
 */
function environmentNotificationPresentation(
  kind:
    | "environment.move.stalled"
    | "environment.apply.failed"
    | "team.role.changed"
    | "team.host.returned"
    | "secret.removed",
  known: HostNotificationKnownPayload | null,
): HostNotificationPresentation {
  switch (kind) {
    case "environment.move.stalled":
      return {
        title: "Move to Personal stalled",
        body:
          known?.kind === "environment_move_stalled"
            ? `${known.hostName} • ${known.remaining === 1 ? "1 item" : `${known.remaining} items`} not in Personal yet`
            : "A computer's move to Personal stopped before it finished",
      };
    case "environment.apply.failed": {
      const sandbox =
        known?.kind === "environment_apply_failed" ? known.sandbox : null;
      if (sandbox !== null && sandbox !== undefined)
        return {
          title: sandboxSettingsFailureLine(
            sandbox.name,
            sandbox.configurationName,
            "SBX-0520",
          ),
          body: [
            "Compute is charged while it is awake.",
            sandboxSettingsStepsLine(sandbox),
          ]
            .filter(Boolean)
            .join(" "),
        };
      return {
        title: "Setting not applied",
        body:
          known?.kind === "environment_apply_failed"
            ? `${known.hostName} • A setting could not be applied`
            : "A host could not apply a setting",
      };
    }
    case "team.role.changed":
      return {
        title: "Your role changed",
        body:
          known?.kind === "team_role_changed"
            ? `${known.teamName} • You're now ${roleName(known.to)} (you were ${roleName(known.from)}).`
            : "Your role in a team changed",
      };
    case "team.host.returned":
      return {
        title: "Computer back on your own settings",
        body:
          known?.kind === "team_host_returned"
            ? `${known.hostName} • No longer runs ${known.teamName}`
            : "A computer no longer runs a team's settings",
      };
    case "secret.removed":
      return {
        title: "Secret removed",
        body:
          known?.kind === "secret_removed"
            ? `${known.secretName} • ${secretRemovedStatus(known.outcome)}`
            : "A secret was removed",
      };
  }
}

/**
 * A role read off a payload as a string; a role newer than this build reads
 * as-is. `viewer` is retired and no notice reports a move to or from it any
 * more, but a notice written before the retirement still names it, and an old
 * row renders the sentence it always did.
 */
function roleName(role: string): string {
  switch (role) {
    case "owner":
    case "admin":
    case "editor":
    case "viewer":
      return withIndefiniteArticle(role);
    default:
      return role;
  }
}

function secretRemovedStatus(
  outcome: "revoked" | "cleanup_requested" | "destroyed",
): string {
  switch (outcome) {
    case "revoked":
      return "Revoked";
    case "cleanup_requested":
      return "Revoked; removing it from its hosts";
    case "destroyed":
      return "Destroyed";
  }
}

/** `secret.rotated`: The server no longer writes this kind; readers drop it. */
function secretRotatedPresentation(
  known: HostNotificationKnownPayload | null,
): HostNotificationPresentation {
  const title = "Secret value replaced";
  if (known?.kind !== "secret_rotated") {
    return { title, body: "A secret • Value replaced" };
  }
  const subject = known.secretName;
  switch (known.state) {
    case "accepted":
    case "enforcing":
      return {
        title,
        body: `${subject} • New value accepted, closing old sessions`,
      };
    case "stalled":
      return {
        title,
        body: `${subject} • Not confirmed after a minute; you can stop the sandbox`,
      };
    case "enforced": {
      const proof = rotationProofSummary(known.evidence);
      return {
        title,
        body:
          proof === null
            ? `${subject} • Enforced`
            : `${subject} • Enforced: ${proof}`,
      };
    }
    case "failed":
      return { title, body: `${subject} • Replacing the value failed` };
    default:
      return { title, body: `${subject} • Value replaced` };
  }
}

/**
 * "3 sessions closed, cached keys dropped": the known evidence summed over
 * every producer. A kind this build does not know adds nothing; a producer
 * contained by expiry supplies no count.
 */
function rotationProofSummary(
  producers: readonly HostNotificationRotationProducer[],
): string | null {
  let sessions = 0;
  let sawSessions = false;
  let cachesDropped = false;
  let probed = false;
  for (const producer of producers) {
    for (const entry of producer.evidence ?? []) {
      if (entry.kind === "session_closed") {
        sawSessions = true;
        sessions += entry.count ?? 0;
      } else if (entry.kind === "cache_cleared") {
        cachesDropped = true;
      } else if (entry.kind === "probe_refused") {
        probed = true;
      }
    }
  }
  const parts: string[] = [];
  if (sawSessions && sessions > 0) {
    parts.push(
      sessions === 1 ? "1 session closed" : `${sessions} sessions closed`,
    );
  }
  if (cachesDropped) parts.push("cached keys dropped");
  if (probed) parts.push("old value refused");
  return parts.length === 0 ? null : parts.join(", ");
}

/** The team rows. The server no longer writes these kinds; readers drop them. */
function teamNotificationPresentation(
  kind:
    | "team.member.removed"
    | "team.member.joined"
    | "team.policy.unapplied"
    | "team.policy.authority_expired"
    | "team.installing_admin.gone"
    | "team.plan.unlinked"
    | "team.pods.full",
  known: HostNotificationKnownPayload | null,
): HostNotificationPresentation {
  switch (kind) {
    case "team.member.removed": {
      if (known?.kind !== "team_member_removed") {
        return { title: "Member removed", body: "A team member was removed" };
      }
      if (known.toRemovedMember === true) {
        return {
          title: "No longer a member",
          body: `You are no longer a member of ${known.teamName}.`,
        };
      }
      const done = known.hosts.filter(
        (host) =>
          host.stopped === "done" &&
          host.credentialClosed === "done" &&
          host.replacementDelivered === "done",
      ).length;
      return {
        title: "Member removed",
        body:
          done === known.hosts.length
            ? `${known.memberName} is no longer in ${known.teamName}.`
            : `${known.memberName} • ${known.teamName} • ${done} of ${known.hosts.length} hosts done`,
      };
    }
    case "team.member.joined":
      if (known?.kind !== "team_member_joined") {
        return { title: "Member joined", body: "Someone joined your team" };
      }
      return known.toNewcomer
        ? {
            title: `Welcome to ${known.teamName}`,
            body: `Open a tab on one of ${known.teamName}'s sandboxes, or create one`,
          }
        : {
            title: "Member joined",
            body: `${known.memberName} • Joined ${known.teamName}`,
          };
    case "team.policy.unapplied":
      return {
        title: "Policy not applied yet",
        body:
          known?.kind === "team_policy_unapplied"
            ? `${known.teamName} • No host has applied the latest policy yet`
            : "No host has applied the latest policy yet",
      };
    case "team.policy.authority_expired":
      return {
        title: "Policy lapsed on a host",
        body:
          known?.kind === "team_policy_authority_expired"
            ? `${known.hostName} • Its ${known.teamName} policy has lapsed`
            : "A host's team policy has lapsed",
      };
    case "team.installing_admin.gone":
      return {
        title: "GitHub needs an installing admin",
        body:
          known?.kind === "team_installing_admin_gone"
            ? `${installingAdminGoneLine(known.adminName, known.teamName, known.reason)} • Git fails on every ${known.teamName} sandbox until another admin connects GitHub`
            : "Git fails on every team sandbox until another admin connects GitHub",
      };
    case "team.plan.unlinked":
      return {
        title: "Team plan unlinked",
        body:
          known?.kind === "team_plan_unlinked"
            ? `${known.teamName} • Its plan was unlinked`
            : "A team's plan was unlinked",
      };
    case "team.pods.full":
      return {
        title: "Every pod is full",
        body:
          known?.kind === "team_pods_full"
            ? `${known.teamName} • All ${known.podCount} pods are full; add a pod`
            : "Every team pod is full; add a pod",
      };
  }
}

function installingAdminGoneLine(
  adminName: string,
  teamName: string,
  reason: string,
): string {
  switch (reason) {
    case "left":
      return `${adminName} left ${teamName}`;
    case "demoted":
      return `${adminName} is no longer an admin of ${teamName}`;
    case "unlinked":
      return `${adminName} unlinked GitHub`;
    default:
      return `${adminName} can no longer install GitHub for ${teamName}`;
  }
}

function secretGrantRequestSubject(
  known: HostNotificationKnownPayload | null,
): string | null {
  if (known?.kind !== "secret_grant_request") return null;
  return known.secretName ?? known.destination;
}

function secretExportMintedSubject(
  known: HostNotificationKnownPayload | null,
): string | null {
  return known?.kind === "secret_export_minted" ? known.secretName : null;
}

function browserHumanNeededReason(
  known: HostNotificationKnownPayload | null,
): string | null {
  return known?.kind === "browser_human_needed" ? known.reason : null;
}

/**
 * Three-tier degradation for a host-wide operation completion, resolved as a
 * per-FIELD fallback chain rather than a first-match-wins branch:
 *
 *  1. a KNOWN operation payload's own copy, when that arm supplies any
 *     (`hostOperationKnownCopy`);
 *  2. the common `operation`/`title`/`message` convention read leniently off
 *     the open record, so an operation newer than this build still shows
 *     host-composed copy;
 *  3. generic copy, keyed only off the durable `outcome` column.
 *
 * Resolve each field separately so a missing title or body preserves the
 * host's copy. Future operations can use the same outer kind and supply
 * copy for email and hooks through the common fields.
 */
function hostOperationFinishedPresentation(
  outcome: HostNotificationOutcome,
  common: HostOperationCommonPayload | null,
  known: HostNotificationKnownPayload | null,
): HostNotificationPresentation {
  const operationCopy = known === null ? null : hostOperationKnownCopy(known);
  return {
    title:
      operationCopy?.title ??
      common?.title ??
      hostOperationGenericTitle(outcome),
    body:
      operationCopy?.body ??
      common?.message ??
      hostOperationGenericBody(outcome),
  };
}

/**
 * Per-operation copy for a payload arm this build fully understands, or
 * `null` to inherit the common-field/generic copy below it.
 *
 * Exhaustive over the known payload union so every operation arm gets a
 * compile-visible slot here. A Task-scoped operation may replace the title
 * with its Task name, but must retain the host-composed operation result in
 * the body. Host-wide rows inherit the common payload copy unchanged.
 */
export function hostOperationKnownCopy(
  payload: HostNotificationKnownPayload,
): { readonly title: string | null; readonly body: string | null } | null {
  switch (payload.kind) {
    case "chat":
    case "epic":
    case "agent_stalled":
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
    // The browser park row's copy is composed above from the entry itself, not
    // from the payload arm: `reason` is the body's context, never a title.
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return null;
    // The host no longer writes the worktree operations; readers drop them.
    case "worktree_deletion": {
      const taskTitle = nonEmptyTitle(payload.taskTitle ?? null);
      if (
        payload.source !== "task_sweep" ||
        payload.epicId === undefined ||
        taskTitle === null
      ) {
        return null;
      }
      return {
        title: taskTitle,
        body: `${payload.title} • ${payload.message}`,
      };
    }
    case "worktree_auto_cleanup":
      return null;
    // Retains the host-composed copy used by delivery hooks.
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    // A bot's rows keep the copy their host or the server composed.
    case "bot_thread_verdict":
    case "bot_conversation":
      return null;
  }
}

function hostOperationGenericTitle(outcome: HostNotificationOutcome): string {
  return outcome === "errored"
    ? "Host operation failed"
    : "Host operation finished";
}

function hostOperationGenericBody(outcome: HostNotificationOutcome): string {
  if (outcome === "errored") return "Host operation • Failed";
  if (outcome === "stopped") return "Host operation • Stopped";
  return "Host operation • Done";
}

// The protocol records only whether an approval/interview has resolved, not
// how it resolved. Keep the canonical formatter honest and shared across the
// in-app feed and external hook deliveries.
function resolvableRequestStatus(
  resolvedAt: number | null,
  waitingLabel: string,
  resolvedLabel: string,
): string {
  return resolvedAt === null ? waitingLabel : resolvedLabel;
}

function agentRequestStatus(
  resolvedAt: number | null,
  known: HostNotificationKnownPayload | null,
): string {
  const kind = known?.kind === "agent_request" ? known.requestKind : "input";
  if (kind === "permission") {
    return resolvableRequestStatus(
      resolvedAt,
      "Approval requested",
      "Approval resolved",
    );
  }
  if (kind === "secret") {
    return resolvableRequestStatus(
      resolvedAt,
      "Secret requested",
      "Secret decided",
    );
  }
  return resolvableRequestStatus(
    resolvedAt,
    "Question waiting",
    "Question resolved",
  );
}

/**
 * The words of a row whose service ended its access, for the feed and a phone's
 * push alike: `bot` with `needs` is the title. Null for any other cause.
 */
export function botAccessEndedCopy({
  cause,
  chatTitle,
  otherBots,
  service,
}: HostNotificationBotServicePayload): {
  readonly bot: string;
  readonly needs: string;
  readonly body: string;
  readonly back: string;
} | null {
  if (cause !== "access_ended") return null;
  const label = connectorProviderLabel(service);
  return {
    bot: chatNameOf(chatTitle, null) ?? "Your bot",
    needs:
      otherBots === undefined
        ? " needs you"
        : ` and ${otherBots} more need you`,
    body: `${label} access ended`,
    back: `${label} connected`,
  };
}

function botServiceStatus(
  resolvedAt: number | null,
  known: HostNotificationKnownPayload | null,
): string {
  if (known?.kind === "bot_service" && known.cause === "post_failed")
    return `A message to ${connectorProviderLabel(known.service)} failed`;
  if (resolvedAt !== null) return "Answering again";
  if (known?.kind !== "bot_service") return "Needs you";
  if (known.cause === "credits") return "Out of credits";
  return botAccountStoppedText(known.account);
}

/**
 * A bot's `sign_in` stop as a stored row words it: the row does not say
 * whether the account is signed out, switched off or removed.
 */
export function botAccountStoppedText(account: string | null): string {
  return `${nonEmptyTitle(account) ?? "Its AI account"} can’t be used right now`;
}

function knownPresentationContext(
  known: HostNotificationKnownPayload | null,
  sender: HostNotificationChatSender | null,
) {
  const agentName =
    known === null ? null : nonEmptyTitle(knownAgentName(known));
  const chatTitle =
    known === null ? null : nonEmptyTitle(knownChatTitle(known));
  const taskTitle =
    known === null ? null : nonEmptyTitle(knownTaskTitle(known));
  const title = taskTitle ?? chatTitle ?? agentName ?? "Task";
  return {
    agentName,
    title,
    agentContext: chatContext(sender, chatTitle, title),
  };
}

/**
 * The task title a chat-scoped payload carries, or `null` for a payload that
 * has no task at all.
 *
 * The switch must cover host-wide payloads too. They can lack a taskTitle
 * because they address neither an epic nor a chat.
 */
function knownTaskTitle(payload: HostNotificationKnownPayload): string | null {
  switch (payload.kind) {
    case "chat":
    case "epic":
    case "agent_stalled":
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
      return payload.taskTitle;
    case "worktree_deletion":
      return payload.taskTitle ?? null;
    case "worktree_auto_cleanup":
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    case "bot_thread_verdict":
    case "bot_conversation":
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return null;
  }
}

function knownAgentName(payload: HostNotificationKnownPayload): string | null {
  switch (payload.kind) {
    case "chat":
    case "epic":
    case "agent_stalled":
      return payload.agentName;
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
    case "worktree_deletion":
    case "worktree_auto_cleanup":
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    case "bot_thread_verdict":
    case "bot_conversation":
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return null;
  }
}

function knownChatTitle(payload: HostNotificationKnownPayload): string | null {
  switch (payload.kind) {
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
      return payload.chatTitle;
    case "chat":
    case "epic":
    case "agent_stalled":
    case "worktree_deletion":
    case "worktree_auto_cleanup":
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    case "bot_thread_verdict":
    case "bot_conversation":
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return null;
  }
}

function knownStoppedReason(
  payload: HostNotificationKnownPayload,
): string | null {
  switch (payload.kind) {
    case "chat":
    case "epic":
      return (
        payload.reason ??
        deriveHostNotificationStoppedReason(payload.code ?? null)
      );
    case "agent_stalled":
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
    case "worktree_deletion":
    case "worktree_auto_cleanup":
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    case "bot_thread_verdict":
    case "bot_conversation":
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return null;
  }
}

function knownProviderId(
  payload: HostNotificationKnownPayload,
): ProviderId | null {
  switch (payload.kind) {
    case "chat":
    case "epic": {
      const parsed = providerIdSchema.safeParse(payload.providerId);
      return parsed.success ? parsed.data : null;
    }
    case "agent_stalled":
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
    case "worktree_deletion":
    case "worktree_auto_cleanup":
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    case "bot_thread_verdict":
    case "bot_conversation":
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return null;
  }
}

function agentStoppedStatus(
  outcome: HostNotificationOutcome,
  reason: string | null,
  providerId: ProviderId | null,
  pending: AgentStoppedPending,
  unverified: boolean,
): string {
  if (outcome === "errored") {
    return agentStoppedFailureStatus(reason, providerId);
  }
  if (outcome === "stopped") return "Stopped";
  switch (pending) {
    case "own_work":
      return "Replied, still working";
    case "agent_reply":
      return "Replied, waiting on another agent";
    case "none":
      break;
  }
  if (unverified) return "Paused, not verified";
  return "Done";
}

function knownUnverified(payload: HostNotificationKnownPayload): boolean {
  switch (payload.kind) {
    case "chat":
      return payload.unverified === true;
    case "epic":
    case "agent_stalled":
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
    case "worktree_deletion":
    case "worktree_auto_cleanup":
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    case "bot_thread_verdict":
    case "bot_conversation":
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return false;
  }
}

/** What a completed agent's row is still waiting on, if anything. */
type AgentStoppedPending = "none" | "own_work" | "agent_reply";

function knownAgentStoppedPending(
  payload: HostNotificationKnownPayload,
): AgentStoppedPending {
  switch (payload.kind) {
    case "chat":
    case "epic":
      if (payload.backgroundWorkRunning !== true) return "none";
      return payload.awaitingAgentReply === true ? "agent_reply" : "own_work";
    case "agent_stalled":
    case "approval":
    case "interview":
    case "feedback_draft":
    case "agent_request":
    case "bot_service":
    case "workspace_operation_failed":
    case "worktree_deletion":
    case "worktree_auto_cleanup":
    case "managed_command_delivery_parked":
    case "workspace_recovery":
    case "bot_thread_verdict":
    case "bot_conversation":
    case "browser_human_needed":
    case "secret_grant_request":
    case "secret_export_minted":
    case "secret_rotated":
    case "team_member_removed":
    case "team_member_joined":
    case "team_policy_unapplied":
    case "team_policy_authority_expired":
    case "team_installing_admin_gone":
    case "team_plan_unlinked":
    case "team_pods_full":
    case "environment_move_stalled":
    case "environment_apply_failed":
    case "team_role_changed":
    case "team_host_returned":
    case "secret_removed":
    case "sandbox_notice":
    case "readonly_access_retired":
    case "notification_hooks_removed":
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
    case "a2a_review_decided":
    case "a2a_review_pending":
    case "task_move_requested":
    case "task_move_ended":
    case "setup_image_failed":
    case "setup_proposal_sent":
    case "bot_told":
    case "connector_approved":
    case "connector_request_ended":
    case "environment_join_requested":
    case "environment_join_answered":
    case "team_computer_claimed":
      return "none";
  }
}

/**
 * Short, PROVIDER-INDEPENDENT label for one stopped reason.
 *
 * Deliberately a second map beside {@link agentStoppedFailureStatus} rather
 * than a lift of it. The two surfaces want opposite shapes and must not be
 * merged:
 *
 * - `agentStoppedFailureStatus` is NOTIFICATION copy: sentence-shaped and
 *   provider-aware ("Provider is temporarily unavailable", "Anthropic rate
 *   limit reached", and for `auth` it delegates to `providerSignedOutMessage`,
 *   which gives Reasonix an API-key-specific sentence). It is a `body` line a
 *   user reads out of context, so it names the provider and tells them what to
 *   do. Its output must not change.
 * - This map is a NOUN PHRASE for a settings matrix row and the fallback cards,
 *   where the provider is already on screen in the identity chip and repeating
 *   it inside the label is noise.
 */
export const FALLBACK_REASON_LABELS: Record<
  HostNotificationStoppedReason,
  string
> = {
  rate_limit: "Rate limit reached",
  billing: "Billing issue",
  model_unavailable: "Model unavailable",
  provider_unavailable: "Temporarily unavailable",
  auth: "Signed out",
  provider_connection_failed: "Connection failed",
  context_exhausted: "Context limit reached",
  request_rejected: "Provider rejected the request",
  turn_start_timeout: "Provider did not start in time",
  missing_terminal_event: "Provider stopped responding",
  background_work_failed: "Background work stopped",
  session_budget: "Session limit reached",
};

/**
 * {@link FALLBACK_REASON_LABELS} keyed by the PERSISTED failure vocabulary.
 *
 * Indexing a `Record<HostNotificationStoppedReason, string>` with an
 * `AgentFailureReason` is the compile-time proof that persisted ⊆ host;
 * `runtimeFailureReason` (`host/agent/gui/agent-runtime.ts`) proves the other
 * direction. Between them the two lists cannot drift, which is what lets
 * `content-blocks.ts` re-declare the taxonomy instead of importing it across a
 * layer boundary it may not cross.
 */
export function fallbackReasonLabel(reason: AgentFailureReason): string {
  return FALLBACK_REASON_LABELS[reason];
}

/**
 * What a ladder step is called in USER-FACING text.
 *
 * `"rung"` and `"ladder"` are engine words on the ux-surfaces never-say list,
 * and so are the step ids themselves - a notice row reading `Rung: tier` is
 * two of them in four characters. The settings panel already resolved this for
 * its own surfaces (`FALLBACK_RUNG_COPY`, which calls the concept a "step");
 * this map exists because a notice's `details` value is built HOST-side and the
 * GUI cannot fix it on the way out. That is the same constraint that put
 * {@link FALLBACK_REASON_LABELS} here rather than in the client: a `details`
 * value is an open `string`, so a GUI-side lookup would be a string-indexed
 * cast that fails open on anything it has not heard of.
 *
 * `"manual"` is not a ladder step - it is what the cursor reads as when the
 * user picked the destination themselves, so the ladder index names no rung.
 */
export const FALLBACK_RUNG_LABELS: Record<FallbackRungKind | "manual", string> =
  {
    profile: "Another profile",
    tier: "Equivalent model",
    wait: "Waiting for reset",
    notify: "Notify only",
    manual: "Chosen by you",
  };

export function fallbackRungLabel(rung: FallbackRungKind | "manual"): string {
  return FALLBACK_RUNG_LABELS[rung];
}

function agentStoppedFailureStatus(
  reason: string | null,
  providerId: ProviderId | null,
): string {
  switch (reason) {
    case "auth":
      return providerId === null
        ? "Provider is signed out. Reconnect to continue."
        : providerSignedOutMessage(providerId);
    case "rate_limit":
      return providerSpecificFailureStatus(
        providerId,
        "Rate limit reached",
        (providerName) => `${providerName} rate limit reached`,
      );
    case "billing":
      return providerSpecificFailureStatus(
        providerId,
        "Provider billing issue",
        (providerName) => `${providerName} billing issue`,
      );
    case "model_unavailable":
      return "Model unavailable";
    case "provider_unavailable":
      return providerSpecificFailureStatus(
        providerId,
        "Provider is temporarily unavailable",
        (providerName) => `${providerName} is temporarily unavailable`,
      );
    case "provider_connection_failed":
      return providerSpecificFailureStatus(
        providerId,
        "Provider connection failed",
        (providerName) => `Connection to ${providerName} failed`,
      );
    case "context_exhausted":
      return "Context limit reached";
    case "request_rejected":
      return providerSpecificFailureStatus(
        providerId,
        "Provider rejected the request",
        (providerName) => `${providerName} rejected the request`,
      );
    case "turn_start_timeout":
      return "Provider did not start in time";
    case "missing_terminal_event":
      return "Provider stopped responding";
    case "background_work_failed":
      return "Background work stopped";
    // Provider-NEUTRAL even though only one provider emits the code today, and
    // for the same reason `context_exhausted` is: the limit is a property of
    // this conversation, not of the account or the vendor's capacity. Naming
    // the provider here would read as a provider-side condition, which is
    // precisely the misreading that made this a `rate_limit` in the first place.
    case "session_budget":
      return "Session limit reached";
    case null:
    default:
      return "Failed";
  }
}

function providerSpecificFailureStatus(
  providerId: ProviderId | null,
  genericStatus: string,
  providerStatus: (providerName: string) => string,
): string {
  return providerId === null
    ? genericStatus
    : providerStatus(PROVIDER_DISPLAY_NAMES[providerId]);
}

function agentStalledStatus(
  payload: HostNotificationKnownPayload | null,
): string {
  if (payload?.kind !== "agent_stalled") return "Stalled";
  switch (payload.reason) {
    case "provider_buffering":
      return "Provider is taking longer than expected";
    case "provider_reroute":
      return "Provider is rerouting";
    // The provider-fallback engine's armed-traversal notice. A stalled row
    // rather than a failure row on purpose: the turn died, but the host is
    // already acting on it and the user's only decision is whether to let it -
    // which is the opposite of the "a human must intervene" the failure row
    // means. `reason` is open text on this payload, so this arm is additive and
    // an older host simply renders the generic status below.
    case "fallback_pending":
      return "Trying a fallback provider";
    default:
      return "Stalled";
  }
}

function workspaceOperationFailedStatus(
  payload: HostNotificationKnownPayload | null,
): string {
  if (payload?.kind !== "workspace_operation_failed") {
    return "Workspace operation failed";
  }
  if (payload.operation === "provision") return "Worktree creation failed";
  if (payload.operation === "setup") return "Workspace setup failed";
  return "Workspace operation failed";
}

/**
 * How a chat-scoped row's body names its chat: from the row's sender when it
 * has one, otherwise the chat's name, or "Agent" when that is missing or only
 * repeats the row's title.
 */
function chatContext(
  sender: HostNotificationChatSender | null,
  chatName: string | null,
  title: string,
): string {
  if (sender !== null) {
    return hostNotificationSenderContext(sender, chatName, title);
  }
  if (chatName !== null && chatName !== title) return chatName;
  return "Agent";
}

/**
 * How a row's body names the chat it is from, given who sent it:
 *
 * - a bot: its name, or "Bot";
 * - a thread: its name, or "Thread", then " · " and its bot's name when known;
 * - a worker: its name, or "Worker".
 *
 * `chatName` is the chat's own name as the row reads it; `title` is the row's
 * title (its task), or `null` to keep a name that repeats it. A name that is
 * missing, a host's placeholder for an untitled chat, or the same as `title`
 * counts as no name.
 */
export function hostNotificationSenderContext(
  sender: HostNotificationChatSender,
  chatName: string | null,
  title: string | null,
): string {
  const own = chatNameOf(chatName, title);
  switch (sender.chatKind) {
    case "bot":
      return own ?? chatNameOf(sender.bot?.title ?? null, title) ?? "Bot";
    case "agent":
      return own ?? "Worker";
    case "thread": {
      const botName = chatNameOf(sender.bot?.title ?? null, null);
      const thread = own ?? "Thread";
      return botName === null ? thread : `${thread} · ${botName}`;
    }
  }
}

/** The placeholders hosts write for a chat with no name. */
const UNTITLED_CHAT_NAMES: ReadonlySet<string> = new Set([
  "New agent",
  "Untitled agent",
  "Untitled chat",
]);

function chatNameOf(name: string | null, title: string | null): string | null {
  const trimmed = name?.trim() ?? "";
  if (trimmed.length === 0 || UNTITLED_CHAT_NAMES.has(trimmed)) return null;
  return trimmed === title ? null : trimmed;
}

function nonEmptyTitle(value: string | null): string | null {
  return value !== null && value.length > 0 ? value : null;
}
