import type { QueryClient } from "@tanstack/react-query";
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
  claimEpicIndexQuestionAsk,
  epicIndexConfirmationOf,
  epicIndexQuestionMayAsk,
} from "@/hooks/epic/use-epic-index-question";
import { hostQueryEntryKey } from "@/hooks/host/use-host-query";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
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
): Promise<IndexArtifactPathRead> {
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
      confirmation,
      params: request.data,
      isCurrent,
    });
    if (!isCurrent()) return { kind: "superseded" };
    const only =
      answer?.kind === "answer" && answer.paths.length === 1
        ? answer.paths[0]
        : undefined;
    return only?.path === path
      ? { kind: "answer", path: only.resolved, hostId, isCurrent }
      : { kind: "unavailable" };
  } catch {
    return { kind: isCurrent() ? "unavailable" : "superseded" };
  }
}

function readPathAnswer({
  queryClient,
  client,
  hostId,
  confirmation,
  params,
  isCurrent,
}: {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly confirmation: string;
  readonly params: EpicIndexResolvePathsRequest;
  readonly isCurrent: () => boolean;
}): Promise<EpicIndexResolvePathsResponse | null> {
  const queryKey = hostQueryEntryKey<HostRpcRegistry, typeof METHOD>({
    hostId,
    effectiveHostId: null,
    method: METHOD,
    params,
    serving: readAppServingDecision(),
    cacheKeyIdentity: [confirmation],
  });
  const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
  const cache = queryClient.getQueryCache();
  const cached = cache.get(queryHash);
  if (
    cached?.state.fetchStatus === "idle" &&
    !epicIndexQuestionMayAsk(cached)
  ) {
    return Promise.resolve(null);
  }
  return queryClient.fetchQuery<EpicIndexResolvePathsResponse>({
    queryKey,
    staleTime: (query) => cacheTime(query.state.data),
    retry: false,
    queryFn: ({ signal, queryKey: requestKey }) => {
      const { queryHash: requestHash } = queryClient.defaultQueryOptions({
        queryKey: requestKey,
      });
      const entry = cache.get(requestHash);
      if (
        !isCurrent() ||
        entry === undefined ||
        !claimEpicIndexQuestionAsk(entry, false)
      ) {
        throw new HostRequestControlFlowError("request-superseded");
      }
      return client.requestWithOptions(METHOD, params, {
        signal,
        dispatchSignal: guardHostDispatch(AbortSignal.any([signal]), isCurrent),
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
      });
    },
  });
}
