import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import {
  getAppHostClientSnapshot,
  getHostBindingSnapshot,
} from "@/lib/host/runtime";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

import {
  forgetBlobUnsupportedHost,
  hostWithholdsDraftBlobs,
  type DraftBlobClient,
} from "./draft-blob-transport";

let poolMethods = getNegotiatedHostMethods(POOL_HOST_ID);
subscribeNegotiatedManifests(() => {
  const next = getNegotiatedHostMethods(POOL_HOST_ID);
  if (
    next !== poolMethods &&
    next?.has("drafts.putBlob") &&
    (poolMethods !== null || hostWithholdsDraftBlobs(POOL_HOST_ID))
  )
    forgetBlobUnsupportedHost(POOL_HOST_ID);
  poolMethods = next;
});

/** The named pool requester for Drafts unary calls, including image bytes. */
export function getPoolDraftClient() {
  if (
    readProcessHostRpcTierPlan().pool === null ||
    !authorizesCloudCapability(useAuthStore.getState().status)
  )
    return null;
  const client = getAppHostClientSnapshot();
  return client === null ? null : resolvePoolTierHostClient(client);
}

export interface PoolDraftViewer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly accountId: string;
  readonly current: () => boolean;
}

export function capturePoolDraftViewer(
  accountId: string,
): PoolDraftViewer | null {
  const client = getPoolDraftClient();
  const auth = getHostBindingSnapshot()?.auth;
  const generation = auth?.getIdentityGeneration();
  const metadata = useAuthStore.getState().contextMetadata;
  const current = () => {
    const liveAuth = getHostBindingSnapshot()?.auth;
    const state = useAuthStore.getState();
    return (
      authorizesCloudCapability(state.status) &&
      state.contextMetadata?.userId === accountId &&
      liveAuth === auth &&
      (liveAuth === undefined
        ? state.contextMetadata === metadata
        : liveAuth.getIdentityGeneration() === generation)
    );
  };
  return client === null || !current() ? null : { client, accountId, current };
}

/**
 * A named requester uses the live auth context at dispatch. Check the
 * captured viewer after each local byte read and encode, without giving
 * a caller an abort signal for uploads that other drafts may have joined.
 */
export function poolDraftBlobClient(viewer: PoolDraftViewer): DraftBlobClient {
  const { client, current } = viewer;
  return {
    request: (method, params) =>
      current()
        ? client.request(method, params)
        : Promise.reject(new Error("Draft image authorization changed")),
    requestWithOptions: (method, params, options) =>
      current()
        ? client.requestWithOptions(method, params, options)
        : Promise.reject(new Error("Draft image authorization changed")),
  };
}

export async function readPoolDraftScope(
  viewer: PoolDraftViewer,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  if (!viewer.current() || signal?.aborted) return null;
  const result =
    signal === undefined
      ? await viewer.client.request("drafts.list", {})
      : await viewer.client.requestWithSignal("drafts.list", {}, signal);
  return viewer.current() && !signal?.aborted ? (result.scopeId ?? null) : null;
}
