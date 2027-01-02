import {
  queryOptions,
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { z } from "zod";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLiveFlag } from "../environment/configuration-source";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import type {
  OperationOutcome,
  StatusRequest,
} from "@traycer/protocol/environment/environment-operations";
import { operationOutcomeSchema } from "@traycer/protocol/environment/operation-codecs";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
  EnvironmentCloudError,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  negotiated,
  scopedAuthn,
  countsKey,
  peopleKey,
  scopedIdentity,
  type DirectoryIdentity,
  type PeopleReadMethod,
  type PeopleCommand,
} from "@/hooks/environment/scoped-authn";
import {
  useEnvironmentCloud,
  openCloud,
} from "@/hooks/environment/use-environment-cloud";
import { useHostBinding } from "@/lib/host";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

type TeamSeat = DirectoryPage["owners"][number];
export type HomeEntry = DirectoryPage["authorized"][number];
export interface PeopleScope {
  identity: DirectoryIdentity;
  team: string;
  teamId: string;
  owner: TeamSeat;
}

export function useScopedPeople() {
  return useAuthStore((state) =>
    Boolean(
      state.contextMetadata?.directory ||
      state.contextMetadata?.directoryIncomplete ||
      state.contextMetadata?.scopedMethods?.has("scoped.environment.accept") ||
      state.contextMetadata?.scopedMethods?.has("scoped.environment.members"),
    ),
  );
}

export function directoryWithoutPeople(identity: DirectoryIdentity) {
  return (
    !identity.actingEnvironmentId &&
    negotiated(identity, "scoped.directory.list") &&
    !identity.scopedMethods?.has("scoped.environment.members") &&
    !identity.scopedMethods?.has("scoped.environment.accept") &&
    !identity.scopedMethods?.has("scoped.environment.invite")
  );
}

export function usePeopleIdentity() {
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  return scopedIdentity(metadata);
}

export function useTeamSeat(
  identity: DirectoryIdentity,
  teamId: string,
): PeopleScope | null {
  const team = useAuthStore(
    (state) => state.shareableTeams.find((row) => row.teamId === teamId)?.slug,
  );
  const owner = identity.directory.owners.find(
    (row) => row.owner.kind === "team" && row.owner.teamId === teamId,
  );
  if (!team || !owner?.seatId) return null;
  return { team, teamId, owner, identity };
}

export function teamPath(teamId: string) {
  return "api/v3/teams/" + encodeURIComponent(teamId) + "/environments";
}

export { negotiated };

export function usePeopleRead<T>(
  identity: DirectoryIdentity,
  method: PeopleReadMethod,
  path: string,
  schema: z.ZodType<T>,
) {
  return usePeopleQuery(identity, method, path, (cloud) =>
    scopedAuthn(cloud, identity, { method, path, schema }),
  );
}

export function usePeopleQuery<T>(
  identity: DirectoryIdentity,
  method: PeopleReadMethod,
  path: string,
  load: (cloud: EnvironmentCloud) => Promise<T>,
) {
  const source = useEnvironmentCloud();
  const enabled = source !== null && negotiated(identity, method);
  // The reviewed seat outlives the directory refresh triggered by its own
  // acceptance. Keep this dialog bound to that seat until it closes.
  const reviewing =
    method === "scoped.environment.accept" && path.endsWith("/pending");
  const version = reviewing
    ? null
    : [
        identity.directory.owners,
        identity.directory.authorized.map((entry) => [
          entry.environmentId,
          entry.generation,
          entry.rosterRevision,
          entry.accessRevision,
        ]),
      ];
  const queryFn = () => {
    if (!enabled) throw new Error(SETTINGS_REFUSED_MESSAGE);
    return load(openCloud(source));
  };
  return useQuery(
    queryOptions({
      queryKey: [
        ...peopleKey(identity.userId),
        currentViewerGeneration(),
        identity.actingEnvironmentId,
        version,
        enabled,
        method,
        path,
      ],
      enabled,
      meta: signInReadMeta(identity.userId, null),
      staleTime: reviewing ? "static" : 0,
      queryFn,
      retry: false,
      gcTime: 0,
    }),
  );
}

