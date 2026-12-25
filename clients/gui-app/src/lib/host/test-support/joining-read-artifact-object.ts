/**
 * Routes `epic.readArtifactObject` requests through a real
 * `HostRequestCoordinator` under the production scheduling policy, as
 * `HostClient` does. Only identical requests share a queue: an identical read
 * made while one is active queues behind it as a job of its own, and a later
 * identical read joins that queued job. Only the queued job's first
 * submitter's `execute` runs, and every joined waiter gets its outcome. A read
 * with other params has a queue of its own and blocks nothing.
 *
 *   const route = createJoiningReadArtifactObject();
 *   route(params, options.signal, () => sendUnderThisCallsOwnGuard());
 */
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import type { HostRequestAuthority } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EpicReadArtifactObjectRequest,
  EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const HOST_ID = "host-joining";
const USER_ID = "user-joining";

const authority: HostRequestAuthority = {
  endpoint: { hostId: HOST_ID, websocketUrl: "ws://host-joining.invalid/rpc" },
  bearer: {
    getBearerToken: () => "bearer",
    identity: { userId: USER_ID },
  },
  abortSignal: new AbortController().signal,
};
const authorityDomain = {
  bindingToken: { label: "joining" },
  requestContext: { label: "joining" },
};

/** Submits one read; `execute` runs only if the read is sent as a job of its own. */
export type JoiningReadArtifactObject = (
  params: EpicReadArtifactObjectRequest,
  signal: AbortSignal | undefined,
  execute: () => Promise<EpicReadArtifactObjectResponse>,
) => Promise<EpicReadArtifactObjectResponse>;

export function createJoiningReadArtifactObject(): JoiningReadArtifactObject {
  const coordinator = new HostRequestCoordinator({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  return (params, signal, execute) =>
    coordinator.request({
      hostId: HOST_ID,
      userId: USER_ID,
      method: "epic.readArtifactObject",
      params,
      authority,
      authorityDomain,
      signal,
      execute,
    });
}
