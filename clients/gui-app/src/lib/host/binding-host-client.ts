import {
  CLIENT_PREFLIGHT_REQUEST_ID,
  type HostClient,
} from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

/**
 * The ONE home for "given a runtime binding, which host client does it mean".
 *
 * Ten call sites used to spell this inline, character for character
 * (`binding === null ? null : binding.hostClient.createRequesterForHostId(id)`),
 * and every one of them was the same bug: the CLIENT came from the binding
 * while the NAME came from `useEffectiveHostId()` beside it, so a subtree that
 * re-provided a pinned client had it immediately rebuilt for the ambient host.
 * A copied idiom also guarantees the eleventh copy, which is why the decision
 * lives here rather than being fixed ten times.
 *
 * PURE FUNCTIONS, NOT HOOKS, and that is deliberate rather than stylistic. A
 * hook would have to call `useHostBinding()` itself, which moves that call out
 * of the consumer and into this module - and roughly forty suites inject their
 * binding by overriding `useHostBinding` on `@/lib/host` or `@/lib/host/runtime`.
 * A hook here reads the module-local import instead of the consumer's, so every
 * one of those injections is silently bypassed: the suite's binding is ignored,
 * the real hook answers `null` outside a provider, and the test fails as a
 * missing RPC rather than as a wiring error. Taking the binding as an ARGUMENT
 * keeps the read at the call site, where the suite's override still reaches it.
 */

/**
 * The client for THIS SUBTREE.
 *
 * A binding that NAMES a host has already answered the question - that is a
 * re-provided (host-scoped) binding, and `hostClient` is the pinned client. Only
 * the app-wide binding names none, and only then does the selection layer's
 * effective host decide.
 *
 * The ORDER is the whole fix. Composing it the other way - take the binding's
 * client, then resolve the ambient name against it - is what shipped, and it
 * silently discarded the pin: `createRequesterForHostId` is not one of the six
 * members `createPinnedRequester` intercepts, so calling it on a pinned client
 * falls through `Reflect.get` to the spine. Every host-scoped panel in the app
 * re-provided a client that was then thrown away.
 *
 * `typeof === "string"`, NOT `!== null`: a `vi.mock` factory's return is not
 * checked against `HostRuntimeBinding`, so a mock written before `hostId`
 * existed supplies `undefined` - which `!== null` would read as "this binding
 * names a host" and pin the subtree to a name that is not one. A string is the
 * only thing that names a host; anything else falls through to the app-wide
 * resolution these callers had before.
 */
export function resolveSubtreeHostClient(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  effectiveHostId: string | null,
): HostClient<HostRpcRegistry> | null {
  if (binding === null) {
    return null;
  }
  if (typeof binding.hostId === "string") {
    return binding.hostClient;
  }
  return binding.hostClient.createRequesterForHostId(effectiveHostId);
}

/**
 * The APP-WIDE host, DELIBERATELY, whatever subtree the caller is in.
 *
 * Separate from {@link resolveSubtreeHostClient} because the callers are
 * separate: several consumers are app-wide by intent, not by accident, and
 * before this they were spelled identically to the ones that were simply wrong.
 * Reading a call site could not tell you which. Now it can, and a future copy
 * of the raw idiom has nowhere to hide.
 *
 * Correct even beneath a re-provided binding, and only because of the same
 * unintercepted fall-through described above: called on a pinned client,
 * `createRequesterForHostId` reaches the spine and resolves the ambient host
 * from there. That fall-through is the DEFECT in the pinned case and the
 * MECHANISM in this one. Do not "fix" one without the other.
 */
export function resolveAppWideHostClient(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  effectiveHostId: string | null,
): HostClient<HostRpcRegistry> | null {
  if (binding === null) {
    return null;
  }
  return binding.hostClient.createRequesterForHostId(effectiveHostId);
}

/**
 * A requester for a host ID explicitly named by the caller.
 *
 * Kept at the binding boundary for the same reason as the two resolvers above:
 * a host-scoped subtree may hand us a pinned facade, but explicit resolution
 * must still reach the shared spine's live directory and must never borrow the
 * subtree's ambient host identity.
 */
export function resolveNamedHostClient(
  binding: Pick<HostRuntimeBinding<HostRpcRegistry>, "hostClient"> | null,
  hostId: string,
): HostClient<HostRpcRegistry> | null {
  if (binding === null) {
    return null;
  }
  return binding.hostClient.createRequesterForHostId(hostId);
}

/**
 * The client an ACCOUNT-WIDE or pool-only family (`host-rpc-routing.ts`) is
 * served through: in a build with a pool, the pool's requester, whatever
 * subtree the caller is in, and otherwise `surfaceClient`, the client the
 * surface already holds. The second branch is a fact of the build, not a
 * fallback: no request-time condition ever reaches it.
 *
 * The pool's requester is the family's carrier, not its answerer: dispatch
 * sends each call to the peer that answers it - the serving computer when it
 * negotiated the method and may answer it for this caller, the pool
 * otherwise - whichever requester carries it, and the family's keys and
 * capability reads name that same peer (`hostRpcServingTierHostId`). The pool
 * entry is the carrier because it is dialable whether or not a computer
 * serves, so the family's readiness never waits on one.
 */
export function resolvePoolTierHostClient(
  surfaceClient: HostClient<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  if (readProcessHostRpcTierPlan().pool === null) {
    return surfaceClient;
  }
  return surfaceClient.createRequesterForHostId(POOL_HOST_ID);
}

/**
 * `binding` with every client resolved under it refusing to send, so nothing
 * a subtree below it does, or is later given to do, reaches a host. What a
 * client answers locally is the real client's: the host it names and its
 * readiness. A host read through one never starts (`heldHostReadOptions`).
 */
export function refusingHostBinding(
  binding: HostRuntimeBinding<HostRpcRegistry>,
): HostRuntimeBinding<HostRpcRegistry> {
  return { ...binding, hostClient: refusingHostClient(binding.hostClient) };
}

const refusingClients = new WeakSet<object>();

/** Whether `client` is one `refusingHostBinding` resolves. */
export function isRefusingHostClient(client: object | null): boolean {
  return client !== null && refusingClients.has(client);
}

function refusingHostClient(
  client: HostClient<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  const refusing = new Proxy(client, {
    get(target, property): unknown {
      if (property === "createRequesterForHostId")
        return (hostId: string | null) =>
          refusingHostClient(target.createRequesterForHostId(hostId));
      if (property === "createRequester")
        return (entry: HostDirectoryEntry) =>
          refusingHostClient(target.createRequester(entry));
      // Every way to send is named `request…`, and each is refused here,
      // before the routing that carries an account-wide call to a host even
      // from a requester addressed to none.
      if (typeof property === "string" && property.startsWith("request"))
        return (...args: unknown[]) =>
          Promise.reject(refusedRequest(args.find(isMethodName) ?? property));
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  refusingClients.add(refusing);
  return refusing;
}

/** A request's method: its first string argument, after any host row. */
function isMethodName(arg: unknown): arg is string {
  return typeof arg === "string";
}

function refusedRequest(method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "Cannot call host RPC without an active host",
    requestId: CLIENT_PREFLIGHT_REQUEST_ID,
    method,
    fatalDetails: null,
  });
}