export function useRefreshPeople(identity: DirectoryIdentity) {
  const query = useQueryClient();
  const binding = useHostBinding();
  const viewer = currentViewerGeneration();
  return async () => {
    if (
      !binding ||
      viewer !== currentViewerGeneration() ||
      signedInUserId(useAuthStore.getState()) !== identity.userId
    )
      return;
    const { auth } = binding;
    await auth.revalidateCurrentContextAfterInvalidation().catch(() => null);
    if (
      viewer !== currentViewerGeneration() ||
      signedInUserId(useAuthStore.getState()) !== identity.userId
    )
      return;
    const discoveryKey = ["environment-discovery", identity.userId];
    await Promise.all([
      query.invalidateQueries({ queryKey: peopleKey(identity.userId) }),
      query.invalidateQueries({ queryKey: discoveryKey }),
      query.invalidateQueries({
        queryKey: countsKey(identity.userId),
      }),
      query.invalidateQueries({ queryKey: authQueryKeys.registeredHostsAll() }),
      query.invalidateQueries({
        queryKey: authQueryKeys.environmentInvitations(auth, identity.userId),
      }),
      query.invalidateQueries({
        predicate: (q) =>
          hostQueryKeys.matchesMethodOnAnyHost(q.queryKey, "environment.list"),
      }),
    ]);
  };
}

type Command = { path: string } & PeopleCommand;
export class PendingOperation extends Error {}
export class StalePreview extends Error {}

function unresolved(outcome: OperationOutcome): boolean {
  return (
    outcome.kind === "pending" ||
    outcome.kind === "pendingRecovery" ||
    outcome.kind === "unknown"
  );
}

async function statusOf(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  request: StatusRequest,
) {
  const { operationId, fingerprint, actor } = request;
  const payload: StatusRequest = { operationId, fingerprint, actor };
  const outcome = await scopedAuthn(cloud, identity, {
    method: "scoped.operation.status",
    path: "api/v3/environments/operations/status",
    payload,
    schema: operationOutcomeSchema,
  }).catch(() => null);
  if (!outcome || outcome.operationId !== operationId || unresolved(outcome))
    throw new PendingOperation();
  return outcome;
}

/** An ambiguous result is a status read, never a second seat or a second write. */
export function usePeopleWrite(identity: DirectoryIdentity) {
  const source = useEnvironmentCloud();
  const refresh = useRefreshPeople(identity);
  const current = useLiveFlag(!identity.actingEnvironmentId);
  const slot = useWriteSlot<"people">();
  const mutation = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async ({
      command,
      statusOnly,
    }: {
      command: Command;
      statusOnly: boolean;
    }) => {
      if (!current()) throw new Error(SETTINGS_REFUSED_MESSAGE);
      const cloud = openCloud(source);
      const operation =
        "change" in command.payload ? command.payload.change : command.payload;
      let outcome = statusOnly
        ? null
        : await scopedAuthn(cloud, identity, {
            ...command,
            schema: operationOutcomeSchema,
          }).catch((error: unknown) => {
            if (
              error instanceof EnvironmentCloudError &&
              error.kind !== "no_response" &&
              error.kind !== "unavailable"
            )
              throw error;
            return null;
          });
      if (
        !outcome ||
        outcome.operationId !== operation.operationId ||
        unresolved(outcome)
      )
        outcome = await statusOf(cloud, identity, operation);
      if (
        outcome.kind === "stalePreview" &&
        (command.method === "scoped.environment.members" ||
          command.method === "scoped.environment.invite")
      )
        throw new StalePreview(SETTINGS_REFUSED_MESSAGE);
      if (outcome.kind !== "applied") throw new Error(SETTINGS_REFUSED_MESSAGE);
      return outcome;
    },
    onSettled: (_result, error) => {
      if (!(error instanceof PendingOperation || error instanceof StalePreview))
        return refresh().catch(() => undefined);
      return undefined;
    },
  });
  const pending =
    mutation.isError && mutation.error instanceof PendingOperation
      ? mutation.variables.command
      : null;
  function submit(command: Command, statusOnly: boolean) {
    const release = slot.take("people");
    if (!release) return Promise.reject(new Error(SETTINGS_REFUSED_MESSAGE));
    return mutation.mutateAsync({ command, statusOnly }).finally(release);
  }
  return {
    busy: slot.holder !== null,
    error: mutation.isError,
    stale: mutation.error instanceof StalePreview,
    reset: mutation.reset,
    retry: pending ? () => submit(pending, true) : null,
    run: (command: Command) =>
      pending
        ? Promise.reject(new Error(SETTINGS_REFUSED_MESSAGE))
        : submit(command, false),
  };
}
