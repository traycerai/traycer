import {
  replaceEqualDeep,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { admittedHostKeyIdentity } from "@traycer-clients/shared/host-client/host-key-pin";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ListGuiAgentModelsResponse } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  modelCatalogGeneration,
  tracksModelCatalogInvalidations,
} from "@/lib/query/model-catalog-invalidation";

export interface ModelCatalogViewer {
  readonly userId: string;
  readonly generation: number;
}

interface ModelCatalogEvidence extends ModelCatalogViewer {
  readonly hostId: string;
  readonly peer: ModelCatalogPeer;
  readonly query: Query;
  readonly catalogGeneration: number;
}

interface ModelCatalogPeer {
  readonly binding: AbortSignal;
  readonly keyIdentity: string | null;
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

function modelCatalogQuery(
  queryClient: QueryClient,
  queryKey: QueryKey,
): Query | undefined {
  const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
  return queryClient.getQueryCache().get(queryHash);
}

function remoteKeyIdentity(entry: HostDirectoryEntry): string | null {
  return isRemoteHostDirectoryEntry(entry)
    ? admittedHostKeyIdentity(entry.hostId, entry.publicKey, entry.pqPublicKey)
    : null;
}

/** The transport binding alone survives rotations at an unchanged relay URL. */
function modelCatalogPeer(
  client: Pick<HostRequester<HostRpcRegistry>, "getActiveHost"> | null,
  hostId: string,
): ModelCatalogPeer | null {
  if (!(client instanceof HostClient)) return null;
  const entry = client.getActiveHost();
  if (entry?.hostId !== hostId) return null;
  const current = client.resolveHostById(hostId);
  if (current === null) return null;
  const keyIdentity = remoteKeyIdentity(entry);
  if (entry.kind === "remote" && keyIdentity === null) return null;
  if (current !== entry && remoteKeyIdentity(current) !== keyIdentity)
    return null;
  try {
    const binding = client.getAuthorityRegistry().capture(entry, current);
    return { binding: binding.abortSignal, keyIdentity };
  } catch {
    return null;
  }
}

function samePeer(
  held: ModelCatalogPeer,
  current: ModelCatalogPeer | null,
): boolean {
  return (
    current !== null &&
    held.binding === current.binding &&
    held.keyIdentity === current.keyIdentity
  );
}

/** Capture before dispatch. HostClient joins only jobs under the same request authority. */
export function beginModelCatalogRead(input: {
  readonly method: string;
  readonly client: Pick<
    HostRequester<HostRpcRegistry>,
    "getActiveHost" | "getRequestContext" | "getRequestContextUserId"
  >;
  readonly hostId: string | null;
  readonly queryClient: QueryClient;
  readonly queryKey: QueryKey;
  readonly signal: AbortSignal;
}): <Result>(result: Result) => Result {
  const { method, client, hostId, queryClient, queryKey, signal } = input;
  if (
    method !== "agent.gui.listModels" ||
    hostId === null ||
    !tracksModelCatalogInvalidations(queryClient)
  )
    return unchangedResult;
  const userId = client.getRequestContextUserId();
  const context = client.getRequestContext();
  const generation = currentViewerGeneration();
  const query = modelCatalogQuery(queryClient, queryKey);
  const peer = modelCatalogPeer(client, hostId);
  if (
    userId === null ||
    context === null ||
    query === undefined ||
    peer === null
  )
    return unchangedResult;
  const catalogGeneration = modelCatalogGeneration(query);
  const stillCurrent = () =>
    !signal.aborted &&
    !peer.binding.aborted &&
    useAuthStore.getState().contextMetadata?.userId === userId &&
    currentViewerGeneration() === generation &&
    samePeer(peer, modelCatalogPeer(client, hostId)) &&
    modelCatalogGeneration(query) === catalogGeneration &&
    client.getRequestContext() === context &&
    client.getRequestContextUserId() === userId;
  if (!stillCurrent()) return unchangedResult;
  const evidence = {
    hostId,
    userId,
    generation,
    query,
    peer,
    catalogGeneration,
  };
  return (result) => {
    if (typeof result === "object" && result !== null && stillCurrent()) {
      const admitted = { ...result };
      evidenceByResult.set(admitted, evidence);
      return admitted;
    }
    return result;
  };
}

function sameEvidence(
  held: ModelCatalogEvidence | undefined,
  answered: ModelCatalogEvidence | undefined,
): boolean {
  if (held === undefined || answered === undefined) return held === answered;
  return (
    held.userId === answered.userId &&
    held.generation === answered.generation &&
    held.hostId === answered.hostId &&
    samePeer(held.peer, answered.peer) &&
    held.query === answered.query &&
    held.catalogGeneration === answered.catalogGeneration
  );
}

/** Equal values can share their cache object within a single verified scope. */
export function shareModelCatalogResult(
  previous: unknown,
  incoming: unknown,
): unknown {
  const held = evidenceOf(previous);
  const answered = evidenceOf(incoming);
  if (!sameEvidence(held, answered)) return incoming;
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
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly viewer: ModelCatalogViewer;
}): ListGuiAgentModelsResponse | undefined {
  const { queryClient, queryKey, hostId, client, viewer } = input;
  const state = queryClient.getQueryState<ListGuiAgentModelsResponse>(queryKey);
  if (state?.status !== "success" || state.isInvalidated) return undefined;
  const evidence = evidenceOf(state.data);
  if (evidence === undefined || evidence.peer.binding.aborted) return undefined;
  return evidence.userId === viewer.userId &&
    evidence.generation === viewer.generation &&
    evidence.hostId === hostId &&
    samePeer(evidence.peer, modelCatalogPeer(client, hostId)) &&
    evidence.query === modelCatalogQuery(queryClient, queryKey) &&
    evidence.catalogGeneration === modelCatalogGeneration(evidence.query) &&
    currentViewerGeneration() === viewer.generation &&
    useAuthStore.getState().contextMetadata?.userId === viewer.userId
    ? state.data
    : undefined;
}
