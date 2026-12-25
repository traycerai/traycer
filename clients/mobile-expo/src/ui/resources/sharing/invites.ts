import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import {
  buildExistingInviteIndex,
  collaboratorMatchesInvite,
  inviteKey,
  type QueuedInvite,
} from "@/lib/epic-invites";
import type { AccessChange } from "./access";

interface Group {
  readonly userId: string;
  readonly invite: QueuedInvite;
  /** Every queued invite that names this person: an email and a handle can. */
  readonly named: readonly QueuedInvite[];
}

/** People who already have access get their role set; the rest are invited. */
export function inviteBatches(
  queue: readonly QueuedInvite[],
  people: EpicCollaboratorsView["directUsers"],
): {
  readonly known: readonly Group[];
  readonly added: readonly QueuedInvite[];
} {
  const userIds = buildExistingInviteIndex(people);
  const known = new Map<
    string,
    { invite: QueuedInvite; named: QueuedInvite[] }
  >();
  const added: QueuedInvite[] = [];
  for (const invite of queue) {
    const userId = userIds.get(inviteKey(invite));
    if (userId === undefined) {
      added.push(invite);
      continue;
    }
    const group = known.get(userId);
    if (group === undefined) known.set(userId, { invite, named: [invite] });
    else group.named.push(invite);
  }
  return {
    known: Array.from(known, ([userId, group]) => ({ userId, ...group })),
    added,
  };
}

export interface InviteOutcome {
  /** By `inviteKey`. These leave the queue. */
  readonly sent: ReadonlySet<string>;
  readonly invited: readonly QueuedInvite[];
  readonly updated: readonly QueuedInvite[];
  readonly failed: readonly QueuedInvite[];
}

/**
 * Sends the queue in at most two calls. One that fails is told to `onFailure`,
 * which answers whether its outcome is unknown: those invites stay queued and
 * are not called failed.
 */
export async function sendInvites({
  queue,
  people,
  change,
  onFailure,
}: {
  readonly queue: readonly QueuedInvite[];
  readonly people: EpicCollaboratorsView["directUsers"];
  readonly change: (next: AccessChange) => Promise<EpicCollaboratorsView>;
  readonly onFailure: (
    error: unknown,
    method: AccessChange["method"],
  ) => boolean;
}): Promise<InviteOutcome> {
  const { known, added } = inviteBatches(queue, people);
  const sent = new Set<string>();
  const unconfirmed = new Set<string>();
  const invited: QueuedInvite[] = [];
  const updated: QueuedInvite[] = [];

  if (known.length > 0) {
    try {
      const { directUsers } = await change({
        method: "epic.batchUpdateRoles",
        input: {
          intent: "invite",
          changes: known.map(({ userId, invite }) => ({
            userId,
            newRole: invite.role,
          })),
        },
      });
      for (const { userId, invite, named } of known) {
        if (
          !directUsers.some(
            (row) => row.userId === userId && row.role === invite.role,
          )
        )
          continue;
        for (const each of named) sent.add(inviteKey(each));
        updated.push(invite);
      }
    } catch (error) {
      if (onFailure(error, "epic.batchUpdateRoles"))
        for (const { named } of known)
          for (const each of named) unconfirmed.add(inviteKey(each));
    }
  }

  if (added.length > 0) {
    try {
      const { directUsers } = await change({
        method: "epic.grantAccess",
        input: {
          kind: "users",
          invites: added.map(({ identifier, identifierType, role }) => ({
            identifier,
            identifierType,
            role,
          })),
        },
      });
      for (const invite of added) {
        if (
          !directUsers.some(
            (row) =>
              collaboratorMatchesInvite(row, invite) &&
              row.role === invite.role,
          )
        )
          continue;
        sent.add(inviteKey(invite));
        invited.push(invite);
      }
    } catch (error) {
      if (onFailure(error, "epic.grantAccess"))
        for (const invite of added) unconfirmed.add(inviteKey(invite));
    }
  }

  return {
    sent,
    invited,
    updated,
    failed: queue.filter((invite) => {
      const key = inviteKey(invite);
      return !sent.has(key) && !unconfirmed.has(key);
    }),
  };
}
