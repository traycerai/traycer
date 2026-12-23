import {
  use,
  useCallback,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { queryOptions, useQueries } from "@tanstack/react-query";
import type { EnvironmentPersonResult } from "@traycer-clients/shared/auth/environment-people";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMemberDirectory } from "@/hooks/environment/use-environment-members-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import type {
  DirectoryMember,
  MemberResolver,
} from "@/lib/identity/member-directory";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { SYSTEM_ACTOR_ID } from "@/lib/identity/person-identity";
import { authQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Read in the team's environment, which `environment.list` names; until it answers,
 * and after a failed read, no member is named. A host no team owns passes the
 * surface's directory through, so a personal computer asks nothing.
 */
export function HostTeamPeopleProvider(props: {
  readonly hostId: string;
  readonly children: ReactNode;
}): ReactNode {
  const resolveMember = useHostTeamMembers(props.hostId);
  return (
    <PersonMembersContext value={resolveMember}>
      {props.children}
    </PersonMembersContext>
  );
}

function useHostTeamMembers(hostId: string): MemberResolver {
  const outer = use(PersonMembersContext);
  const teamId = useHostOwnerTeamId(hostId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const membersSupported =
    useHostMethodSupport(hostId, "environment.members") === true;
  const readsTeam = teamId !== null && cloudAuthorized && membersSupported;
  // A team's environment is not the team: both reads are addressed by the environment.
  const environments = useEnvironmentListQuery(readsTeam);
  // A failed refetch keeps the last data, so neither read is sent with that answer's id.
  const listed = environments.isError
    ? undefined
    : environments.data?.environments;
  const environmentId =
    listed?.find(
      (environment) =>
        environment.ownerKind === "organization" &&
        environment.ownerId === teamId,
    )?.environmentId ?? null;
  const directory = useEnvironmentMemberDirectory(
    environmentId,
    readsTeam && environmentId !== null,
  );
  const former = useFormerMembers(
    environmentId,
    cloudAuthorized && directory.members !== null,
  );
  const team = directory.resolve;
  const composed = useCallback(
    (userId: string) => team(userId) ?? outer(userId) ?? former(userId),
    [team, outer, former],
  );
  if (!readsTeam) return outer;
  // The surface's own directory is not the team's people.
  if (listed === undefined) return nobodyKnown;
  // The list answered without the team: its directory is not the viewer's
  // to read, so the surface's own directory stands, as on a personal host.
  if (environmentId === null) return outer;
  return composed;
}

function nobodyKnown(): null {
  return null;
}

/**
 * A resolver is a plain function a render calls, so it records the miss and the
 * provider asks authn on the next render, never inside the one that missed.
 */
class MissedPeople {
  private readonly ids = new Set<string>();
  private published: ReadonlyArray<string> = [];
  private readonly listeners = new Set<() => void>();
  private scheduled = false;

  miss(userId: string): void {
    if (this.ids.has(userId)) return;
    this.ids.add(userId);
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.published = [...this.ids];
      for (const listener of this.listeners) listener();
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly read = (): ReadonlyArray<string> => this.published;
}

/** Asked once per id per session; a 404 `person_not_found` or a failed read names nobody. */
function useFormerMembers(
  environmentId: string | null,
  readable: boolean,
): MemberResolver {
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const [missed] = useState(() => new MissedPeople());
  const asked = useSyncExternalStore(
    missed.subscribe,
    missed.read,
    missed.read,
  );
  const named = useQueries({
    queries: asked.map((userId) =>
      queryOptions({
        queryKey: authQueryKeys.environmentPerson(
          auth,
          viewerId,
          environmentId,
          userId,
        ),
        enabled: readable && auth !== null && environmentId !== null,
        meta: signInReadMeta(viewerId, null),
        retry: false,
        staleTime: Infinity,
        gcTime: Infinity,
        queryFn: ({ signal }): Promise<EnvironmentPersonResult> => {
          if (auth === null || environmentId === null) {
            throw new Error("No sign-in to read this person with.");
          }
          return auth.readEnvironmentPerson(environmentId, userId, signal);
        },
      }),
    ),
    combine: namedPeople,
  });
  return useCallback(
    (userId: string) => {
      if (!readable || userId === SYSTEM_ACTOR_ID || userId === viewerId) {
        return null;
      }
      const person = named.get(userId);
      if (person !== undefined) return person;
      missed.miss(userId);
      return null;
    },
    [readable, viewerId, named, missed],
  );
}

/** Module-level so the observer keeps one result while the answers do not change. */
function namedPeople(
  answers: ReadonlyArray<{
    readonly data: EnvironmentPersonResult | undefined;
  }>,
): ReadonlyMap<string, DirectoryMember> {
  const byUserId = new Map<string, DirectoryMember>();
  for (const answer of answers) {
    if (answer.data?.kind !== "found") continue;
    const person = answer.data.person;
    byUserId.set(person.userId, {
      displayName: person.name ?? person.handle,
      avatarUrl: person.avatarUrl,
    });
  }
  return byUserId;
}
