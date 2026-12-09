// The runtime binding the Settings tests stand in for `@/lib/host/runtime`.
// Kept apart from the fixture and import-free at runtime: the `vi.mock`
// factories load this module while `@/lib/host` itself is still loading, and
// a factory that waited on the fixture (which imports `@/lib/host`) would
// never finish.
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { stableTestHostRequester } from "@/lib/host/test-support/stable-host-requester";

/** What the mocked runtime binding and addressable host read; reset per test. */
export const bindingMock: {
  spine: HostClient<HostRpcRegistry> | null;
  addressableHostId: string | null;
} = { spine: null, addressableHostId: null };

type RuntimeBinding = {
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly directory: unknown;
};

// One object per spine: a binding that changes identity every read would
// re-render its consumers forever.
const bindings = new WeakMap<HostClient<HostRpcRegistry>, RuntimeBinding>();

export function runtimeBinding(): RuntimeBinding | null {
  const spine = bindingMock.spine;
  if (spine === null) return null;
  let binding = bindings.get(spine);
  if (binding === undefined) {
    binding = {
      hostClient: spine,
      directory: {
        list: () => Promise.resolve([]),
        onChange: () => ({ dispose: () => undefined }),
        findById: (hostId: string) => spine.resolveHostById(hostId),
      },
    };
    bindings.set(spine, binding);
  }
  return binding;
}

/** `useHostClient`'s answer: the spine's requester for the effective host. */
export function requesterForEffectiveHost(
  effectiveHostId: string | null,
): HostClient<HostRpcRegistry> {
  if (bindingMock.spine === null) throw new Error("No spine mounted");
  return stableTestHostRequester(bindingMock.spine, effectiveHostId);
}

export function resetAccountWidePeerBinding(): void {
  bindingMock.spine = null;
  bindingMock.addressableHostId = null;
}
