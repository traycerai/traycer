import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  decideHostRpcDispatch,
  decideHostStreamDispatch,
  hostRpcRouteOf,
  HostRpcDispatchDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { usePortalConcealed } from "@/components/ui/portal-concealment-context";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";

/**
 * What the sweep records and serves at the module boundaries it wraps. Kept
 * apart from the sweep's own support: a `vi.mock` factory importing the module
 * that imports the mocked module would wait on itself.
 */

export const STUDIO_ID = mockRemoteHostEntry.hostId;
export const LAPTOP_ID = "computer-away";

interface Refusal {
  readonly kind: "unary" | "stream";
  readonly method: string;
  /** Where the call was aimed: the pool, or no host at all. */
  readonly target: "pool" | "none";
}

interface RecordedRead {
  readonly method: string;
  readonly hostId: string | null;
  readonly chain: readonly string[];
  /**
   * The read left its idle pending state: it fetched, or settled. A read its
   * caller holds disabled stays idle and pending. This is a status test, not
   * proof of an observer, so a disabled read on a key that already holds data
   * counts as run, and so does one with `subscribed: false`.
   */
  readonly ran: boolean;
  /**
   * Rendered inside a scope gate's hidden body, which nothing on screen shows.
   * A hidden `<Activity>` does not keep an enabled read idle: TanStack's
   * optimistic result reports it fetching at render. Only this flag keeps such
   * a read out of the report.
   */
  readonly concealed: boolean;
}

function queryRan(result: unknown): boolean {
  if (typeof result !== "object" || result === null) return false;
  const status: unknown = Reflect.get(result, "status");
  const fetchStatus: unknown = Reflect.get(result, "fetchStatus");
  return status !== "pending" || fetchStatus === "fetching";
}

export const refusals: Refusal[] = [];
export const reads: RecordedRead[] = [];

function refusedTarget(
  route: string | null | undefined,
  entry: { readonly hostId?: string | null } | null | undefined,
  decision: HostRpcDispatchDecision,
): "pool" | "none" | null {
  if (decision.kind !== "refuse") return null;
  if (route !== "target-host" && route !== "sender-host") return null;
  const hostId = entry?.hostId;
  if (hostId === null || hostId === undefined) return "none";
  return hostId === POOL_HOST_ID ? "pool" : null;
}

/**
 * The routing table's own decision, recording each refusal of a computer's own
 * method (a `target-host` or `sender-host` route) aimed at the pool or at no
 * host, whatever code the refusal carries.
 */
export function recordingDecide(
  actual: typeof decideHostRpcDispatch,
  routeOf: typeof hostRpcRouteOf,
): typeof decideHostRpcDispatch {
  return (...args): HostRpcDispatchDecision => {
    const decision = actual(...args);
    const target = refusedTarget(routeOf(args[0]), args[2], decision);
    if (target !== null) {
      refusals.push({ kind: "unary", method: args[0], target });
    }
    return decision;
  };
}

/** The same rule for a stream subscription's decision. */
export function recordingStreamDecide(
  actual: typeof decideHostStreamDispatch,
  routes: Readonly<Record<string, string>>,
): typeof decideHostStreamDispatch {
  return (...args): HostRpcDispatchDecision => {
    const decision = actual(...args);
    const target = refusedTarget(routes[args[0]], args[1], decision);
    if (target !== null) {
      refusals.push({ kind: "stream", method: args[0], target });
    }
    return decision;
  };
}

/** The routing module's own exports with the two dispatch decisions recording. */
export function recordingRouting(actual: {
  readonly decideHostRpcDispatch: typeof decideHostRpcDispatch;
  readonly hostRpcRouteOf: typeof hostRpcRouteOf;
  readonly decideHostStreamDispatch: typeof decideHostStreamDispatch;
  readonly HOST_STREAM_RPC_ROUTES: Readonly<Record<string, string>>;
}): {
  readonly decideHostRpcDispatch: typeof decideHostRpcDispatch;
  readonly decideHostStreamDispatch: typeof decideHostStreamDispatch;
} {
  return {
    decideHostRpcDispatch: recordingDecide(
      actual.decideHostRpcDispatch,
      actual.hostRpcRouteOf,
    ),
    decideHostStreamDispatch: recordingStreamDecide(
      actual.decideHostStreamDispatch,
      actual.HOST_STREAM_RPC_ROUTES,
    ),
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
  return function useRecordedRead(args) {
    const concealed = usePortalConcealed();
    const result = actual(args);
    reads.push({
      method: args.method,
      hostId: args.client?.getActiveHostId() ?? null,
      chain: componentChain(),
      ran: queryRan(result),
      concealed,
    });
    return result;
  };
}

function activeHostIdOf(client: unknown): string | null {
  if (typeof client !== "object" || client === null) return null;
  const read: unknown = Reflect.get(client, "getActiveHostId");
  if (typeof read !== "function") return null;
  const hostId: unknown = Reflect.apply(read, client, []);
  return typeof hostId === "string" ? hostId : null;
}

function requestMethods(options: unknown): readonly string[] {
  if (typeof options !== "object" || options === null) return [];
  const requests: unknown = Reflect.get(options, "requests");
  if (!Array.isArray(requests)) return [];
  return requests.flatMap((request: unknown) => {
    const method: unknown =
      typeof request === "object" && request !== null
        ? Reflect.get(request, "method")
        : undefined;
    return typeof method === "string" ? [method] : [];
  });
}

/** Wraps a batched read hook so each request records its method, its client's host and the component chain. */
export function recordingQueries<Hook extends (...args: never[]) => unknown>(
  actual: Hook,
): Hook {
  return new Proxy(actual, {
    apply: function useRecordedQueries(target, thisArg, args: unknown[]) {
      const options: unknown = args[0];
      const hostId = activeHostIdOf(
        typeof options === "object" && options !== null
          ? Reflect.get(options, "client")
          : null,
      );
      const chain = componentChain();
      const concealed = usePortalConcealed();
      const result: unknown = Reflect.apply(target, thisArg, args);
      requestMethods(options).forEach((method, index) => {
        reads.push({
          method,
          hostId,
          chain,
          // A `combine` returns one folded value, so a request's own status is
          // not visible: it counts as run.
          ran: Array.isArray(result) ? queryRan(result[index]) : true,
          concealed,
        });
      });
      return result;
    },
  });
}

interface RecordedStreamBinding {
  readonly hostId: string | null;
  readonly chain: readonly string[];
  /** Rendered inside a scope gate's hidden body. */
  readonly concealed: boolean;
}

export const streamBindings: RecordedStreamBinding[] = [];

/**
 * Wraps the stream-client hook so each call records the host it is bound to,
 * the component chain and whether it rendered concealed. The hook builds the
 * client in an effect and answers `null` for a binding with no host, so there
 * is no per-binding "ran" to read: a binding counts once it renders outside a
 * concealed body.
 */
export function recordingStreamBinding<
  Target extends { readonly hostId: string } | null,
  Auth,
  Result,
>(
  actual: (target: Target, auth: Auth) => Result,
): (target: Target, auth: Auth) => Result {
  return function useRecordedStreamBinding(target, auth) {
    const concealed = usePortalConcealed();
    streamBindings.push({
      hostId: target?.hostId ?? null,
      chain: componentChain(),
      concealed,
    });
    return actual(target, auth);
  };
}
