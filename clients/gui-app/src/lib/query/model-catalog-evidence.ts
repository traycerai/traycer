import {
  hashKey,
  replaceEqualDeep,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ListGuiAgentModelsResponse } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";

export interface ModelCatalogViewer {
  readonly userId: string;
  readonly generation: number;
}

interface ModelCatalogEvidence extends ModelCatalogViewer {
  readonly hostId: string;
  readonly queryHash: string;
}

const evidenceByResult = new WeakMap<object, ModelCatalogEvidence>();

function evidenceOf(data: unknown): ModelCatalogEvidence | undefined {
  return typeof data === "object" && data !== null
    ? evidenceByResult.get(data)
    : undefined;
}

function unchangedResult<Result>(result: Result): Result {
  return result;
}

/** Capture before dispatch. HostClient joins only jobs under the same request authority. */
export function beginModelCatalogRead(input: {
  readonly method: string;
  readonly client: Pick<
    HostRequester<HostRpcRegistry>,
    "getActiveHostId" | "getRequestContext" | "getRequestContextUserId"
  >;
  readonly hostId: string | null;
  readonly queryKey: QueryKey;
  readonly signal: AbortSignal;
}): <Result>(result: Result) => Result {
  const { method, client, hostId, queryKey, signal } = input;
  if (method !== "agent.gui.listModels" || hostId === null)
    return unchangedResult;
  const userId = client.getRequestContextUserId();
  const context = client.getRequestContext();
  const generation = currentViewerGeneration();
  const stillCurrent = () =>
    !signal.aborted &&
    useAuthStore.getState().contextMetadata?.userId === userId &&
    currentViewerGeneration() === generation &&
    client.getActiveHostId() === hostId &&
    client.getRequestContext() === context &&
    client.getRequestContextUserId() === userId;
  if (userId === null || context === null || !stillCurrent())
    return unchangedResult;
  const evidence = { hostId, userId, generation, queryHash: hashKey(queryKey) };
  return (result) => {
    if (typeof result === "object" && result !== null && stillCurrent()) {
      const admitted = { ...result };
      evidenceByResult.set(admitted, evidence);
      return admitted;
    }
    return result;
  };
}

/** Equal values can share their cache object within a single verified scope. */
export function shareModelCatalogResult(
  previous: unknown,
  incoming: unknown,
): unknown {
  const held = evidenceOf(previous);
  const answered = evidenceOf(incoming);
  if (
    held?.userId !== answered?.userId ||
    held?.generation !== answered?.generation ||
    held?.hostId !== answered?.hostId ||
    held?.queryHash !== answered?.queryHash
  )
    return incoming;
  const shared = replaceEqualDeep(previous, incoming);
  if (typeof shared === "object" && shared !== null && answered !== undefined) {
    evidenceByResult.set(shared, answered);
  }
  return shared;
}

/** An invalidated entry can still paint the picker, but cannot supply clone settings. */
export function readVerifiedModelCatalog(input: {
  readonly queryClient: QueryClient;
  readonly queryKey: QueryKey;
  readonly hostId: string;
  readonly viewer: ModelCatalogViewer;
}): ListGuiAgentModelsResponse | undefined {
  const { queryClient, queryKey, hostId, viewer } = input;
  const state = queryClient.getQueryState<ListGuiAgentModelsResponse>(queryKey);
  if (state?.status !== "success" || state.isInvalidated) return undefined;
  const evidence = evidenceOf(state.data);
  return evidence?.userId === viewer.userId &&
    evidence.generation === viewer.generation &&
    evidence.hostId === hostId &&
    evidence.queryHash === hashKey(queryKey) &&
    currentViewerGeneration() === viewer.generation &&
    useAuthStore.getState().contextMetadata?.userId === viewer.userId
    ? state.data
    : undefined;
}
