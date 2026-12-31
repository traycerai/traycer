import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  DefaultHostReadyGate,
  HostReadinessControllerProvider,
} from "@/components/layout/host-readiness-controller";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import {
  hostRpcRegistry,
  HostCompatibilityProvider,
  HostRuntimeProvider,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

// Mount the real readiness controller and gate in traycer-app.tsx order
// so changing the effective host reaches the gate.

const LOCAL_HOST_ID = "desktop-pid-1";
const REMOTE_HOST_ID = "remote-host-b";

const localSnapshot: LocalHostSnapshot = {
  hostId: LOCAL_HOST_ID,
  availability: "available",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "2.0.0",
  pid: 4242,
  systemHostName: "hardiks-macbook",
  displayName: "hardiks-macbook",
};

const remoteHostB: HostDirectoryEntry = {
  hostId: REMOTE_HOST_ID,
  label: "Remote Host B",
  kind: "remote",
  websocketUrl: "wss://relay.test.invalid/remote-b",
  version: "2.0.0",
  transportDialability: "dialable",
};

type HostStatusResponse = ResponseOfMethod<HostRpcRegistry, "host.status">;

const compatibleHostStatus: HostStatusResponse = {
  ready: true,
  hostVersion: "2.0.0",
  protocolVersion: { major: 1, minor: 0 },
  busy: false,
  busySessionCount: 0,
  updateProgress: null,
  busyBreakdown: null,
  // `null` = this fixture's host did not report the durable attempt,
  // which is exactly what host.status@1.2-and-older peers send.
  updateOperation: null,
  updateTransaction: null,
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
  recordsHub: false,
};

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useRouterState: () => "/" };
});

// A remount can look identical but resets the uncontrolled input and
// increments the mount count.
const sentinelMounts = { count: 0 };

function AppSentinel(): ReactNode {
  useEffect(() => {
    sentinelMounts.count += 1;
  }, []);
  return (
    <main data-testid="app-shell">
      <input data-testid="app-scratch" defaultValue="" />
    </main>
  );
}

function readScratch(): string {
  return screen.getByTestId<HTMLInputElement>("app-scratch").value;
}

function typeIntoScratch(text: string): void {
  screen.getByTestId<HTMLInputElement>("app-scratch").value = text;
}

/** Track how the controller classifies the target host across the switch. */
function TargetKindReadout(): ReactNode {
  const controller = useHostReadinessController();
  return (
    <div data-testid="target-kind-readout">
      {controller.defaultHostPresentation.targetKind}
    </div>
  );
}

function readTargetKind(): string | null {
  return screen.getByTestId("target-kind-readout").textContent;
}

function messengerFactory(): MessengerFactory<HostRpcRegistry> {
  return (args) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => `req-${Math.random().toString(36).slice(2, 8)}`,
      handlers: {
        "host.status": () => compatibleHostStatus,
      },
    });
}

// Answer /api/v3/user/negotiated for this signed-in fixture so the runtime
// can hydrate the user and publish a binding.
function installAuthFetch(): () => void {
  const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: unknown): Promise<Response> => {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/api/v3/user/negotiated")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: {
                id: "test-user",
                name: "Test User",
                providerId: "gh-1",
                providerHandle: "test-user",
                providerType: "GITHUB",
                email: "test@example.com",
                avatarUrl: null,
                activatedAt: null,
                createdAt: "2024-01-01T00:00:00.000Z",
                updatedAt: "2024-01-01T00:00:00.000Z",
                lastSeenAt: null,
                privacyMode: false,
                isLearningEnabled: true,
              },
              userSubscription: {
                id: "sub-1",
                userID: "test-user",
                orgID: null,
                teamID: null,
                customerId: "cus-1",
                createdAt: "2024-01-01T00:00:00.000Z",
                updatedAt: "2024-01-01T00:00:00.000Z",
                subscriptionExpiry: null,
                trialEndsAt: null,
                subscriptionStatus: "FREE",
                hasPaymentMethod: false,
                isInTrial: false,
                rechargeRateSeconds: 0,
              },
              teamSubscriptions: [],
              payAsYouGoUsage: { allowPayAsYouGo: false },
            }),
            {
              status: 200,
              headers: { "x-traycer-user-record-version": "2.0" },
            },
          ),
        );
      }
      return Promise.reject(
        new Error(`unexpected fetch in app-stays-mounted test: ${url}`),
      );
    },
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  };
}

// Apply the kernel snapshot the selection authority bridge would publish.
function setEffectiveHost(hostId: string, revision: number): void {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: hostId,
    effectiveHostId: hostId,
    servingPeer: { kind: "computer", hostId },
    noPeerPresentation: null,
    leases: [],
    selectionRevision: revision,
  });
}

let restoreFetch: () => void = () => undefined;

beforeEach(() => {
  restoreFetch = installAuthFetch();
  window.localStorage.clear();
  sentinelMounts.count = 0;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "test-user", userName: "Test User", email: "test@example.com" },
      { userId: "test-user", username: "Test User" },
      [],
    );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  restoreFetch();
  window.localStorage.clear();
  useAuthStore.getState().setSignedOut();
  useSelectionAuthorityStore.getState().reset();
});

describe("the app stays mounted across an effective-host switch", () => {
  it("keeps the same app DOM node and reflects the switch in the real controller's target kind", async () => {
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: localSnapshot,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    void runnerHost.tokenStore.signIn(
      { token: "test-token", refreshToken: "test-refresh-token" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    render(
      <RunnerHostProvider runnerHost={runnerHost}>
        <QueryClientProvider client={queryClient}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory()}
            invalidator={null}
            requestId={null}
            // Without B in the directory its requester would be unbound.
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [remoteHostB] })
            }
            fallback={<div data-testid="runtime-fallback">runtime loading</div>}
          >
            <HostCompatibilityProvider>
              <HostReadinessControllerProvider
                onConfigureShell={() => undefined}
                onOpenSettings={() => undefined}
                startPageShown={false}
              >
                <DefaultHostReadyGate>
                  <TargetKindReadout />
                  <AppSentinel />
                </DefaultHostReadyGate>
              </HostReadinessControllerProvider>
            </HostCompatibilityProvider>
          </HostRuntimeProvider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );

    // Reach `ready` for the LOCAL host A first (cold-start latch).
    await waitFor(() => {
      expect(screen.getByTestId("app-shell")).toBeTruthy();
    });
    expect(screen.queryByTestId("host-ready-gate")).toBeNull();
    await waitFor(() => {
      expect(readTargetKind()).toBe("local");
    });
    const shellBefore = screen.getByTestId("app-shell");
    typeIntoScratch("work-in-progress");
    expect(sentinelMounts.count).toBe(1);

    act(() => {
      setEffectiveHost(REMOTE_HOST_ID, 1);
    });

    await waitFor(() => {
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
        REMOTE_HOST_ID,
      );
    });

    // Wait for the controller to render the remote target before checking
    // node identity. The store can move a tick before a remount.
    await waitFor(() => {
      expect(readTargetKind()).toBe("remote");
    });

    expect(screen.getByTestId("app-shell")).toBe(shellBefore);
    expect(readScratch()).toBe("work-in-progress");
    expect(sentinelMounts.count).toBe(1);
    expect(screen.queryByTestId("host-ready-gate")).toBeNull();
  });
});
