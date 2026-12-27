import { createContext, use, useCallback, useMemo } from "react";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  canReadCachedCollaborators,
  epicCollaboratorsQueryScope,
} from "@/hooks/epics/epic-collaborators-query-key";
import {
  projectCollaborators,
  type EpicCollaboratorsView,
  type EpicCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import {
  UNRESOLVED_MEMBERS,
  type MemberResolver,
} from "@/lib/identity/member-directory";
import {
  resolvePersonIdentity,
  SYSTEM_ACTOR_ID,
  type PersonIdentity,
} from "@/lib/identity/person-identity";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const NO_COLLABORATORS: ReadonlyArray<EpicCollaboratorView> = [];

/** The environment's members, where a surface above has them to offer. */
export const PersonMembersContext =
  createContext<MemberResolver>(UNRESOLVED_MEMBERS);

/**
 * Who a user id is, from what is already loaded; this asks for nothing itself.
 * See {@link resolvePersonIdentity} for the order.
 */
export function usePersonIdentity(userId: string): PersonIdentity | null {
  return usePersonIdentityResolver()(userId);
}

/** {@link usePersonIdentity} for a surface that names several people. */
export function usePersonIdentityResolver(): (
  userId: string,
) => PersonIdentity | null {
  const viewer = useAuthStore((state) => state.profile);
  const loaded = useLoadedTaskCollaborators()?.flatRows;
  const collaborators = loaded?.length ? loaded : NO_COLLABORATORS;
  const resolveMember = use(PersonMembersContext);
  return useCallback(
    (userId) =>
      resolvePersonIdentity({ viewer, collaborators, resolveMember }, userId),
    [viewer, collaborators, resolveMember],
  );
}

/**
 * Whether a person is known to have no access to the surrounding task, as a
 * reader of a shared artifact may not. False while that is not known: before
 * the list is loaded, and while it lacks the members of a team. Being in the
 * environment's directory is not access to the task.
 */
export function useIsOutsideTask(userId: string): boolean {
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const access = useLoadedTaskCollaborators();
  if (access === null || userId === "" || userId === SYSTEM_ACTOR_ID)
    return false;
  const teams =
    access.ownerTeam === null
      ? access.teams
      : [...access.teams, access.ownerTeam];
  const complete = teams.every(
    (team) => team.teamMembersAvailable ?? team.members.length > 0,
  );
  return (
    complete &&
    userId !== viewerUserId &&
    !access.flatRows.some((row) => row.userId === userId)
  );
}

/**
 * The surrounding task's `epic.listCollaborators` as its other readers left it
 * in the cache: the session host's entry, observed with fetching off. Withheld
 * without a cloud verdict, as `useEpicCollaboratorsQuery` withholds it,
 * whatever the cache still holds.
 */
function useLoadedTaskCollaborators(): EpicCollaboratorsView | null {
  const session = use(EpicSessionContext);
  const client = useEpicSessionHostClient();
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const { data, error } = useHostQuery({
    ...epicCollaboratorsQueryScope(session?.epicId ?? "", viewerUserId),
    client: session === null ? null : client,
    options: { enabled: false, poll: false },
  });
  return useMemo(
    () =>
      !cloudAuthorized ||
      data === undefined ||
      !data.collaboratorsAvailable ||
      !canReadCachedCollaborators(error)
        ? null
        : projectCollaborators(data.collaborators),
    [cloudAuthorized, data, error],
  );
}
