import { createContext, useContext, useCallback, useId, useMemo } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import {
  removedProfilesForProvider,
  resolveProfilePin,
  type ProfilePinResolution,
} from "@/components/providers/provider-profile-model";
import {
  cloudProviderRecordsQuery,
  useCloudProviderKeyScope,
} from "@/hooks/providers/use-cloud-provider-api-key-query";
import { useRereadConfigurationOnFocus } from "@/hooks/environment/use-reread-configuration-on-focus";
import { useQueryAnswers, type QueryAnswers } from "@/hooks/use-query-answers";
import { useWindowAttended } from "@/hooks/ui/use-window-attended";
import { useAuthService } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { useConfigurationSource } from "./configuration-source";

export interface TeamProviderRecordsRead {
  readonly providers: EnvironmentProfileRecords["providers"];
  readonly removedProfiles: EnvironmentProfileRecords["removedProfiles"];
}

/** The rows, with the answers their cache entry has had as of these rows. */
export interface TeamProviderRecords
  extends TeamProviderRecordsRead, QueryAnswers {
  readonly readPending: boolean;
  readonly readFetching: boolean;
  readonly readFailed: boolean;
  readonly reread: () => Promise<EnvironmentProfileRecords["providers"] | null>;
  /** The entry's newest successful answer as the cache holds it now, read after an await. */
  readonly current: () => TeamProviderRecordsRead | null;
  /**
   * Reads the entry again. Resolves, once that read settles, to the counts it
   * was asked at: rows whose `answers` exceed them come from a request made
   * after the call.
   */
  readonly ask: () => Promise<QueryAnswers>;
}

/** An id names its row, the row it was folded into, its removal, or nothing the read knows. */
export function resolveTeamProfile(
  read: TeamProviderRecordsRead | null,
  providerId: string,
  profileId: string,
): ProfilePinResolution {
  return resolveProfilePin(
    read?.providers.find((provider) => provider.providerId === providerId)
      ?.profiles ?? [],
    removedProfilesForProvider(read ?? undefined, providerId),
    profileId,
  );
}

export const TeamProviderRecordsContext =
  createContext<TeamProviderRecords | null>(null);

export function useTeamProviderRecords(): TeamProviderRecords | null {
  return useContext(TeamProviderRecordsContext);
}

/** One press reads the existing query and keeps that answer for this dialog. */
export function useTeamProviderSignInRead(
  environmentId: string,
  enabled: boolean,
) {
  const records = useTeamProviderRecords();
  const queries = useQueryClient();
  const scope = useCloudProviderKeyScope();
  const queryKey = cloudProviderKeyKeys.records(
    scope.viewerId,
    scope.identityGeneration,
    environmentId,
  );
  const opening = useId();
  return useQuery(
    // The records context changes with every answer. Its key and the dialog
    // opening identify the one answer this form needs.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: cloudProviderKeyKeys.signInRead(queryKey, opening),
      enabled,
      staleTime: "static",
      gcTime: 0,
      retry: false,
      queryFn: async (): Promise<EnvironmentProfileRecords | null> => {
        if (records === null) return null;
        try {
          if ((await records.reread()) === null) return null;
          return (
            queries.getQueryData<EnvironmentProfileRecords>(queryKey) ?? null
          );
        } catch {
          return null;
        }
      },
    }),
  );
}

/** Every team row comes from the app's session, including on a team's own computer. */
export function useTeamProviderRecordsRead(): TeamProviderRecords | null {
  const source = useConfigurationSource();
  const environmentId =
    source.kind === "pool" && source.configuration === "team"
      ? source.environmentId
      : null;
  const auth = useAuthService();
  const scope = useCloudProviderKeyScope();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const attended = useWindowAttended();
  useRereadConfigurationOnFocus(environmentId);
  const shared = cloudProviderRecordsQuery(auth, scope, authorized);
  const list = useQuery({
    ...shared,
    meta: signInReadMeta(scope.viewerId, null),
    enabled: environmentId !== null && shared.enabled === true,
    refetchInterval: attended ? 5_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });
  const queries = useQueryClient();
  const queryKey = useMemo(
    () =>
      cloudProviderKeyKeys.records(
        scope.viewerId,
        scope.identityGeneration,
        scope.environmentId,
      ),
    [scope.viewerId, scope.identityGeneration, scope.environmentId],
  );
  const current = useCallback((): TeamProviderRecordsRead | null => {
    const data = queries.getQueryData<EnvironmentProfileRecords>(queryKey);
    return data === undefined
      ? null
      : { providers: data.providers, removedProfiles: data.removedProfiles };
  }, [queries, queryKey]);
  const refetch = list.refetch;
  const reread = useCallback(async () => {
    const answer = await refetch();
    return answer.isError ? null : (answer.data?.providers ?? null);
  }, [refetch]);
  const {
    entryHash,
    answers,
    failures,
    ask: askEntry,
  } = useQueryAnswers(queryKey);
  const ask = useCallback(
    () => askEntry(() => refetch({ cancelRefetch: true })),
    [askEntry, refetch],
  );
  if (environmentId === null || list.data?.profileSyncEnabled === false)
    return null;
  return {
    providers: list.data?.providers ?? [],
    removedProfiles: list.data?.removedProfiles ?? [],
    entryHash,
    answers,
    failures,
    readPending: list.isPending,
    readFetching: list.isFetching,
    readFailed: list.isError,
    reread,
    current,
    ask,
  };
}
