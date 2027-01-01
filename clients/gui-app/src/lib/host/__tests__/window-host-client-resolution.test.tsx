import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createContext, use, type ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SelectionKernelSnapshot } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";

/**
 * Substitute the provider so tests can drive effectiveHostId without the
 * selection engine. Keep real lookup and createRequesterForHostId on the
 * spine.
 */
const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

function getSpine(): HostClient<HostRpcRegistry> {
  if (spineRef.value === null) {
    throw new Error("test spine not configured");
  }
  return spineRef.value;
}

/**
 * The app binding supplies the spine without a host. Stubbing it to null would
 * bypass scoped selection in useHostClient.
 */
interface ProbeBinding {
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
}

const bindingRef = vi.hoisted<{ value: ProbeBinding | null }>(() => ({
  value: null,
}));

vi.mock("@/providers/host-runtime-provider", () => {
  // Share one context so test providers and runtime.ts use the same object.
  const context = createContext<ProbeBinding | null>(null);
  return {
    createHostRuntimeState: () => ({
      context: createContext(null),
      bindingSnapshot: { value: null },
    }),
    createHostRuntime: () => ({
      HostRuntimeProvider: () => null,
      HostRuntimeContext: context,
      useHostClient: getSpine,
      useHostDirectory: () => null,
      useAuthService: () => null,
      // A panel’s context takes precedence over the ambient app binding.
      useHostBinding: () => use(context) ?? bindingRef.value,
      getBindingSnapshot: () => null,
    }),
  };
});

// Supply the personal pick to isolate the Environment wrapper. The scope
// hook’s own tests cover derivation.
const personalScopeRef = vi.hoisted<{ value: HostScope | null }>(() => ({
  value: null,
}));
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (original) => ({
    ...(await original<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () => {
      if (personalScopeRef.value === null) {
        throw new Error("test personal scope not configured");
      }
      return personalScopeRef.value;
    },
  }),
);

import { HostRuntimeContext, useHostClient } from "@/lib/host/runtime";
import { EnvironmentHostBinding } from "@/components/settings/environment/environment-host-binding";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const HOST_B: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-b",
  websocketUrl: "ws://127.0.0.1:59999/stream",
};

const directory: HostDirectoryEntry[] = [mockLocalHostEntry, HOST_B];

function applyEffectiveHostId(hostId: string | null): void {
  const snapshot: SelectionKernelSnapshot = {
    attached: true,
    targetHostId: hostId,
    effectiveHostId: hostId,
    servingPeer: hostId === null ? null : { kind: "computer", hostId },
    noPeerPresentation: null,
    leases: [],
    selectionRevision: 1,
  };
  act(() => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot(snapshot);
  });
}

const messengerRef: { value: MockHostMessenger<HostRpcRegistry> | null } = {
  value: null,
};

beforeEach(() => {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: { "terminal.kill": () => ({ killed: true }) },
  });
  messengerRef.value = messenger;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    messenger,
    findHostById: (hostId) =>
      directory.find((entry) => entry.hostId === hostId) ?? null,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  spineRef.value = spine;
  bindingRef.value = { hostClient: spine, hostId: null };
});

afterEach(() => {
  cleanup();
  useSelectionAuthorityStore.getState().reset();
  spineRef.value = null;
  personalScopeRef.value = null;
  useSettingsEnvironmentPickStore.setState({ pick: null });
  bindingRef.value = null;
  messengerRef.value = null;
});

describe("useHostClient", () => {
  it("addresses the effective host", () => {
    applyEffectiveHostId(HOST_B.hostId);

    const { result } = renderHook(() => useHostClient());

    expect(result.current.getActiveHostId()).toBe(HOST_B.hostId);
    expect(result.current.getActiveHost()).toEqual(HOST_B);
  });

  it("re-points when the effective host moves, and hands back a stable client while it does not", () => {
    applyEffectiveHostId(mockLocalHostEntry.hostId);

    const { result, rerender } = renderHook(() => useHostClient());
    const first = result.current;
    rerender();
    // Stable across renders: consumers put this in effect/memo deps, and a
    // fresh identity per render would resubscribe every one of them.
    expect(result.current).toBe(first);

    applyEffectiveHostId(HOST_B.hostId);
    expect(result.current).not.toBe(first);
    expect(result.current.getActiveHostId()).toBe(HOST_B.hostId);
    expect(first.getActiveHostId()).toBe(mockLocalHostEntry.hostId);
  });

  it("reports ∅ when no host is effective", () => {
    applyEffectiveHostId(null);

    const { result } = renderHook(() => useHostClient());

    expect(result.current.getActiveHostId()).toBe(null);
  });

  it("sends a request to the effective host", async () => {
    applyEffectiveHostId(HOST_B.hostId);

    const { result } = renderHook(() => useHostClient());
    await expect(
      result.current.request("terminal.kill", { sessionId: "session-a" }),
    ).resolves.toEqual({ killed: true });
    // Resolving is not enough: the mock answers for any host, so the ENDPOINT
    // is what says the call went to `host-b` rather than to the slot.
    expect(messengerRef.value?.calls).toHaveLength(1);
    expect(messengerRef.value?.calls[0]?.authority.endpoint.hostId).toBe(
      HOST_B.hostId,
    );
    expect(messengerRef.value?.calls[0]?.authority.endpoint.websocketUrl).toBe(
      HOST_B.websocketUrl,
    );
  });
});

/**
 * A named binding wins over the app selection. Keep their target hosts
 * distinct and check the actual RPC endpoint, since rebuilding a requester on
 * the spine can silently bypass a pin even with correct metadata.
 */
