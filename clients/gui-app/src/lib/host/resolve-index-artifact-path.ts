import {
  QueryObserver,
  queryOptions,
  type QueryClient,
  type QueryObserverOptions,
} from "@tanstack/react-query";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  epicIndexResolvePathsRequestSchema,
  type EpicIndexResolvedPath,
  type EpicIndexResolvePathsRequest,
  type EpicIndexResolvePathsResponse,
} from "@traycer/protocol/host/epic/index-questions";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  epicIndexConfirmationOf,
  subscribeToEpicIndexConfirmationLoss,
} from "@/hooks/epic/use-epic-index-question";
import { hostQueryEntryKey } from "@/hooks/host/use-host-query";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { artifactIndexQuestionPolicy } from "@/stores/epics/artifact-index/artifact-index-question-policy";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

const METHOD = "epic.index.resolvePaths";

export interface IndexArtifactPathSource {
  readonly session: ArtifactIndexSession;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
}

export type IndexArtifactPathRead =
  | {
      readonly kind: "answer";
      readonly path: EpicIndexResolvedPath;
      readonly hostId: string;
      readonly authorityKey: string;
      readonly isCurrent: () => boolean;
    }
  | { readonly kind: "unavailable" | "superseded" };

function cacheTime(answer: EpicIndexResolvePathsResponse | undefined): number {
  if (answer?.kind !== "answer") return 0;
  // A new click can find an artifact that appeared without reconfirming.
  const result = answer.paths[0]?.resolved.result;
  return result === "notFound" || result === "unconfirmed" ? 0 : 5_000;
}

/** Resolve a path on demand for a link or a sandbox file request. */
export async function resolveIndexArtifactPath(
  queryClient: QueryClient,
  source: IndexArtifactPathSource,
  path: string,
  demandSignal: AbortSignal | null,
): Promise<IndexArtifactPathRead> {
  if (demandSignal?.aborted === true) return { kind: "superseded" };
  const { session, client, hostId } = source;
  const confirmation = epicIndexConfirmationOf(session);
  const ready = readHostReadiness(client);
  if (
    client === null ||
    hostId === null ||
    confirmation === null ||
    !ready.canExecute ||
    ready.hostId !== hostId
  ) {
    return { kind: "unavailable" };
  }
  const epicId = session.epicId;
  const request = epicIndexResolvePathsRequestSchema.safeParse({
    epicId,
    paths: [path],
  });
  if (!request.success) return { kind: "unavailable" };
  const isCurrent = (): boolean => {
    const current = readHostReadiness(client);
    return (
      current.canExecute &&
      current.hostId === hostId &&
      current.requestContextUserId === ready.requestContextUserId &&
      getEpicSessionController().readArtifactIndexSession(epicId) === session &&
      epicIndexConfirmationOf(session) === confirmation
    );
  };
  if (!isCurrent()) return { kind: "superseded" };
  try {
    const answer = await readPathAnswer({
      queryClient,
      client,
      hostId,
      session,
      confirmation,
      params: request.data,
      isCurrent,
      demandSignal,
    });
    if (readWasSuperseded(demandSignal, isCurrent))
      return { kind: "superseded" };
    const resolved = exactPathAnswer(answer, path);
    return resolved !== null
      ? {
          kind: "answer",
          path: resolved,
          hostId,
          authorityKey: JSON.stringify([
            hostId,
            ready.requestContextUserId,
            confirmation,
          ]),
          isCurrent,
        }
      : { kind: "unavailable" };
  } catch {
    return {
      kind: readWasSuperseded(demandSignal, isCurrent)
        ? "superseded"
        : "unavailable",
    };
  }
}

function exactPathAnswer(
  answer: EpicIndexResolvePathsResponse | null,
  path: string,
): EpicIndexResolvedPath | null {
  if (answer?.kind !== "answer" || answer.paths.length !== 1) return null;
  const only = answer.paths[0];
  return only.path === path ? only.resolved : null;
}

function readWasSuperseded(
  signal: AbortSignal | null,
  isCurrent: () => boolean,
): boolean {
  return signal?.aborted === true || !isCurrent();
}

