import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  decideHostRpcDispatch,
  hostRpcRouteOf,
  HostRpcDispatchDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";

/**
 * What the sweep records and serves at the module boundaries it wraps. Kept
 * apart from the sweep's own support: a `vi.mock` factory importing the module
 * that imports the mocked module would wait on itself.
 */

export const STUDIO_ID = mockRemoteHostEntry.hostId;
export const LAPTOP_ID = "computer-away";

interface Refusal {
  readonly method: string;
  readonly targetHostId: string;
}

interface RecordedRead {
  readonly method: string;
  readonly hostId: string | null;
  readonly chain: readonly string[];
}

export const refusals: Refusal[] = [];
export const reads: RecordedRead[] = [];

/**
 * The routing table's own decision, recording each refusal of a computer's own
 * method (a `target-host` or `sender-host` route) aimed at the pool, whatever
 * code the refusal carries.
 */
export function recordingDecide(
  actual: typeof decideHostRpcDispatch,
  routeOf: typeof hostRpcRouteOf,
): typeof decideHostRpcDispatch {
  return (...args): HostRpcDispatchDecision => {
    const decision = actual(...args);
    const route = routeOf(args[0]);
    if (
      decision.kind === "refuse" &&
      args[2]?.hostId === POOL_HOST_ID &&
      (route === "target-host" || route === "sender-host")
    ) {
      refusals.push({ method: args[0], targetHostId: POOL_HOST_ID });
    }
    return decision;
  };
}

const COMPONENT_FRAME = /^\s*at (?:async )?([A-Z][A-Za-z0-9_$]*) \(/;

function componentChain(): readonly string[] {
  const stack = new Error().stack?.split("\n") ?? [];
  const names: string[] = [];
  for (const line of stack) {
    const name = COMPONENT_FRAME.exec(line)?.[1];
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names.slice(0, 8);
}

interface ReadOptions {
  readonly method: string;
  readonly client: { getActiveHostId(): string | null } | null;
}

/** Wraps a read hook so each call records its method, its client's host and the component chain. */
export function recordingRead<Args extends ReadOptions, Result>(
  actual: (args: Args) => Result,
): (args: Args) => Result {
  return (args) => {
    reads.push({
      method: args.method,
      hostId: args.client?.getActiveHostId() ?? null,
      chain: componentChain(),
    });
    return actual(args);
  };
}
