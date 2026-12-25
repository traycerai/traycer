import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { RequestOfMethod } from "../host-transport/host-messenger";

/**
 * `newest` sends each request at once in place of the one still out, whose
 * callers get the newer answer: for a call whose answer covers every earlier
 * one's.
 */
export type RpcSchedulingMode = "latest" | "fifo" | "join" | "newest";

/**
 * Registry-declared scheduling behavior for unary host RPCs.
 *
 * Shared host-client infrastructure depends only on this port; each shell
 * supplies its own exhaustive registry policy.
 */
export interface RpcSchedulingPolicy<Registry extends VersionedRpcRegistry> {
  modeFor<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): RpcSchedulingMode;
  /**
   * A latest-wins resource shared by different payloads. Omitted keeps the
   * full canonical request identity. The other modes ignore this scope.
   */
  latestScopeFor?<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): ReadonlyArray<unknown> | undefined;
  /**
   * Allow a fresh latest read after the final waiter cancels, even if the
   * transport cannot recall the abandoned request.
   */
  releaseCancelledLatestRead?(method: keyof Registry & string): boolean;
  joinResponseTimeoutMs<Method extends keyof Registry & string>(
    method: Method,
  ): number | null;
}