async function readPathAnswer({
  queryClient,
  client,
  hostId,
  session,
  confirmation,
  params,
  isCurrent,
  demandSignal,
}: {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly session: ArtifactIndexSession;
  readonly confirmation: string;
  readonly params: EpicIndexResolvePathsRequest;
  readonly isCurrent: () => boolean;
  readonly demandSignal: AbortSignal | null;
}): Promise<EpicIndexResolvePathsResponse | null> {
  const policy = artifactIndexQuestionPolicy(session);
  const queryKey = hostQueryEntryKey<HostRpcRegistry, typeof METHOD>({
    hostId,
    effectiveHostId: null,
    method: METHOD,
    params,
    serving: readAppServingDecision(),
    cacheKeyIdentity: policy.cacheIdentity(confirmation),
  });
  const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
  const cache = queryClient.getQueryCache();
  const cached = cache.get<EpicIndexResolvePathsResponse>(queryHash);
  if (cached !== undefined) {
    const data = cached.state.data;
    if (data !== undefined && !cached.isStaleByTime(cacheTime(data)))
      return data;
    if (cached.state.fetchStatus === "idle" && !policy.mayAsk(cached))
      return null;
  }
  const requestOptions = queryOptions<EpicIndexResolvePathsResponse>({
    queryKey,
    staleTime: (query) => cacheTime(query.state.data),
    retry: false,
    queryFn: ({ signal, queryKey: requestKey }) => {
      const { queryHash: requestHash } = queryClient.defaultQueryOptions({
        queryKey: requestKey,
      });
      const entry = cache.get(requestHash);
      if (!isCurrent() || !entry?.isActive() || !policy.mayAsk(entry)) {
        throw new HostRequestControlFlowError("request-superseded");
      }
      const dispatch = AbortSignal.any([signal]);
      return client.requestWithOptions(METHOD, params, {
        signal,
        dispatchSignal: guardHostDispatch(
          dispatch,
          () =>
            isCurrent() &&
            entry.isActive() &&
            policy.claimPathDispatch(entry, dispatch),
        ),
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
      });
    },
  });
  return readWithPathDemand(
    queryClient,
    {
      ...(cached !== undefined &&
      typeof cached.options.queryFn === "function" &&
      (cached.getObserversCount() > 0 || cached.state.fetchStatus !== "idle")
        ? cached.options
        : requestOptions),
      queryKey,
    },
    demandSignal,
    { session, confirmation },
  );
}

async function readWithPathDemand(
  queryClient: QueryClient,
  options: QueryObserverOptions<EpicIndexResolvePathsResponse>,
  demandSignal: AbortSignal | null,
  authority: {
    readonly session: ArtifactIndexSession;
    readonly confirmation: string;
  },
): Promise<EpicIndexResolvePathsResponse> {
  demandSignal?.throwIfAborted();
  // A temporary observer shares an existing reader's query function and retry
  // policy. Cancel its demand synchronously so a queued recovery cannot spend
  // the entry's allowance after the last consumer leaves.
  const observer = new QueryObserver(queryClient, {
    ...options,
    enabled: () => demandSignal?.aborted !== true,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const entry = observer.getCurrentQuery();
  const stopRetiring = subscribeToEpicIndexConfirmationLoss(
    authority.session,
    authority.confirmation,
    () => {
      void entry.cancel({ revert: true });
    },
  );
  const unsubscribe = observer.subscribe(() => {});
  const onAbort = (): void => {
    unsubscribe();
    // A disabled observer can keep the Query mounted. Retire the fetch before
    // a new reader can join a dispatch that has lost all demand.
    if (!entry.isActive() && entry.state.fetchStatus !== "idle") {
      void entry.cancel({ revert: true });
    }
  };
  demandSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    demandSignal?.throwIfAborted();
    const pending = entry.fetch();
    return await (demandSignal === null
      ? pending
      : untilAborted(pending, demandSignal));
  } finally {
    demandSignal?.removeEventListener("abort", onAbort);
    stopRetiring();
    unsubscribe();
  }
}
