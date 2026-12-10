import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  notifyManager,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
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
import { useAuthService } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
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

/** The entry's answer counts when a read was asked of it. */
export interface TeamProviderRecordsQuestion {
  readonly entryHash: string;
  readonly answers: number;
  readonly failures: number;
}

export interface TeamProviderRecords extends TeamProviderRecordsRead {
  /** The cache entry these rows came from; an answer is evidence about that entry only. */
  readonly entryHash: string;
  /** Successful and failed answers the entry has had, as of these rows. */
  readonly answers: number;
  readonly failures: number;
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
  readonly ask: () => Promise<TeamProviderRecordsQuestion>;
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
  const read = useMutation({
    mutationKey: queryKey,
    retry: false,
    mutationFn: async (): Promise<EnvironmentProfileRecords | null> => {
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
  });
  const requested = useRef(false);
  const reread = read.mutate;
  useEffect(() => {
    if (!enabled || requested.current) return;
    requested.current = true;
    reread();
  }, [enabled, reread]);
  return read;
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
  const attended = useSyncExternalStore(
    subscribeAttention,
    windowAttended,
    windowAttended,
  );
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
  // Hashed by the client so it is spelled the way the cache files the entry.
  const entryHash = queries.defaultQueryOptions({ queryKey }).queryHash;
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
  const ask = useCallback(async (): Promise<TeamProviderRecordsQuestion> => {
    // Cancelled and asked in one step: a read in flight may carry a list from
    // before the question, and Query.fetch joins it instead of replacing it
    // when the entry has no data. The counts are sampled between the two, with
    // nothing in flight, so only a request made after this call raises them. A
    // count cannot tie, or run backward with the clock, the way a Date.now()
    // stamp can.
    void queries.cancelQueries({ queryKey, exact: true });
    const asked = queries.getQueryCache().get(entryHash)?.state;
    const question = {
      entryHash,
      answers: asked?.dataUpdateCount ?? 0,
      failures: asked?.errorUpdateCount ?? 0,
    };
    await refetch({ cancelRefetch: true });
    return question;
  }, [queries, queryKey, entryHash, refetch]);
  // The counts are read in the render that reads the rows, so the two are the
  // same answer. A rows-only read would not re-render on an answer whose list
  // is unchanged, which structural sharing hands back as the same data.
  const subscribeEntry = useCallback(
    (onChange: () => void) => {
      const notify = notifyManager.batchCalls(onChange);
      return queries.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === entryHash) notify();
      });
    },
    [queries, entryHash],
  );
  const readEntry = useCallback(
    () => queries.getQueryCache().get(entryHash)?.state,
    [queries, entryHash],
  );
  const entry = useSyncExternalStore(subscribeEntry, readEntry, readEntry);
  if (environmentId === null || list.data?.profileSyncEnabled === false)
    return null;
  return {
    providers: list.data?.providers ?? [],
    removedProfiles: list.data?.removedProfiles ?? [],
    entryHash,
    answers: entry?.dataUpdateCount ?? 0,
    failures: entry?.errorUpdateCount ?? 0,
    readPending: list.isPending,
    readFetching: list.isFetching,
    readFailed: list.isError,
    reread,
    current,
    ask,
  };
}

function windowAttended(): boolean {
  return isDocumentVisible() && document.hasFocus();
}

function subscribeAttention(listener: () => void): () => void {
  const unsubscribe = subscribeDocumentVisibility(listener);
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  return () => {
    unsubscribe();
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
  };
}
