import { use, useMemo } from "react";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { SharedTaskCollaboratorsContext } from "@/hooks/epic/task-shared-reads-context";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { resolvePersonIdentity } from "@/lib/identity/person-identity";
import { displayPersonName } from "@/lib/identity/person-name";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * A collaborator's display name, or `null` when the task's collaborator list
 * does not name them. Without a name the list falls back to their email
 * address, which is not shown to others, and last to the bare user id, which
 * names nobody a reader knows, so both read `null`.
 */
export function collaboratorDisplayName(
  rows: ReadonlyArray<EpicCollaboratorView>,
  userId: string | null,
): string | null {
  if (userId === null) return null;
  const row = rows.find((collaborator) => collaborator.userId === userId);
  if (row === undefined) return null;
  const name = displayPersonName(row.displayName);
  return name === userId ? null : name;
}

/**
 * What to call a person of this task, or `null` where nothing names them but
 * an email address or their id. On a team's computer the task's collaborators
 * name the team and none of its members, so the signed-in person and the
 * members a surface above offers are asked too ({@link resolvePersonIdentity}).
 *
 * The collaborators are the Epic session's host's, behind the cloud verdict
 * exactly as the Agents tree asks for them, so every surface shares that one
 * cache entry. Under a surface that holds them, they are read from it.
 */
export function useCollaboratorDisplayName(
  epicId: string,
  userId: string | null,
): string | null {
  const shared = use(SharedTaskCollaboratorsContext);
  const held = shared !== null && shared.epicId === epicId ? shared : null;
  const sessionHostClient = useEpicSessionHostClient();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  // With held collaborators this observer gets no client, so it never asks.
  const own = useEpicCollaboratorsQuery(epicId, {
    client: held === null ? sessionHostClient : null,
    enabled: held === null && cloudAuthorized && epicId.length > 0,
    poll: undefined,
    staleTime: undefined,
  });
  const data = held === null ? own.data : held.collaborators;
  const viewer = useAuthStore((state) => state.profile);
  const resolveMember = use(PersonMembersContext);
  return useMemo(() => {
    if (userId === null || epicId.length === 0) return null;
    const collaborators = data?.flatRows ?? [];
    return displayPersonName(
      resolvePersonIdentity({ viewer, collaborators, resolveMember }, userId)
        ?.displayName,
    );
  }, [data, epicId, resolveMember, userId, viewer]);
}
