import type { MutationScope } from "@tanstack/react-query";

/**
 * The queue `providers.fallbackPolicy.set` writes share, keyed by host.
 *
 * `HostRequestCoordinator.keyFor` is `JSON.stringify([hostId, userId, method,
 * stableWireJson(params)])`, so the PARAMS are part of the queue key: two saves
 * carrying two different policies sit in two different FIFO queues and race,
 * and the cached policy would be whichever response LANDED last.
 * `host-method-policy-table.ts` says the same thing from the other side: `fifo`
 * buys LANDING, never order, and the ordering has to come from a shared
 * `MutationScope` on the hook.
 *
 * The policy is one row per host, so the host is the resource the writes
 * contend for. `null` is a host not resolved yet, and it gets its own bucket
 * rather than being folded into a named host's queue.
 */
export function fallbackPolicyWriteScope(hostId: string | null): MutationScope {
  return { id: `providers.fallbackPolicy:${hostId ?? "unresolved-host"}` };
}