describe("useHostClient under a re-provided binding", () => {
  function requesterForHostB(): HostClient<HostRpcRegistry> {
    return getSpine().createRequesterForHostId(HOST_B.hostId);
  }

  function scopeShowingHostB(overrides: Partial<HostScope>): HostScope {
    // Set host so the fixture derives a matching hostId instead of keeping its
    // default host.
    return hostScopeFixture({
      host: hostScopeOptionFixture({ hostId: HOST_B.hostId }),
      ...overrides,
    });
  }

  const seenClient: { value: HostClient<HostRpcRegistry> | null } = {
    value: null,
  };

  function HostClientProbe(): ReactNode {
    seenClient.value = useHostClient();
    return null;
  }

  /** The production arrangement, verbatim: `providers-settings-panel.tsx:336`. */
  function ScopedPanel(props: { readonly scope: HostScope }): ReactNode {
    const scopedBinding = useScopedHostBinding(props.scope);
    if (scopedBinding === null) return <HostClientProbe />;
    return (
      <HostRuntimeContext.Provider value={scopedBinding}>
        <HostClientProbe />
      </HostRuntimeContext.Provider>
    );
  }

  async function endpointHostIdOfNextRequest(): Promise<string | undefined> {
    const client = seenClient.value;
    if (client === null) throw new Error("probe never resolved a client");
    await client.request("terminal.kill", { sessionId: "session-a" });
    expect(messengerRef.value?.calls).toHaveLength(1);
    return messengerRef.value?.calls[0]?.authority.endpoint.hostId;
  }

  beforeEach(() => {
    seenClient.value = null;
    // The app is on A for every case here. Without this the two sources could
    // agree and no case below could distinguish them.
    applyEffectiveHostId(mockLocalHostEntry.hostId);
    expect(HOST_B.hostId).not.toBe(mockLocalHostEntry.hostId);
  });

  it("sends the request to the binding's host, not the effective one", async () => {
    bindingRef.value = {
      hostClient: requesterForHostB(),
      hostId: HOST_B.hostId,
    };

    render(<HostClientProbe />);

    await expect(endpointHostIdOfNextRequest()).resolves.toBe(HOST_B.hostId);
  });

  it("falls back to the effective host when the binding names none - SAME client object", async () => {
    // Vary only hostId. With no ID, the pinned proxy forwards
    // createRequesterForHostId via Reflect.get so the spine resolves the app
    // host.
    bindingRef.value = { hostClient: requesterForHostB(), hostId: null };

    render(<HostClientProbe />);

    await expect(endpointHostIdOfNextRequest()).resolves.toBe(
      mockLocalHostEntry.hostId,
    );
  });

  it("reaches the scoped host through the real useScopedHostBinding re-provide", async () => {
    // Exercise the panel’s real binding producer. Spreading the app binding
    // inherits a type-correct null hostId unless explicitly overridden.
    render(
      <ScopedPanel
        scope={scopeShowingHostB({
          status: "ready",
          client: requesterForHostB(),
        })}
      />,
    );

    await expect(endpointHostIdOfNextRequest()).resolves.toBe(HOST_B.hostId);
  });

  it("keeps a following scope on the effective host so it can still re-point", async () => {
    // A following panel must leave hostId unset or it freezes at mount.
    render(
      <ScopedPanel
        scope={scopeShowingHostB({
          status: "following",
          client: requesterForHostB(),
        })}
      />,
    );

    await expect(endpointHostIdOfNextRequest()).resolves.toBe(
      mockLocalHostEntry.hostId,
    );
  });
  it("lands a request beneath EnvironmentHostBinding on the Local row's host", async () => {
    // Agent definitions and Browser agent access use the ambient binding. The
    // Environment wrapper must redirect both to the selected Local row.
    personalScopeRef.value = scopeShowingHostB({
      status: "ready",
      client: requesterForHostB(),
    });

    render(
      <EnvironmentHostBinding>
        <HostClientProbe />
      </EnvironmentHostBinding>,
    );

    await expect(endpointHostIdOfNextRequest()).resolves.toBe(HOST_B.hostId);
  });

  it("shows the unusable host beneath EnvironmentHostBinding, never the window's host, until the Local row's host resolves", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: HOST_B.hostId, hostName: "Old laptop" },
    });
    personalScopeRef.value = scopeShowingHostB({
      status: "unreachable",
      client: null,
      activeHostId: mockLocalHostEntry.hostId,
    });

    const { rerender } = render(
      <EnvironmentHostBinding>
        <HostClientProbe />
      </EnvironmentHostBinding>,
    );

    expect(seenClient.value).toBeNull();
    expect(screen.getByText(`Can't reach ${HOST_B.hostId} from here`));

    personalScopeRef.value = scopeShowingHostB({
      status: "ready",
      client: requesterForHostB(),
      activeHostId: mockLocalHostEntry.hostId,
    });
    rerender(
      <EnvironmentHostBinding>
        <HostClientProbe />
      </EnvironmentHostBinding>,
    );

    await expect(endpointHostIdOfNextRequest()).resolves.toBe(HOST_B.hostId);
  });

  it("leaves a request beneath EnvironmentHostBinding on the effective host when the pick follows the window", async () => {
    personalScopeRef.value = scopeShowingHostB({
      status: "following",
      client: requesterForHostB(),
    });

    render(
      <EnvironmentHostBinding>
        <HostClientProbe />
      </EnvironmentHostBinding>,
    );

    await expect(endpointHostIdOfNextRequest()).resolves.toBe(
      mockLocalHostEntry.hostId,
    );
  });
});
