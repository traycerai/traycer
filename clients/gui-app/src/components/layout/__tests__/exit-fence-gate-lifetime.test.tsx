/**
 * A fence main accepted from a window lives as long as the window, not as long
 * as the quit bridge. Signing in completes while the exit is under way, the real
 * `HostReadyGate` replaces the app (the default host is not ready yet), and the
 * bridge goes with it: main still holds an accepted fence and will release it.
 *
 * The real gate, the real root surface and the real bridge run here; only the
 * shells' bodies, the router and the preload's `appLifecycle` are faked.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  HostReadinessControllerContext,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { HostReadyGate } from "@/components/layout/host-ready-gate";
import { RootSurface } from "@/routes/root-route-components";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isUnsyncedExitFenceHeld,
  releaseUnsyncedExitFence,
} from "@/lib/windows/unsynced-exit-fence";

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: "/" } }),
  Outlet: () => <div data-testid="outlet" />,
}));
vi.mock("@/components/layout/app-shell", () => ({
  AppShell: (props: { readonly children: ReactNode }) => (
    <div data-testid="app-shell">{props.children}</div>
  ),
}));
vi.mock("@/components/layout/tabs/tab-detach-owner", () => ({
  TabDetachOwner: () => null,
}));
vi.mock("@/components/layout/header/use-desktop-menu-bar-active", () => ({
  useDesktopMenuBarActive: () => false,
}));
vi.mock("@/components/onboarding/onboarding-page", () => ({
  OnboardingPage: () => null,
}));
vi.mock("@/components/auth/auth-landing-page", () => ({
  AuthLandingPage: () => null,
}));
vi.mock("@/components/layout/header/app-header", () => ({
  AppHeader: () => <header />,
}));
vi.mock("@/hooks/host/use-host-discovery-concluded", () => ({
  useHostDiscoveryConcluded: () => false,
  useHostDiscoveryFailed: () => false,
}));
vi.mock("@/hooks/host/use-composer-surface-host-pin", async (original) => ({
  ...(await original<
    typeof import("@/hooks/host/use-composer-surface-host-pin")
  >()),
  useComposerSurfaceHostKey: () => "landing:window-test",
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));

const PRESENTATION: DefaultHostReadinessPresentation = {
  targetKind: "local",
  localBootIntent: true,
  localHostState: "unknown",
  stage: "loading",
  progress: null,
  lastProgress: null,
  provisioningError: null,
  ensureFailure: null,
  provisioning: false,
  removed: false,
  hostBusy: false,
  canManageHost: false,
  retryProvisioning: () => undefined,
  forceProvisioning: () => undefined,
  reinstall: () => undefined,
  configureShell: () => undefined,
  refreshDirectory: () => undefined,
  openSettings: () => undefined,
  compatibility: {
    status: "compatible",
    degraded: false,
    unreachable: false,
    hostStatus: null,
  },
};

// The default host never becomes ready here, so a signed-in window is blocked.
const CONTROLLER: HostReadinessController = {
  readinessFor: () => ({ kind: "loading-host" }),
  defaultHostPresentation: PRESENTATION,
  hasBeenDefaultHostReady: false,
  startPageAwaitingHost: false,
};

type Handler = (payload: unknown) => void;

function installEdge() {
  const fresh: { handler: Handler | null } = { handler: null };
  const releases: Handler[] = [];
  const reply = Promise.withResolvers<unknown>();
  Reflect.set(window, "runnerHost", {
    appLifecycle: {
      setUnsyncedEditsSnapshot: vi.fn(() => Promise.resolve()),
      acknowledgeQuitRequest: vi.fn(() => Promise.resolve()),
      respondToQuitRequest: vi.fn(() => Promise.resolve()),
      onQuitRequested: () => ({ dispose: () => undefined }),
      onQuitRequestWithdrawn: () => ({ dispose: () => undefined }),
      onReleaseUnsyncedExitFence: (handler: Handler) => {
        releases.push(handler);
        return {
          dispose: () => {
            releases.splice(releases.indexOf(handler), 1);
          },
        };
      },
      onGetFreshUnsyncedSnapshot: (handler: Handler) => {
        fresh.handler = handler;
        return {
          dispose: () => {
            fresh.handler = null;
          },
        };
      },
      respondFreshUnsyncedSnapshot: vi.fn((answer: unknown) => {
        reply.resolve(answer);
        return Promise.resolve();
      }),
    },
  });
  return {
    releaseListeners: () => releases.length,
    hasFreshSubscriber: () => fresh.handler !== null,
    sealedRead: (requestId: string, fenceId: string) => {
      if (!fresh.handler) throw new Error("No fresh snapshot listener");
      act(() => {
        fresh.handler?.({
          requestId,
          fenceId,
          reviewOnly: true,
          requireHostAck: true,
        });
      });
      return reply.promise;
    },
    /** Main lets go of the fence, as it does once the exit is over. */
    release: (fenceId: string) => {
      act(() => {
        for (const handler of [...releases]) handler(fenceId);
      });
    },
  };
}

function gatedWindow(): ReactNode {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RunnerHostProvider
        runnerHost={
          new MockRunnerHost({
            signInUrl: "https://auth.traycer.invalid/sign-in",
            authnBaseUrl: "http://localhost:5005",
            localHost: null,
            hosts: [],
            workspaceFolderPickerPaths: undefined,
            hasLocalHost: undefined,
            traycerCli: undefined,
          })
        }
      >
        <HostReadinessControllerContext.Provider value={CONTROLLER}>
          <HostReadyGate>
            <RootSurface
              showOnboarding={false}
              isStandalone
              admissionRefusal={null}
            />
          </HostReadyGate>
        </HostReadinessControllerContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

describe("an exit fence and the host readiness gate", () => {
  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    Reflect.deleteProperty(window, "runnerHost");
  });

  afterEach(() => {
    releaseUnsyncedExitFence("fence-1");
    cleanup();
    useAuthStore.getState().setSignedOut();
    Reflect.deleteProperty(window, "runnerHost");
  });

  it("stays held while the gate replaces the window's app, and is let go when main releases it", async () => {
    const edge = installEdge();
    const view = render(gatedWindow());
    expect(await edge.sealedRead("seal-1", "fence-1")).toMatchObject({
      heldFenceId: "fence-1",
      snapshot: [],
    });
    expect(isUnsyncedExitFenceHeld()).toBe(true);

    // Sign-in completes under the exit: the gate takes the app away.
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    expect(screen.queryByTestId("host-ready-gate")).not.toBeNull();
    expect(view.queryByTestId("outlet")).toBeNull();
    expect(edge.hasFreshSubscriber()).toBe(false);
    expect(isUnsyncedExitFenceHeld()).toBe(true);

    edge.release("fence-1");
    expect(edge.releaseListeners()).toBe(0);
    expect(isUnsyncedExitFenceHeld()).toBe(false);
  });

  it("answers nothing, and holds nothing, for a window whose gate is blocked from the start", () => {
    useAuthStore.setState({ status: "signed-in" });
    const edge = installEdge();
    render(gatedWindow());

    expect(screen.queryByTestId("host-ready-gate")).not.toBeNull();
    // No bridge is listening: main's read of this window goes unanswered.
    expect(edge.hasFreshSubscriber()).toBe(false);
    expect(edge.releaseListeners()).toBe(0);
    expect(isUnsyncedExitFenceHeld()).toBe(false);
  });
});
