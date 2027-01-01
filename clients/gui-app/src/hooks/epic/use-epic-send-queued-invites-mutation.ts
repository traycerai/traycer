import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  useEpicBatchUpdateRoles,
  useEpicGrantAccess,
} from "@/hooks/epic/use-epic-collaborator-mutations";
import { projectCollaborators } from "@/hooks/epics/use-epic-collaborators-query";
import {
  captureEpicCollaboratorsCacheOwner,
  epicCollaboratorsQueryKey,
  type EpicCollaboratorsCacheOwner,
} from "@/hooks/epics/epic-collaborators-query-key";
import {
  collaboratorMatchesInvite,
  inviteKey,
  type QueuedInvite,
} from "@/lib/epic-invites";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { appLogger } from "@/lib/logger";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { epicMutationKeys } from "@/lib/query-keys";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * The LIVE cloud verdict, re-read before each batch this mutation dispatches.
 *
 * The Sharing panel preflights once, before `sendInvites`, but one call here
 * can issue two cloud mutations in sequence - a role update for existing
 * users, then a grant for new ones. A session demoted to `unverified` while
 * the first is in flight has had its authorization withdrawn, and the second
 * request would still go out on the retained local-host context, which does
 * not carry the renderer's verdict. So each batch asks again, and a batch
 * refused here simply leaves its invites in `failedInvites`.
 */
function cloudAuthorizedNow(): boolean {
  return authorizesCloudCapability(useAuthStore.getState().status);
}

/**
 * Keeps a batch's invites queued without calling them failed: its outcome is
 * unknown, or it was not sent because its press's sign-in ended and its
 * notice no longer shows, so no one else is told of it.
 */
function keepUnconfirmedInvites(
  keys: Set<string>,
  invites: ReadonlyArray<QueuedInvite>,
  error: unknown,
  onPool: boolean,
): void {
  if (
    (error instanceof SettingsSaveSignInEndedError && !error.notice.shows()) ||
    (onPool &&
      error instanceof HostRpcError &&
      hostWriteFailureOutcome(error, POOL_HOST_ID) === "unknown")
  ) {
    for (const invite of invites) keys.add(inviteKey(invite));
  }
}

export interface SendQueuedInvitesArgs {
  readonly epicId: string;
  readonly queuedInvites: ReadonlyArray<QueuedInvite>;
  readonly existingByInviteKey: ReadonlyMap<string, string>;
}

export interface SendQueuedInvitesResult {
  readonly succeededInviteKeys: ReadonlySet<string>;
  readonly succeededNewInvites: ReadonlyArray<QueuedInvite>;
  readonly succeededReInvites: ReadonlyArray<QueuedInvite>;
  /** New entries the grant reported as matching no account. Nothing was sent. */
  readonly missedInvites: ReadonlyArray<QueuedInvite>;
  /**
   * New entries an older computer or cloud left out of the list it answered
   * with, without saying why.
   */
  readonly unlistedInvites: ReadonlyArray<QueuedInvite>;
  readonly failedInvites: ReadonlyArray<QueuedInvite>;
}

export interface QueuedReInviteGroup {
  readonly userId: string;
  readonly invite: QueuedInvite;
  readonly matchingInvites: ReadonlyArray<QueuedInvite>;
}

export interface QueuedInviteBatches {
  readonly reInvites: ReadonlyArray<QueuedReInviteGroup>;
  readonly newInvites: ReadonlyArray<QueuedInvite>;
}

/**
 * Splits the queue into re-invites (existing user ids) and net-new identifiers,
 * then runs `epic.batchUpdateRoles` and `epic.grantAccess` sequentially so
 * mid-queue failures land in the structured per-invite result. The caller
 * owns the user-facing summary toasts. Both batches go out only on the
 * sign-in the person sent them on.
 */
export function useEpicSendQueuedInvites(): UseMutationResult<
  SendQueuedInvitesResult,
  Error,
  SendQueuedInvitesArgs,
  EpicCollaboratorsCacheOwner
