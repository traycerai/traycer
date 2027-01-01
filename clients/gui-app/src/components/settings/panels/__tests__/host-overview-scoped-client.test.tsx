// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every assertion below already assumed.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Same boundary as the sibling Overview suites: mock `useHostScope` and
// `@/lib/host`'s `useHostBinding` rather than standing up a host runtime.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
    // The Overview's upgrade card counts the window's computers through the
    // scope for the window's own selection.
    useHostScopeFor: () => hostScopeFixture(scopeOverrides.current),
  };
});

const hostBindingMock = vi.hoisted(
  (): { current: { readonly hostClient: unknown } | null } => ({
    current: null,
  }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  buildOverviewHostFixture,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

// HostSettingsPanel provides the picked host's binding in production.
// Mocking useHostBinding bypasses that provider so the ambient client can
// differ. This tests whether Overview itself addresses the visible host
// via scope.client even if the wrapper changes. A wrong client can rename
// another machine or end its sessions via restart or forced drain.

const ALL_OVERVIEW_METHODS = [
  "host.status",
  "host.identity.get",
  "host.identity.set",
  "host.getInstallationInfo",
  "host.restart",
  "host.doctor",
  "host.update.check",
  "host.update.install",
  "diagnostics.logs.tail",
] as const;

function makeRunnerHost(): IRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function renderPanel(): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        })
      }
    >
      <RunnerHostProvider runnerHost={makeRunnerHost()}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

// Independent messengers count actual requests to ambient A and picked B.
function arrangeDivergentScope(): {
  readonly ambient: OverviewHostFixture;
  readonly picked: OverviewHostFixture;
} {
  const ambient = buildOverviewHostFixture({
    hostId: "host-a",
    isLocalMachine: true,
    effectiveName: "Ambient Mac",
  });
  const picked = buildOverviewHostFixture({
    hostId: "host-b",
    isLocalMachine: false,
    effectiveName: "Office Linux",
  });
  recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
  recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);

  hostBindingMock.current = { hostClient: ambient.client };

  scopeOverrides.current = {
    host: hostScopeOptionFixture({
      hostId: "host-b",
      name: "Office Linux",
      isLocalMachine: false,
      connectable: true,
    }),
    hostId: "host-b",
    hostLabel: "Office Linux",
    status: "ready",
    client: picked.client,
    isViewingActive: false,
    activeHostId: "host-a",
  };
  return { ambient, picked };
}

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
});

describe("Overview under an explicit pick — RPCs address the PICKED host", () => {
  it("reads host.status from the picked host even with a divergent ambient binding", async () => {
    const { ambient, picked } = arrangeDivergentScope();
    renderPanel();

    // Require a real request before ruling out traffic to the ambient host.
    await waitFor(() => {
      expect(picked.hostStatusCalls()).toBeGreaterThan(0);
    });
    expect(ambient.hostStatusCalls()).toBe(0);
  });

  it("resolves the card's identity from the picked host, not the ambient one", async () => {
    const { ambient, picked } = arrangeDivergentScope();
    renderPanel();

    await waitFor(() => {
      expect(picked.hostStatusCalls()).toBeGreaterThan(0);
    });
    expect(ambient.identity().effectiveName).toBe("Ambient Mac");
    expect(picked.identity().effectiveName).toBe("Office Linux");
    expect(ambient.hostStatusCalls()).toBe(0);
  });
});