> {
  const batchUpdateRoles = useEpicBatchUpdateRoles();
  const grantAccess = useEpicGrantAccess();
  // The Epic session's client, like the two mutations above it composes: the
  // hostId captured here keys the collaborators cache the Sharing panel reads
  // on that same client. `null` outside a session; the composed mutations
  // then refuse at their own preflight and the ctx hostId is honestly null.
  const client = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const press = useWritePress();

  return usePressCapturedMutation<
    SendQueuedInvitesResult,
    Error,
    SendQueuedInvitesArgs,
    WritePress,
    EpicCollaboratorsCacheOwner
  >(press, {
    mutationKey: epicMutationKeys.sendQueuedInvites(),
    onMutate: () => captureEpicCollaboratorsCacheOwner(client),
    mutationFn: async (
      { epicId, queuedInvites, existingByInviteKey },
      write,
    ) => {
      const inviteBatches = buildQueuedInviteBatches({
        queuedInvites,
        existingByInviteKey,
      });

      const succeededInviteKeys = new Set<string>();
      const unconfirmedInviteKeys = new Set<string>();
      const succeededNewInvites: QueuedInvite[] = [];
      const missedInvites: QueuedInvite[] = [];
      const unlistedInvites: QueuedInvite[] = [];
      const succeededReInvites: QueuedInvite[] = [];

      if (inviteBatches.reInvites.length > 0 && cloudAuthorizedNow()) {
        const onPool = client?.getActiveHostId() === POOL_HOST_ID;
        try {
          const response = await sendOnPress(
            write,
            "epic.batchUpdateRoles",
            null,
            () =>
              batchUpdateRoles.mutateAsync({
                epicId,
                input: {
                  intent: "invite",
                  changes: inviteBatches.reInvites.map((item) => ({
                    userId: item.userId,
                    newRole: item.invite.role,
                  })),
                },
              }),
          );
          const directUsers = projectCollaborators(
            response.collaborators,
          ).directUsers;
          inviteBatches.reInvites.forEach((item) => {
            const succeeded = directUsers.some(
              (row) =>
                row.userId === item.userId && row.role === item.invite.role,
            );
            if (succeeded) {
              item.matchingInvites.forEach((invite) => {
                succeededInviteKeys.add(inviteKey(invite));
              });
              succeededReInvites.push(item.invite);
            }
          });
        } catch (error) {
          keepUnconfirmedInvites(
            unconfirmedInviteKeys,
            inviteBatches.reInvites.flatMap((group) => group.matchingInvites),
            error,
            onPool,
          );
          appLogger.errorSummary(
            "[epic-invites] queued re-invite batch failed",
            {
              epicId,
              inviteCount: inviteBatches.reInvites.length,
            },
            error,
          );
          // The addressed mutation reports an unknown outcome and refetches.
        }
      }

      if (inviteBatches.newInvites.length > 0 && cloudAuthorizedNow()) {
        const onPool = client?.getActiveHostId() === POOL_HOST_ID;
        try {
          const response = await sendOnPress(
            write,
            "epic.grantAccess",
            null,
            () =>
              grantAccess.mutateAsync({
                epicId,
                input: {
                  kind: "users",
                  invites: inviteBatches.newInvites.map((invite) => ({
                    identifier: invite.identifier,
                    identifierType: invite.identifierType,
                    role: invite.role,
                  })),
                },
              }),
          );
          // Positions in the batch just sent: the new entries only, before
          // the cloud makes one grant of a handle and an address that name
          // the same account.
          const missedIndices = response.missedInviteIndices;
          const directUsers = projectCollaborators(
            response.collaborators,
          ).directUsers;
          inviteBatches.newInvites.forEach((invite, index) => {
            if (missedIndices !== undefined) {
              // Every position the grant does not name was granted, even when
              // the list beside it is unavailable or lacks the row.
              if (missedIndices.includes(index)) {
                missedInvites.push(invite);
                return;
              }
            } else if (
              !directUsers.some(
                (row) =>
                  collaboratorMatchesInvite(row, invite) &&
                  row.role === invite.role,
              )
            ) {
              // The list alone cannot tell a missing account from a list
              // that could not be read, which stays a failure.
              if (response.collaboratorsAvailable) unlistedInvites.push(invite);
              return;
            }
            succeededInviteKeys.add(inviteKey(invite));
            succeededNewInvites.push(invite);
          });
        } catch (error) {
          keepUnconfirmedInvites(
            unconfirmedInviteKeys,
            inviteBatches.newInvites,
            error,
            onPool,
          );
          appLogger.errorSummary(
            "[epic-invites] queued new-invite batch failed",
            {
              epicId,
              inviteCount: inviteBatches.newInvites.length,
            },
            error,
          );
          // The addressed mutation reports an unknown outcome and refetches.
        }
      }

      const failedInvites = queuedInvites.filter(
        (invite) =>
          !succeededInviteKeys.has(inviteKey(invite)) &&
          !unconfirmedInviteKeys.has(inviteKey(invite)) &&
          !missedInvites.includes(invite) &&
          !unlistedInvites.includes(invite),
      );

      return {
        succeededInviteKeys,
        succeededNewInvites,
        succeededReInvites,
        missedInvites,
        unlistedInvites,
        failedInvites,
      };
    },
    onSuccess: (result, variables, ctx) => {
      result.succeededNewInvites.forEach((invite) => {
        Analytics.getInstance().track(AnalyticsEvent.ShareInviteSent, {
          target: "person",
          role: invite.role,
        });
      });
      result.succeededReInvites.forEach((invite) => {
        Analytics.getInstance().track(AnalyticsEvent.ShareRoleChanged, {
          target: "person",
          role: invite.role,
        });
      });
      if (ctx.hostId === null) return;
      void queryClient.invalidateQueries({
        queryKey: epicCollaboratorsQueryKey(
          ctx.hostId,
          variables.epicId,
          ctx.viewerUserId,
        ),
      });
    },
  });
}

export function buildQueuedInviteBatches(args: {
  readonly queuedInvites: ReadonlyArray<QueuedInvite>;
  readonly existingByInviteKey: ReadonlyMap<string, string>;
}): QueuedInviteBatches {
  const reInviteByUserId = new Map<
    string,
    { invite: QueuedInvite; matchingInvites: QueuedInvite[] }
  >();
  const reInviteKeySet = new Set<string>();

  args.queuedInvites.forEach((invite) => {
    const key = inviteKey(invite);
    const userId = args.existingByInviteKey.get(key);
    if (userId === undefined) return;
    reInviteKeySet.add(key);
    const existing = reInviteByUserId.get(userId);
    if (existing === undefined) {
      reInviteByUserId.set(userId, { invite, matchingInvites: [invite] });
      return;
    }
    existing.matchingInvites.push(invite);
  });

  return {
    reInvites: Array.from(reInviteByUserId, ([userId, item]) => ({
      userId,
      invite: item.invite,
      matchingInvites: item.matchingInvites,
    })),
    newInvites: args.queuedInvites.filter(
      (invite) => !reInviteKeySet.has(inviteKey(invite)),
    ),
  };
}
